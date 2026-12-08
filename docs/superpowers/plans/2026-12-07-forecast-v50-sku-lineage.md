# V5.0 同平台换号与月销补齐 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改 V4.2 四因子公式的前提下，用无泄漏月销补齐和同平台换号拼接提高预测准确率；只有走步回测通过门槛后，才把拼接写入生成链路，并在矩阵和抽屉标出接班、旧码、多码、他平台。

**Architecture:** 新增纯函数模块 `forecast-sku-lineage.ts`，从月销和 SKU 名称识别同平台关系，并把历史月销拼进接班编码的 `monthlyRows`。离线脚本先对 `asOf=2026-06-01` 重算，对照已有版本 `wf-cmp-2026-06-v42-r2`。门槛通过后，`forecast-collaboration.ts` 在调用 `computeAllCatV42ForecastForMonth` 之前做同样的拼接，结果写入 `horizonFactors.v42.lineage`。前端只读这个字段。

**Tech Stack:** TypeScript、`node:test`、`tsx`、本地 Postgres `scm_dev`、现有 `computeAllCatV42ForecastForMonth`、React 预测矩阵 `ForecastHorizonPanel` 与抽屉 `ForecastSkuDetailDrawer`。

## Global Constraints

- 默认算法保持 `allcat_v42`。不改 `forecast-allcat-v41.ts` 的分层门槛、不取消 C 类门槛、不把 `discontinued` / `phase_out` 预测打成 0、不接入库存快照。
- 换号只在同一 `trim(name)`、同一 `channel` 内判断。`SF` / `WF` / `_WM` 分平台，不跨平台合并销量。
- 换号配对沿用已测验口径：旧码 `qty_before >= 60`，接班码窗口销量 `qty_window >= 30`，旧码窗口销量 `<` 接班码窗口销量的一半，接班码 `first_idx >` 旧码 `first_idx`，`gap = successor.first_idx - predecessor.last_idx` 落在 `-6` 到 `4`。`idx = year * 12 + month`。
- 月销补齐只作用于「截止 history cap 的前 24 个月有销月数 ≥ 8」的 SKU×平台。有销月数 `< 8` 的不补。
- `sales_history_monthly` 没有区域。日销回看窗内该 SKU×平台只有一个 `sales_region` 时，整段月销计入该区域；两个及以上区域时，按回看窗内日销数量占比拆到各区域，占比为 0 的区域不分到量。
- 无泄漏：拼入的月份必须严格早于 `historyCapEnd` 所在月。`asOf=2026-06-01` 时，不得使用 2026-06 及之后的销量。
- 对照版本是 `wf-cmp-2026-06-v42-r2`（`asOf=2026-06-01`，目标月 2026-06 至 2026-11）。门槛：主 KPI（T1–T4A）WMAPE ≤ 36.80%；主 KPI 偏差保持在 -5% 到 +5%；接班且当前为 T4B 的偏差必须高于 -33.9%（更接近 0）；接班且当前为 T99 的偏差必须高于 -50.2%；未参与补齐、也未参与换号的行，`forecastDaily` 与 V4.2-R2 差的绝对值 ≤ 0.02；`guardApplied = none` 的行仍满足 `forecastDaily = round(baseDaily × seasonFactor × trendFactor × riskFactor, 2)`。
- 任一门槛失败就停止，不改生成链路，不改页面，不重建 Docker。
- 页面文案用简体中文。短标只有四个：`接班`、`旧码`、`多码`、`他平台`。矩阵不给分箱和零销占位码打标。
- 拼接未上线前，抽屉必须写「当前预测只含本编码自身历史」。拼接写入生成链路后，才改成「基准日均已含旧码历史」。

---

## File map

| Action | Path | Responsibility |
|--------|------|----------------|
| Create | `apps/web/server/lib/forecast-sku-lineage.ts` | 关系识别、区域拆分、月销拼接 |
| Create | `apps/web/server/lib/forecast-sku-lineage.test.ts` | 配对、无泄漏、区域拆分、不跨平台 |
| Create | `apps/web/scripts/run-forecast-lineage-backtest.ts` | 离线重算并打印门槛对照 |
| Modify | `apps/web/server/lib/forecast-collaboration.ts` | 仅在 Task 3 门槛已通过后，把拼接后的 `monthlyRows` 传给 V4.2 |
| Modify | `apps/web/src/components/ForecastHorizonPanel.tsx` | SKU 单元格短标 |
| Modify | `apps/web/src/components/ForecastSkuDetailDrawer.tsx` | 同款编码说明块 |
| Modify | `docs/sales-forecast-strategy-business-guide.md` | 附录 F.8 补上线口径 |

---

### Task 1: 换号识别与月销拼接纯函数

**Files:**
- Create: `apps/web/server/lib/forecast-sku-lineage.ts`
- Test: `apps/web/server/lib/forecast-sku-lineage.test.ts`

**Interfaces:**
- Consumes: 月销行 `{ skuId, code, name, channel, saleYear, month, qtySold }`；日销区域占比 `{ skuId, channel, salesRegion, qty }`
- Produces:
  - `buildSkuLineage(input) → SkuLineageIndex`
  - `allocateMonthlyQtyByRegion(monthlyQty, regionShares) → Array<{ salesRegion, qtySold }>`
  - `stitchMonthlyRows(input) → { rows: MonthlyRow[]; lineage: LineageNote | null }`
  - 类型 `LineageRole = 'successor' | 'predecessor' | 'parallel' | 'other_platform'`

- [ ] **Step 1: 写失败测试**

覆盖四条：桌子换号只在 AMAZON 内把 `DJ504725_1` 接到 `DJ505785_1`，SHOPIFY 的 `SFDJ504725_1` 不进入亚马逊链；`historyCapEnd = 2026-05-31` 时 2026-06 的销量不进 `rows`；单区域占比 100% 时月销量全给 US，US 70 / EU 30 时按 70/30 拆；两个编码在窗口内同时有销量且谁也没有掉到另一半以下时，角色是 `parallel` 而不是 `successor`。

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildSkuLineage, stitchMonthlyRows } from './forecast-sku-lineage.js';

const desk = [
  { skuId: 'old', code: 'DJ504725_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2025, month: 11, qtySold: 200 },
  { skuId: 'old', code: 'DJ504725_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2026, month: 3, qtySold: 400 },
  { skuId: 'new', code: 'DJ505785_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2026, month: 4, qtySold: 100 },
  { skuId: 'new', code: 'DJ505785_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2026, month: 8, qtySold: 300 },
  { skuId: 'sf', code: 'SFDJ504725_1', name: '铁木L桌', channel: 'SHOPIFY', saleYear: 2025, month: 11, qtySold: 80 },
];

describe('forecast-sku-lineage', () => {
  it('links the Amazon successor only to the Amazon predecessor', () => {
    const index = buildSkuLineage({
      rows: desk,
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      windowStart: { year: 2026, month: 6 },
      windowEnd: { year: 2026, month: 11 },
    });
    const note = index.noteFor({ skuId: 'new', channel: 'AMAZON' });
    assert.equal(note?.role, 'successor');
    assert.deepEqual(note?.related.map((item) => item.code), ['DJ504725_1']);
    assert.equal(index.noteFor({ skuId: 'sf', channel: 'SHOPIFY' })?.role ?? null, null);
  });

  it('does not stitch months on or after the history cap month', () => {
    const stitched = stitchMonthlyRows({
      skuId: 'new',
      channel: 'AMAZON',
      salesRegion: 'US',
      ownRows: [{ saleYear: 2026, month: 4, qtySold: 100 }, { saleYear: 2026, month: 8, qtySold: 300 }],
      donorRows: [{ skuId: 'old', code: 'DJ504725_1', saleYear: 2025, month: 11, qtySold: 200 }, { skuId: 'old', code: 'DJ504725_1', saleYear: 2026, month: 6, qtySold: 999 }],
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      regionShare: 1,
    });
    assert.deepEqual(stitched.rows, [
      { saleYear: 2025, month: 11, qtySold: 200 },
      { saleYear: 2026, month: 4, qtySold: 100 },
    ]);
  });

  it('splits donor qty by region share', () => {
    const stitched = stitchMonthlyRows({
      skuId: 'new',
      channel: 'AMAZON',
      salesRegion: 'US',
      ownRows: [],
      donorRows: [{ skuId: 'old', code: 'DJ504725_1', saleYear: 2025, month: 11, qtySold: 100 }],
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      regionShare: 0.7,
    });
    assert.equal(stitched.rows[0]?.qtySold, 70);
  });

  it('marks simultaneous sellers as parallel', () => {
    const index = buildSkuLineage({
      rows: [
        { skuId: 'a', code: 'A_1', name: '同款', channel: 'AMAZON', saleYear: 2026, month: 7, qtySold: 40 },
        { skuId: 'b', code: 'B_1', name: '同款', channel: 'AMAZON', saleYear: 2026, month: 8, qtySold: 40 },
      ],
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      windowStart: { year: 2026, month: 6 },
      windowEnd: { year: 2026, month: 11 },
    });
    assert.equal(index.noteFor({ skuId: 'a', channel: 'AMAZON' })?.role, 'parallel');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-sku-lineage.test.ts`

Expected: FAIL，`buildSkuLineage is not exported` 或模块不存在。

- [ ] **Step 3: 实现纯函数**

`buildSkuLineage` 按 `trim(name) + channel` 分组。每组内用 `idx = year * 12 + month` 计算 `first_idx`、`last_idx`、`qty_before`（idx 小于窗口起点）、`qty_window`（idx 落在窗口内）。配对条件与 Global Constraints 相同。一个接班码只保留 `qty_before` 最大的一个旧码。不满足换号、但同组窗口内有两个及以上 `qty_window >= 30` 的编码，角色标 `parallel`。同名不同 channel 不进 `related` 的拼接列表，只放进 `otherPlatforms`。

`stitchMonthlyRows` 把 donor 行乘 `regionShare` 后四舍五入到整数，丢掉 `idx >= capIdx` 的月份，再与 `ownRows` 里同样早于 cap 的月份按年月相加。`lineage.donors` 记录 `{ code, qtyStitched }`。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-sku-lineage.test.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-sku-lineage.ts apps/web/server/lib/forecast-sku-lineage.test.ts
git commit -m "feat: add same-platform SKU lineage stitching helpers"
```

---

### Task 2: 离线走步回测，未过门槛则停止

**Files:**
- Create: `apps/web/scripts/run-forecast-lineage-backtest.ts`
- Modify: 根目录 `package.json` 的 `scripts`，增加 `"forecast:lineage-backtest": "pnpm --filter @scm/web exec tsx scripts/run-forecast-lineage-backtest.ts"`

**Interfaces:**
- Consumes: `buildSkuLineage`、`stitchMonthlyRows`、`computeAllCatV42ForecastForMonth`
- Produces: 终端对照表，以及退出码。门槛失败时 `process.exit(2)`，成功时 `process.exit(0)`。不写 `sales_forecast_monthly`。

- [ ] **Step 1: 写脚本的门槛断言测试**

把门槛判断抽成 `evaluateLineageBacktestGate(metrics)`，放在 `forecast-sku-lineage.ts` 并补测试：主 KPI WMAPE `36.81` 失败；`36.80` 且接班 T4B 偏差 `-33.8`、T99 偏差 `-50.1`、主 KPI 偏差 `-2.1` 通过；主 KPI偏差 `6` 失败。

```ts
assert.equal(
  evaluateLineageBacktestGate({
    mainWmapePct: 36.81,
    mainBiasPct: -2,
    successorT4bBiasPct: -20,
    successorT99BiasPct: -20,
  }).pass,
  false,
);
```

- [ ] **Step 2: 跑该测试确认先失败再通过**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-sku-lineage.test.ts`

Expected: 新断言先红，补上函数后转绿。

- [ ] **Step 3: 写离线重算脚本**

脚本固定 `asOf = 2026-06-01`，`historyCapEnd = 2026-05-31`，窗口 `2026-06` 至 `2026-11`。从 `sales_history_monthly` 读月销，从 `sales_history` 读 `2025-12-05` 至 `2026-05-31` 的日销，得到每个 SKU×平台的区域占比。

对每个在 V4.2-R2 准确率表中出现、且（前 24 个月有销月数 ≥ 8，或是换号接班码）的 SKU×平台×区域：用拼接后的月序列调用 `computeAllCatV42ForecastForMonth`。季节指数和类目趋势沿用该行 `horizonFactors` 里已落库的 V4.2 因子输入；没有这些上下文时，季节指数传 `null`、类目趋势传 `null`，并在输出里单独统计这种降级行数。实际日均仍用 `forecast_accuracy_monthly.actual_daily_avg`，保证与旧版同一分母。

未命中补齐和换号的行，直接沿用 V4.2-R2 的 `forecast_daily_avg`，不重算。

打印三张表：主 KPI 全体、接班 T4B、接班 T99。每张表两列：`V4.2-R2` 与 `lineage`。最后打印 `evaluateLineageBacktestGate` 的 `pass` 和失败原因。

- [x] **Step 4: 跑回测**

Run: `pnpm forecast:lineage-backtest`

Expected: 打印对照表。若 `pass = false`，退出码 2。此时停止本计划，不执行 Task 3 和 Task 4。

结果：退出码 2，`pass = false`。已停止。

- [x] **Step 5: 把对照数字写进本计划文末「回测记录」**

只记录实测 WMAPE、偏差和 `pass`。不在失败时改门槛。

---

### Task 3: 门槛通过后接入生成链路

**Files:**
- Modify: `apps/web/server/lib/forecast-collaboration.ts`（`computeAllCatForMonth` 调用之前）
- Test: `apps/web/server/lib/forecast-sku-lineage.test.ts` 已覆盖拼接；本任务补一条协作层测试只在现有 `forecast-collaboration.test.ts` 能隔离调用时才加，否则用 Task 2 脚本的单 SKU快照测试代替，不新增数据库集成测试。

**Interfaces:**
- Consumes: `stitchMonthlyRows`
- Produces: `horizonFactors.v42.lineage = { role, donors: [{ code, qtyStitched }], historyStitched: true }`

- [ ] **Step 1: 只在 `useAllCatV42` 分支拼接**

在 `computeAllCatV42ForecastForMonth` 收到 `monthlyRows` 之前，若该 SKU×平台是接班码或满足 24 个月有销月数 ≥ 8，替换为 `stitchMonthlyRows(...).rows`。V4.1 分支继续使用原来的日销派生月序列。

- [ ] **Step 2: 把 lineage 写进返回因子**

`computeAllCatV42ForecastForMonth` 增加可选参数 `lineage`。传入时赋给 `horizonFactors.v42.lineage`，不改变 `baseDaily × seasonFactor × trendFactor × riskFactor` 的反算等式。

- [ ] **Step 3: 跑预测单测**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-allcat-v42.test.ts server/lib/forecast-sku-lineage.test.ts server/lib/forecast-collaboration.test.ts`

Expected: PASS。

- [ ] **Step 4: 再跑一次全量走步，确认没有只在离线脚本里成立**

Run: `pnpm forecast:walkforward -- --as-of 2026-06-01 --months 6 --station ALL --algo allcat_v42 --version-name wf-v50-lineage --replace`

然后用与 V4.2-R2 相同的 SQL 口径重算主 KPI。数字必须仍满足 Global Constraints。不满足则回退 Task 3 的生成链路改动，保留 Task 1 的纯函数。

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-collaboration.ts apps/web/server/lib/forecast-allcat-v42.ts apps/web/server/lib/forecast-sku-lineage.ts
git commit -m "feat: stitch predecessor history into V4.2 successor forecasts"
```

---

### Task 4: 矩阵短标与抽屉说明

**Files:**
- Modify: `apps/web/src/components/ForecastHorizonPanel.tsx` 的 `renderSkuCell`
- Modify: `apps/web/src/components/ForecastSkuDetailDrawer.tsx` 标题区，约 592–618 行之后
- Modify: 预测行类型，使 `horizonFactors.v42.lineage.role` 能传到矩阵行

**Interfaces:**
- Consumes: `lineage.role`、`lineage.donors[].code`、`lineage.historyStitched`、`lineage.otherPlatforms`
- Produces: 矩阵短标与抽屉「同款编码」块

- [ ] **Step 1: 矩阵短标**

在 `renderSkuCell` 的编码下一行，仅当 `role` 为 `successor`、`predecessor` 或 `parallel` 时显示一枚短标。文案依次是 `接班`、`旧码`、`多码`。`successor` 使用 `border-primary/30 bg-primary/5 text-primary`，其余使用 `border-border bg-muted/40 text-text-sub`。`other_platform` 不在矩阵显示。

- [ ] **Step 2: 抽屉说明**

在标题区分层信息下面增加「同款编码」。

- `successor` 且 `historyStitched`：`本编码接替旧码 {codes}。基准日均已含这些旧码在截止月之前的历史。`
- `successor` 且未拼接：`本编码接替旧码 {codes}。当前预测只含本编码自身历史。`
- `predecessor`：`销量已转到 {codes}。本行只代表旧码自身尾量。`
- `parallel`：`同平台还有编码 {codes} 同时在卖。各编码单独预测，没有合并。`
- 存在 `otherPlatforms`：另起一行 `其他平台：{platform} {code}`，不把这些编码叫成本平台的多码。

- [ ] **Step 3: 手测页面**

打开 `http://127.0.0.1:8081` 的预测版本明细，找 `DJ505785_1` 与 `DJ504725_1`。确认亚马逊行分别显示「接班」「旧码」，Shopify 行不和亚马逊编码标成「多码」。抽屉里的那句历史说明与 `historyStitched` 一致。

- [ ] **Step 4: 更新业务指南附录 F.8**

写明上线范围只有月销补齐和同平台换号，并记下 Task 2 / Task 3 的实测 WMAPE。写明 C 类解绑、停售归零、库存断货不在本版。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/ForecastHorizonPanel.tsx apps/web/src/components/ForecastSkuDetailDrawer.tsx docs/sales-forecast-strategy-business-guide.md
git commit -m "feat: label same-platform SKU handoff on the forecast page"
```

Task 4 完成并需要用户在页面验证时，再执行 `pnpm docker:up`。Task 2 的离线回测不重建 Docker。

---

## 回测记录

2026-12-07 已跑 `pnpm forecast:lineage-backtest`。对照版本 `wf-cmp-2026-06-v42-r2`，`asOf=2026-06-01`，目标月 2026-06 至 2026-11。换号窗口只用 2025-12 至 2026-05，历史截止 `2026-05-31`。准确率行 26420，其中主 KPI（T1–T4A）3018 行。脚本退出码 2。

预注册门槛用的接班偏差（T4B -33.9%、T99 -50.2%）来自含 2026-06 至 2026-11 销量的诊断样本。本次无泄漏样本的同行基线不同：接班 T4B 307 行，V4.2 WMAPE 46.42%、偏差 -13.34%；接班 T99 16 行，WMAPE 93.99%、偏差 -84.53%。下表「lineage」是「补历史 + 接换号」。

| 口径 | V4.2-R2 | lineage | 门槛 |
|------|---------|---------|------|
| 主 KPI WMAPE | 36.80% | 37.79% | ≤ 36.80% |
| 主 KPI 偏差 | -2.08% | +3.22% | -5% 至 +5% |
| 接班 T4B 偏差 | -13.34%（同批）；预注册对照 -33.9% | -34.92% | > -33.9% |
| 接班 T99 偏差 | -84.53%（同批）；预注册对照 -50.2% | -84.54% | > -50.2% |
| 门槛 |  |  | **fail** |

拆开两根杠杆（同一批行，未改门槛）：

| 方案 | 重算行 | 主 KPI WMAPE / 偏差 | 接班 T4B WMAPE / 偏差 | 接班 T99 偏差 |
|------|--------|---------------------|------------------------|----------------|
| 只补历史 | 7551 | 37.68% / +2.85% | 51.51% / -34.66% | -84.53% |
| 只接换号 | 474 | 36.71% / -2.09% | 56.01% / -40.71% | -84.54% |
| 两者都做 | 7733 | 37.79% / +3.22% | 53.69% / -34.92% | -84.54% |

结论：不执行 Task 3、Task 4。不改 `forecast-collaboration.ts`，不加页面短标，不重建 Docker。主 KPI 变差来自把 2024-06 至 2025-11 的月销直接喂进现有四因子；接班 T4B 变差是因为旧码销量落在近 6 个月的前半段，`trendRatio = 近 3 月 / 前 3 月` 被压低，T4 幽灵门把预测打低。T99 走地板，拼接几乎不动。只接换号时主 KPI 微降到 36.71%，但同批 T4B 偏差从 -13.34% 掉到 -40.71%，不能单独上线。

### 第二轮：封顶补月（2026-12-07）

规则：近 6 个月只用本编码；只补 2025-06 至 2025-11；补完后的 12 个月日均不超过近 6 个月日均的 1.15 倍；补月不计入有销月数。对外预测 = V4.2 存储值 +（补月重算 − 仅近 6 月重算）。门槛改为同一批行：主 KPI WMAPE ≤ 36.80%、偏差 -5% 至 +5%；接班 T4B 的 WMAPE 不得高于 46.42%，偏差不得低于 -13.34%。脚本退出码 2。

| 方案 | 重算行 | 主 KPI WMAPE / 偏差 | 接班 T4B WMAPE / 偏差 | 接班 T99 偏差 | 门槛 |
|------|--------|---------------------|------------------------|----------------|------|
| 只封顶补历史 | 9547 | 37.20% / +3.70% | 46.44% / -13.16% | -84.53% | fail |
| 只封顶接换号 | 277 | 36.81% / -1.96% | 46.38% / -13.23% | -84.53% | fail |
| 两者都做 | 9675 | 37.21% / +3.82% | 46.40% / -13.05% | -84.53% | fail |

这一轮没有再把接班 T4B 打到 -40%。只接换号与 V4.2 几乎持平（主 KPI 高 0.01 个百分点，T4B 偏差从 -13.34% 收到 -13.23%）。主 KPI 变差仍来自把 2025-06 至 2025-11 的量补进 12 个月日均，1.15 倍封顶还是把偏差从 -2.08% 推到了 +3.7%。不进入生成链路。

### 第三轮：T4B 短历史有效在售天数分母（2026-12-07）

脚本：`apps/web/scripts/run-forecast-t4b-short-history-backtest.ts`。不改 T1–T4A，主 KPI 保持 36.80% / -2.08%。同时统计有销口径（`actual > 0`）和含零实销口径（`actual >= 0`，防幸存者偏差）。

结论：T4B 的 `0.45 / 0.40` 原权重承担了未来断销缓冲，抬到 `0.55 / 0.45` 会导致含零实销 WMAPE 反弹（73.50% → 74.95%～75.77%）。只修正 `active6 < 6` 的分母（取 `min(首销至今在售天数, 有销月数 × 30.3)`，下限 30 天，上限 91/182 天；`active6 = 6` 不动；保留原权重与 `recentAnchor` 护栏）两套口径均最优：

| 口径 | V4.2-R2 | 方案 C（`active6 < 6` 有效分母） | 变化 |
|------|---------|----------------------------------|------|
| 主 KPI（T1–T4A 有销，3,018 行） | 36.80% / -2.08% | 36.80% / -2.08% | 不动 |
| T4B 有销（12,620 行） | 58.17% / -35.06% | 53.49% / -21.42% | -4.68pp |
| T4B 含 0 实销（16,350 行） | 73.50% / -19.73% | 72.70% / -2.21% | -0.80pp |
| 全体可预测 T1–T4B 有销（15,638 行） | 49.35% / -21.45% | 46.61% / -13.44% | -2.74pp |
| 全体可预测 T1–T4B 含 0（19,710 行） | 62.58% / -8.22% | 62.11% / +2.07% | -0.47pp |
| 总计含 T99 有销（26,420 行） | 55.60% / -31.55% | 53.41% / -25.16% | -2.19pp |
| 换号接班 T4B 有销（307 行） | 46.42% / -13.34% | 44.43% / -9.36% | -1.99pp |

当前按确认暂不改动线上生成链路与页面，保留离线脚本与本记录待后续随时启用。

### 第四轮：T99 地板（2026-12-07）

脚本：`apps/web/scripts/run-forecast-t99-floor-backtest.ts`。只改 T99，复现最大单行差 0.0048。

近 30 天有销、后来仍有实销的 6,992 行，近 30 天日均合计 2,282，预测合计 2,179，实际合计 5,756。地板已经贴近近 30 天，后面 6 个月实际约为近 30 天的 2.5 倍。另有 4,300 行近 30 天有销、后来断销。近 30 天为 0、近 90 天还有量的 3,491 行现在预测为 0，近 90 天日均合计只有 866，实际合计 1,603。

| 方案 | T99 有销 | 全库有销 | 相对全库 |
|------|----------|----------|----------|
| V4.2-R2 | 80.05% / -71.06% | 55.60% / -31.55% | 基准 |
| 近 30 天为 0 时用近 90 天 ×0.50 | 76.64% / -66.21% | 54.90% | -0.70pp |
| 取消远月折扣，且近 30 天为 0 时用近 90 天 ×0.50 | 75.40% / -61.71% | 54.65% | -0.95pp |
| 只取消远月折扣 | 78.79% / -66.52% | 55.34% | -0.26pp；含 0 实销 WMAPE 从 88.91% 升到 89.49% |

全库最多大约 1 个百分点，T99 仍在 75% 以上。不进入生成链路。

## 不做的事

- 不把同名跨平台销量加总后回落到 SKU。
- 不因为 `commercial_status_norm = discontinued` 把预测改为 0。
- 不放宽 C 类进入 T1–T3 的 d6 门槛。
- 不用 2026-07 至 2026-11 的稀疏库存快照做断货还原。
