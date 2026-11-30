# 预测明细本月实际日均 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 销售预测的「明细」视图和「导出明细」只保留预测月，并在每一行重复本月实际日均。

**Architecture:** 纯函数只做「上海业务日 → 窗口」和「件数 ÷ 天数 → 两位日均」。日表查询放在 `loadCurrentMonthActualByIdentity`，仅当 `includeCurrentMonthActual` 为真时由 `listForecastHorizon` 调用。导出明细强制打开该开关并把 `historyMonthCount` 设为 0。页面明细与 CSV 都读行上的 `currentMonthActualDailyAvg`。

**Tech Stack:** TypeScript、Hono、React、TanStack Query、node:test（`pnpm --filter @scm/web exec tsx --test server/lib/<file>.test.ts`，工作目录等价于 `apps/web`）

## Global Constraints

- 明细行只保留版本地平线上的预测月（含当月）。页面明细与导出明细都去掉「时段」，不再输出历史月行。
- 「实际日均」是本月实际日均。同一 SKU × 平台 × 销售区域的每个预测月重复同一个数。
- 字段名 `currentMonthActualDailyAvg: number | null`。截止日仍在上个月时为 `null`。窗口内销量为 0 时为 `0`，导出 `0.00`，页面 `0.00`。
- 截止日用 `planningRecentWindowEnd`（上海日历，默认滞后 2 天）。「当前自然月」是上海业务日所在月。
- 四舍五入：`Math.round(qty / days * 100) / 100`。
- 数据源是日表 `sales_history`。分平台用该平台渠道；全平台把各渠道相加。分区域只加 `sales_region` 等于该区域码的件数；`全部` / `ALL` / 合区域把各区域相加，含区域为空的日销量。区域为空的销量不进入具体区域行。
- 只在明细视图和导出明细时查询日销量。未来矩阵、历史矩阵、宽表、校准表不查。
- 明细视图与导出明细的 `historyMonthCount` 为 `0`。
- 导出列顺序：因子列之后为 `生效日均、系统预测、校准值、实际日均、调整原因`。页面在「校准值」后加「实际日均」，不加「调整原因」。
- 空值：页面 `-`，导出空单元格。
- 列表表头说明用下面这段原文，不改 `forecast-horizon-column-help.ts` 的 `COMMON.actual`：

  > 本月实际日均：当前自然月 1 日到销量截止日的销量 ÷ 天数。截止日为上海业务日减 2 天。同一 SKU、平台、销售区域的各预测月重复此值。截止日仍在上个月时为空。分区域或分平台时，此列已是该切片的日均。

- 导入仍认「绝对月 + 校准值」。无「时段」的行按预测月导入。带「时段=历史」的旧文件仍跳过。不把「实际日均」写入 `manual_daily_avg`。
- 不改未来 / 历史矩阵、宽表、校准表、SKU 抽屉逐月实际、周需求计划实际日均。
- 开关关闭时仍把 `currentMonthActualDailyAvg` 写成 `null`，不查日表。

## 文件职责

| 文件 | 职责 |
|------|------|
| `apps/web/server/lib/forecast-detail-actual-daily.ts` | 窗口、日均、区域加总、按身份加载日销量、把结果写回行 |
| `apps/web/server/lib/forecast-detail-actual-daily.test.ts` | 纯函数单测，不连数据库 |
| `apps/web/server/lib/forecast-horizon.ts` | `ForecastHorizonRow.currentMonthActualDailyAvg`；仅在开关打开时加载 |
| `apps/web/server/routes/sales-forecast.ts` | 解析 `includeCurrentMonthActual` |
| `apps/web/server/lib/forecast-horizon-export.ts` | 明细 CSV 去掉历史行和「时段」，写入「实际日均」；明细导出强制开关与 `historyMonthCount = 0` |
| `apps/web/server/lib/forecast-horizon-export.test.ts` | 导出列与重复值 |
| `apps/web/server/lib/forecast-calibration-import.test.ts` | 新明细仍按校准值解析 |
| `apps/web/src/lib/api.ts` | 查询参数与响应字段 |
| `apps/web/src/components/ForecastSkuDetailDrawer.tsx` | 共享行类型增加可选字段，抽屉表格不改 |
| `apps/web/src/components/ForecastHorizonPanel.tsx` | 明细表列、请求开关、导出不再带历史月 |

---

### Task 1: 本月窗口与日均纯函数

**Files:**
- Create: `apps/web/server/lib/forecast-detail-actual-daily.ts`
- Test: `apps/web/server/lib/forecast-detail-actual-daily.test.ts`

**Interfaces:**
- Consumes: `planningRecentWindowEnd`、`shanghaiCalendarParts`（`apps/web/server/lib/planning-calendar.ts`）
- Produces:
  - `currentMonthActualWindow(asOf: Date): { fromDate: string; toDate: string; days: number } | null`
  - `currentMonthActualDailyAvg(input: { qtySold: number; asOf: Date }): number | null`
  - `qtyForSalesRegion(points: Array<{ qtySold: number; salesRegion?: string | null }>, salesRegion: string): number`
  - `currentMonthActualIdentityKey(input: { skuId: string; platform: string; salesRegion?: string | null }): string`

- [ ] **Step 1: 写失败测试**

`apps/web/server/lib/forecast-detail-actual-daily.test.ts`

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  currentMonthActualDailyAvg,
  currentMonthActualIdentityKey,
  currentMonthActualWindow,
  qtyForSalesRegion,
} from './forecast-detail-actual-daily.js';

describe('currentMonthActualWindow', () => {
  it('uses Shanghai business date minus 2 days inside the current month', () => {
    const window = currentMonthActualWindow(new Date('2026-11-23T04:00:00.000Z'));
    assert.deepEqual(window, { fromDate: '2026-11-01', toDate: '2026-11-21', days: 21 });
  });

  it('returns null when the cutoff is still in the previous month', () => {
    assert.equal(currentMonthActualWindow(new Date('2026-11-01T02:00:00.000Z')), null);
  });
});

describe('currentMonthActualDailyAvg', () => {
  it('divides month-to-date qty by elapsed days', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 210, asOf: new Date('2026-11-23T04:00:00.000Z') }),
      10,
    );
  });

  it('rounds half up to 2 decimals', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 1, asOf: new Date('2026-11-23T04:00:00.000Z') }),
      0.05,
    );
  });

  it('returns null when the cutoff is still in the previous month', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 10, asOf: new Date('2026-11-01T02:00:00.000Z') }),
      null,
    );
  });

  it('returns 0 when the window is open and qty is 0', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 0, asOf: new Date('2026-11-23T04:00:00.000Z') }),
      0,
    );
  });
});

describe('qtyForSalesRegion', () => {
  const points = [
    { qtySold: 10, salesRegion: 'US' },
    { qtySold: 3, salesRegion: 'eu' },
    { qtySold: 5, salesRegion: null },
  ];

  it('keeps only the requested region', () => {
    assert.equal(qtyForSalesRegion(points, 'us'), 10);
  });

  it('sums every region, including blank regions, for ALL', () => {
    assert.equal(qtyForSalesRegion(points, 'ALL'), 18);
    assert.equal(qtyForSalesRegion(points, ''), 18);
  });
});

describe('currentMonthActualIdentityKey', () => {
  it('normalizes region case and blank region', () => {
    assert.equal(
      currentMonthActualIdentityKey({ skuId: 'sku-1', platform: 'AMAZON', salesRegion: 'us' }),
      'sku-1::AMAZON::US',
    );
    assert.equal(
      currentMonthActualIdentityKey({ skuId: 'sku-1', platform: 'ALL', salesRegion: null }),
      'sku-1::ALL::ALL',
    );
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-detail-actual-daily.test.ts`

Expected: FAIL，模块或导出不存在。

- [ ] **Step 3: 实现纯函数**

`apps/web/server/lib/forecast-detail-actual-daily.ts`

```ts
import { planningRecentWindowEnd, shanghaiCalendarParts } from './planning-calendar.js';

export type CurrentMonthActualWindow = {
  fromDate: string;
  toDate: string;
  days: number;
};

function utcDateKey(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeRegion(value: string | null | undefined): string {
  const code = value?.trim().toUpperCase() ?? '';
  return code || 'ALL';
}

export function currentMonthActualWindow(asOf: Date): CurrentMonthActualWindow | null {
  const business = shanghaiCalendarParts(asOf);
  const cutoff = planningRecentWindowEnd(asOf);
  const cutoffYear = cutoff.getUTCFullYear();
  const cutoffMonth = cutoff.getUTCMonth() + 1;
  if (cutoffYear !== business.year || cutoffMonth !== business.month) return null;
  const days = cutoff.getUTCDate();
  return {
    fromDate: `${business.year}-${String(business.month).padStart(2, '0')}-01`,
    toDate: utcDateKey(cutoff),
    days,
  };
}

export function currentMonthActualDailyAvg(input: { qtySold: number; asOf: Date }): number | null {
  const window = currentMonthActualWindow(input.asOf);
  if (!window) return null;
  const qty = Number.isFinite(input.qtySold) && input.qtySold > 0 ? input.qtySold : 0;
  if (qty === 0) return 0;
  return Math.round((qty / window.days) * 100) / 100;
}

export function qtyForSalesRegion(
  points: Array<{ qtySold: number; salesRegion?: string | null }>,
  salesRegion: string,
): number {
  const target = normalizeRegion(salesRegion);
  let sum = 0;
  for (const point of points) {
    if (target !== 'ALL' && normalizeRegion(point.salesRegion) !== target) continue;
    sum += Number(point.qtySold) || 0;
  }
  return sum;
}

export function currentMonthActualIdentityKey(input: {
  skuId: string;
  platform: string;
  salesRegion?: string | null;
}): string {
  return `${input.skuId}::${input.platform}::${normalizeRegion(input.salesRegion)}`;
}
```

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-detail-actual-daily.test.ts`

Expected: PASS。`1 / 21` 四舍五入为 `0.05`。

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-detail-actual-daily.ts apps/web/server/lib/forecast-detail-actual-daily.test.ts
git commit -m "feat(forecast): add current-month actual daily formula"
```

---

### Task 2: 仅明细请求加载本月实际日均

**Files:**
- Modify: `apps/web/server/lib/forecast-detail-actual-daily.ts`
- Modify: `apps/web/server/lib/forecast-detail-actual-daily.test.ts`
- Modify: `apps/web/server/lib/forecast-horizon.ts`（`ForecastHorizonRow` 约 399 行；`listForecastHorizon` 约 1440 行；`listForecastHorizonAggregated` 约 1125 行与 1386 行）
- Modify: `apps/web/server/routes/sales-forecast.ts`（`GET /sales-forecasts/horizon` 约 1301 行）

**Interfaces:**
- Consumes: Task 1 的 `currentMonthActualWindow`、`currentMonthActualDailyAvg`、`qtyForSalesRegion`、`currentMonthActualIdentityKey`；`loadDailySalesBySkuIdsInRange`（`apps/web/server/lib/sales-history-query.ts`）
- Produces:
  - `applyCurrentMonthActual<T extends { skuId: string; platform: string; salesRegion?: string | null }>(items: T[], values: Map<string, number | null>): Array<T & { currentMonthActualDailyAvg: number | null }>`
  - `loadCurrentMonthActualByIdentity(input: { identities: Array<{ skuId: string; platform: string; salesRegion?: string | null }>; asOf?: Date }): Promise<Map<string, number | null>>`
  - `listForecastHorizon` 新参数 `includeCurrentMonthActual?: boolean`
  - 响应行字段 `currentMonthActualDailyAvg: number | null`

- [ ] **Step 1: 给写回函数加失败测试**

在 `forecast-detail-actual-daily.test.ts` 增加：

```ts
import { applyCurrentMonthActual } from './forecast-detail-actual-daily.js';

describe('applyCurrentMonthActual', () => {
  it('writes the matching value and null when the key is missing', () => {
    const items = [
      { skuId: 'sku-1', platform: 'AMAZON', salesRegion: 'us' },
      { skuId: 'sku-2', platform: 'ALL', salesRegion: null },
    ];
    const values = new Map<string, number | null>([['sku-1::AMAZON::US', 10]]);
    const applied = applyCurrentMonthActual(items, values);
    assert.equal(applied[0]?.currentMonthActualDailyAvg, 10);
    assert.equal(applied[1]?.currentMonthActualDailyAvg, null);
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-detail-actual-daily.test.ts`

Expected: FAIL，`applyCurrentMonthActual` 未导出。

- [ ] **Step 3: 实现写回、日表加载，并接到 horizon**

在文件顶部补上：

```ts
import { loadDailySalesBySkuIdsInRange } from './sales-history-query.js';
```

在 `forecast-detail-actual-daily.ts` 末尾增加：

```ts
export function applyCurrentMonthActual<
  T extends { skuId: string; platform: string; salesRegion?: string | null },
>(
  items: T[],
  values: Map<string, number | null>,
): Array<T & { currentMonthActualDailyAvg: number | null }> {
  return items.map((item) => ({
    ...item,
    currentMonthActualDailyAvg: values.get(currentMonthActualIdentityKey(item)) ?? null,
  }));
}

export async function loadCurrentMonthActualByIdentity(input: {
  identities: Array<{ skuId: string; platform: string; salesRegion?: string | null }>;
  asOf?: Date;
}): Promise<Map<string, number | null>> {
  const asOf = input.asOf ?? new Date();
  const result = new Map<string, number | null>();
  const window = currentMonthActualWindow(asOf);
  const unique = new Map<string, { skuId: string; platform: string; salesRegion: string }>();

  for (const identity of input.identities) {
    const salesRegion = identity.salesRegion?.trim().toUpperCase() || 'ALL';
    const key = currentMonthActualIdentityKey({ ...identity, salesRegion });
    unique.set(key, { skuId: identity.skuId, platform: identity.platform, salesRegion });
    if (!window) result.set(key, null);
  }
  if (!window || unique.size === 0) return result;

  const skuIdsByPlatform = new Map<string, string[]>();
  for (const identity of unique.values()) {
    const list = skuIdsByPlatform.get(identity.platform) ?? [];
    if (!list.includes(identity.skuId)) list.push(identity.skuId);
    skuIdsByPlatform.set(identity.platform, list);
  }

  const pointsByPlatformSku = new Map<string, Array<{ qtySold: number; salesRegion: string | null }>>();
  for (const [platform, skuIds] of skuIdsByPlatform) {
    const bySku = await loadDailySalesBySkuIdsInRange({
      skuIds,
      fromDate: window.fromDate,
      toDate: window.toDate,
      platform,
    });
    for (const [skuId, points] of bySku) {
      pointsByPlatformSku.set(`${platform}::${skuId}`, points);
    }
  }

  for (const [key, identity] of unique) {
    const points = pointsByPlatformSku.get(`${identity.platform}::${identity.skuId}`) ?? [];
    const qty = qtyForSalesRegion(points, identity.salesRegion);
    result.set(key, currentMonthActualDailyAvg({ qtySold: qty, asOf }));
  }
  return result;
}
```

`ForecastHorizonRow` 增加字段：

```ts
  historyMonths: ForecastHistoryCell[];
  /** 本月实际日均。仅明细请求计算；其它视图为 null */
  currentMonthActualDailyAvg: number | null;
```

`listForecastHorizon` 与 `listForecastHorizonAggregated` 的入参加：

```ts
  includeCurrentMonthActual?: boolean;
```

在 `forecast-horizon.ts` 增加私有函数，并在两处「已经组装好 `items`、即将 `return`」的成功路径上替换 `items`。空结果的提前返回保持 `items: []`，不必查日表。

```ts
import {
  applyCurrentMonthActual,
  loadCurrentMonthActualByIdentity,
} from './forecast-detail-actual-daily.js';

async function withCurrentMonthActual(
  items: ForecastHorizonRow[],
  asOf: Date,
  enabled: boolean | undefined,
): Promise<ForecastHorizonRow[]> {
  if (!enabled || items.length === 0) {
    return items.map((item) => ({ ...item, currentMonthActualDailyAvg: null }));
  }
  const values = await loadCurrentMonthActualByIdentity({
    identities: items.map((item) => ({
      skuId: item.skuId,
      platform: item.platform,
      salesRegion: item.salesRegion,
    })),
    asOf,
  });
  return applyCurrentMonthActual(items, values);
}
```

组装 `items` 的对象字面量先写 `currentMonthActualDailyAvg: null`，否则 `ForecastHorizonRow` 类型过不了。分平台成功返回（约 1763–1792 行）在 `return { horizon, historyHorizon, items, ... }` 之前：

```ts
  const itemsWithActual = await withCurrentMonthActual(
    items,
    asOf,
    input.includeCurrentMonthActual,
  );
```

把该返回对象的 `items` 改成 `itemsWithActual`。

合计成功返回（约 1386–1418 行）同样处理，使用 `input.asOf` 与 `input.includeCurrentMonthActual`。`listForecastHorizon` 调用 `listForecastHorizonAggregated` 时传入 `includeCurrentMonthActual: input.includeCurrentMonthActual`。

`GET /sales-forecasts/horizon` 在调用 `listForecastHorizon` 时增加：

```ts
  const includeCurrentMonthActual = ['1', 'true'].includes(
    c.req.query('includeCurrentMonthActual')?.trim().toLowerCase() ?? '',
  );
```

```ts
    includeCurrentMonthActual,
```

导出路由不要新增这个查询参数。导出开关在 Task 3 由 `mode === 'detail'` 决定。

- [ ] **Step 4: 再跑纯函数测试**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-detail-actual-daily.test.ts`

Expected: PASS。日表 SQL 不单测。

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-detail-actual-daily.ts apps/web/server/lib/forecast-detail-actual-daily.test.ts apps/web/server/lib/forecast-horizon.ts apps/web/server/routes/sales-forecast.ts
git commit -m "feat(forecast): load current-month actuals for detail rows"
```

---

### Task 3: 导出明细去掉历史行并写出实际日均

**Files:**
- Modify: `apps/web/server/lib/forecast-horizon-export.ts`（`buildForecastHorizonDetailCsv` 约 113 行；`loadForecastHorizonExportDataset` 约 230 行；`buildForecastHorizonExportCsv` 约 295 行）
- Modify: `apps/web/server/lib/forecast-horizon-export.test.ts`（约 83 行的明细用例）

**Interfaces:**
- Consumes: `ForecastHorizonRow.currentMonthActualDailyAvg`
- Produces: 明细 CSV 列 `SKU,区域,品类,平台,绝对月,生命周期,置信度,基线日均,<因子列>,生效日均,系统预测,校准值,实际日均,调整原因`

- [ ] **Step 1: 改明细导出测试，使其先失败**

把 `buildForecastHorizonDetailCsv uses V41 factor columns when present` 换成：

```ts
  it('buildForecastHorizonDetailCsv exports forecast months with repeated current-month actual', () => {
    const row = sampleRow({
      currentMonthActualDailyAvg: 10,
      historyMonths: [
        {
          forecastYear: 2026,
          month: 6,
          monthLabel: '2026-06',
          qtySold: 300,
          actualDailyAvg: 99,
        },
      ],
      months: [
        sampleRow().months[0]!,
        {
          ...sampleRow().months[0]!,
          id: 'm2',
          month: 8,
          monthLabel: '2026-08',
        },
      ],
    });
    const { csv, rowCount } = buildForecastHorizonDetailCsv({
      horizon: [{ monthLabel: '2026-07' }, { monthLabel: '2026-08' }],
      historyHorizon: [{ monthLabel: '2026-06' }],
      items: [row],
    });
    assert.equal(rowCount, 2);
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.equal(
      lines[0],
      'SKU,区域,品类,平台,绝对月,生命周期,置信度,基线日均,T层,d6,趋势比,季节朴素,生效日均,系统预测,校准值,实际日均,调整原因',
    );
    assert.equal(lines[0]?.includes('时段'), false);
    assert.match(lines[1]!, /^SKU-A,全部,猫砂,全平台,"=""2026-07""",成熟,高,9\.00,T1,12\.00,1\.05,10\.50,10\.00,10\.00,,10\.00,$/);
    assert.match(lines[2]!, /^SKU-A,全部,猫砂,全平台,"=""2026-08""",/);
    assert.match(lines[2]!, /,10\.00,10\.00,,10\.00,$/);
    assert.equal(csv.includes('历史'), false);
    assert.equal(csv.includes('99.00'), false);
  });

  it('buildForecastHorizonDetailCsv leaves a blank cell when current-month actual is null', () => {
    const { csv } = buildForecastHorizonDetailCsv({
      horizon: [{ monthLabel: '2026-07' }],
      historyHorizon: [],
      items: [sampleRow({ currentMonthActualDailyAvg: null, historyMonths: [] })],
    });
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    assert.match(lines[1]!, /,10\.00,10\.00,,,$/);
  });
```

`sampleRow` 在 `...overrides` 之前加上 `currentMonthActualDailyAvg: null`，宽表测试才不会缺字段。

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-horizon-export.test.ts`

Expected: FAIL。表头仍以「时段」开头，或行数仍包含历史行。

- [ ] **Step 3: 改 CSV 与导出加载**

`buildForecastHorizonDetailCsv`：

- 删除 `buildHistoryDetailRow`。
- 表头去掉 `'时段'`，在 `'校准值'` 与 `'调整原因'` 之间插入 `'实际日均'`。
- 只遍历 `row.months`。
- `buildFutureDetailRow` 的数组去掉开头的 `'未来'`，在校准值之后、调整原因之前插入 `formatDaily(row.currentMonthActualDailyAvg)`。

`buildForecastHorizonExportCsv` 里把历史月数改成：

```ts
  const historyMonthCount =
    input.mode === 'wide' || input.mode === 'calibration' || input.mode === 'detail'
      ? 0
      : (input.historyMonthCount ?? input.monthCount ?? 6);
```

`loadForecastHorizonExportDataset` 增加 `includeCurrentMonthActual?: boolean`，并传给 `listForecastHorizon`。`buildForecastHorizonExportCsv` 调用它时传：

```ts
    includeCurrentMonthActual: input.mode === 'detail',
```

宽表与校准表不传真值。

- [ ] **Step 4: 再跑导出测试**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-horizon-export.test.ts`

Expected: PASS。宽表用例 `10.00,` 后面的空月列保持原样。

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-horizon-export.ts apps/web/server/lib/forecast-horizon-export.test.ts apps/web/server/lib/forecast-horizon.ts
git commit -m "feat(forecast): export detail rows with current-month actual"
```

---

### Task 4: 新明细仍按校准值导入

**Files:**
- Test: `apps/web/server/lib/forecast-calibration-import.test.ts`（`detectCalibrationImportFormat` 段约 137 行）

**Interfaces:**
- Consumes: 已有 `detectCalibrationImportFormat`、`parseCalibrationImportCsvBuffer`、`isFutureImportPeriod`（空时段视为预测月）
- Produces: 无新导出。确认 `calibrationRaw` 取「校准值」，不取「实际日均」。

- [ ] **Step 1: 加回归测试**

```ts
  it('reads calibration from a detail file that has no period column', () => {
    const csv = [
      'SKU,区域,品类,平台,绝对月,校准值,实际日均,调整原因',
      'SKU-A,US,猫砂,AMAZON,"=""2026-07""",12.50,10.00,导入',
    ].join('\r\n');
    const parsed = parseCalibrationImportCsvBuffer(Buffer.from(csv, 'utf8'));
    assert.equal(parsed.format, 'detail');
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0]?.period, '');
    assert.equal(parsed.rows[0]?.calibrationRaw, '12.50');
    assert.equal(parsed.rows[0]?.monthLabel.includes('2026-07'), true);
    assert.equal(parsed.rows[0]?.adjustReasonRaw, '导入');
  });
```

`parseCalibrationImportCsvBuffer` 已在该测试文件顶部导入。若没有，补上导入。

- [ ] **Step 2: 跑测试**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-calibration-import.test.ts`

Expected: PASS。现有解析器忽略未知列，空「时段」已算预测月。若 FAIL，只修解析，使「实际日均」不进入 `calibrationRaw`，且空时段不被 `ignored_period` 丢掉。不要把实际日均写进 manual。

- [ ] **Step 3: Commit**

```bash
git add apps/web/server/lib/forecast-calibration-import.test.ts apps/web/server/lib/forecast-calibration-import.ts
git commit -m "test(forecast): keep detail import on the calibration column"
```

只有测试文件变了时，不要把未改的 `.ts` 加进提交。

---

### Task 5: 页面对齐明细列

**Files:**
- Modify: `apps/web/src/lib/api.ts`（`getSalesForecastHorizon` 约 4934 行）
- Modify: `apps/web/src/components/ForecastSkuDetailDrawer.tsx`（`ForecastHorizonRow` 约 106 行，只加字段）
- Modify: `apps/web/src/components/ForecastHorizonPanel.tsx`（查询约 172 行，导出约 233 行，明细表约 520 行）

**Interfaces:**
- Consumes: `GET /api/sales-forecasts/horizon?includeCurrentMonthActual=1` 返回的 `currentMonthActualDailyAvg`
- Produces: 明细表列在「校准值」后为「实际日均」；未来、历史矩阵不变

- [ ] **Step 1: 扩展请求与行类型**

`api.getSalesForecastHorizon` 的参数增加 `includeCurrentMonthActual?: boolean`。为真时：

```ts
    if (params?.includeCurrentMonthActual) qs.set('includeCurrentMonthActual', '1');
```

响应 `items` 元素增加 `currentMonthActualDailyAvg: number | null`。

`ForecastHorizonRow` 增加：

```ts
  currentMonthActualDailyAvg?: number | null;
```

不要改抽屉里「实际日均」列的渲染，也不要改 `COMMON.actual`。

- [ ] **Step 2: 明细请求不再拉历史月**

`ForecastHorizonPanel` 的 horizon 查询：

```ts
        historyMonthCount: viewMode === 'history' ? PANEL_HISTORY_MONTH_COUNT : 0,
        includeCurrentMonthActual: viewMode === 'detail',
```

导出：

```ts
        historyMonthCount: mode === 'wide' || mode === 'detail' ? 0 : PANEL_HISTORY_MONTH_COUNT,
```

`queryKey` 已包含 `viewMode`，切换「明细」会重新请求。不要给未来、历史视图打开 `includeCurrentMonthActual`。

- [ ] **Step 3: 改明细表**

在 `ForecastHorizonPanel.tsx` 文件顶部增加常量，文案与规格一致：

```ts
const DETAIL_CURRENT_MONTH_ACTUAL_HELP =
  '本月实际日均：当前自然月 1 日到销量截止日的销量 ÷ 天数。截止日为上海业务日减 2 天。同一 SKU、平台、销售区域的各预测月重复此值。截止日仍在上个月时为空。分区域或分平台时，此列已是该切片的日均。';
```

删除只服务历史明细行的 `detailFactorColCount` 与 `historyPadding`。`useV41DetailColumns` 仍用于因子列表头。

明细表：

- 去掉表头「时段」。
- 在「校准值」表头后加：

```tsx
                <th className="p-2 font-normal" title={DETAIL_CURRENT_MONTH_ACTUAL_HELP}>
                  实际日均
                </th>
```

- `tbody` 不再 `flatMap` 历史行。只渲染 `row.months`。
- 每行去掉「历史 / 未来」单元格。
- 校准值单元格之后加：

```tsx
                    <td className="p-2 font-numeric" title={DETAIL_CURRENT_MONTH_ACTUAL_HELP}>
                      {formatFactor(row.currentMonthActualDailyAvg)}
                    </td>
```

`formatFactor` 对 `null` / `undefined` 显示 `-`，对 `0` 显示 `0.00`。未来矩阵与历史矩阵的 JSX 不动。

- [ ] **Step 4: 类型检查**

Run: `pnpm --filter @scm/web exec tsc --noEmit -p tsconfig.json`

若该命令因既有错误失败，改跑与本次文件相关的检查，并在结果里写明哪些错误是本次引入的。本次改动不得新增 `ForecastHorizonPanel.tsx`、`api.ts`、`ForecastSkuDetailDrawer.tsx` 的类型错误。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/api.ts apps/web/src/components/ForecastSkuDetailDrawer.tsx apps/web/src/components/ForecastHorizonPanel.tsx
git commit -m "feat(forecast): show current-month actual on detail rows"
```

---

### Task 6: 规格状态与回归

**Files:**
- Modify: `docs/superpowers/specs/2026-11-23-forecast-detail-actual-daily-design.md` 顶部状态改为 `已实现`

- [ ] **Step 1: 跑本功能测试**

```bash
pnpm --filter @scm/web exec tsx --test server/lib/forecast-detail-actual-daily.test.ts server/lib/forecast-horizon-export.test.ts server/lib/forecast-calibration-import.test.ts
```

Expected: PASS。

- [ ] **Step 2: 改规格状态并提交**

```bash
git add docs/superpowers/specs/2026-11-23-forecast-detail-actual-daily-design.md
git commit -m "docs: mark forecast detail actual-daily spec implemented"
```

---

## 自检

| 规格要求 | 任务 |
|----------|------|
| 去掉时段与历史行 | Task 3、Task 5 |
| 每个预测月重复本月实际日均 | Task 3 两月断言、Task 5 同一行字段 |
| 上海业务日减 2 天、上月截止为 null、0 销量为 0 | Task 1 |
| 区域空值只进 ALL | Task 1 `qtyForSalesRegion` |
| 分平台查询日表 | Task 2 `loadCurrentMonthActualByIdentity` |
| 仅明细才查询 | Task 2 开关、Task 3 仅 detail 传真、Task 5 仅 detail 视图 |
| `historyMonthCount = 0` | Task 3、Task 5 |
| 列顺序与空单元格 | Task 3 |
| 页面 `-`，不改 `COMMON.actual` | Task 5 |
| 导入认校准值 | Task 4 |
| 不改宽表、校准表、抽屉、周计划 | 无对应改动任务 |
