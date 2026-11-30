# 库存查询 Tab 统一 UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将库存查询 7 个 Tab 的壳层统一到「库存周转」范本，并把批次明细改为按 SKU 列表 + 三类详情抽屉；概览 SKU 全网点 SKU 进入网络供应规划页。

**Architecture:** 后端在现有 `/inventory/pools/summary` 增加 `groupBy=sku|sku_warehouse`（默认 `sku_warehouse` 保持兼容；UI 传 `sku`）。前端批次明细去掉双视图，列表用 SKU 汇总，`<dialog>` 抽屉按 `skuId` 拉批次并按三类分组。其余 Tab 只做 PageHeader / 间距 / 筛选位置对齐，不改业务 API。

**Tech Stack:** React、TanStack Query、Hono、Drizzle、`node:test` + `tsx --test`、Tailwind / scm-design Token、原生 `<dialog>` 侧栏（对齐 `InventoryOverviewRowDrawer` / 分仓明细）

**Spec:** `docs/superpowers/specs/2026-11-25-inventory-query-tabs-ui-design.md`

## Global Constraints

- 外层一律 `space-y-6`；说明一律走 `PageHeader.description`（禁止 `-mt-2` 负边距说明行）
- 主操作在 `PageHeader` children；筛选进主 `Card` 工具条；每区至多一个 Solid 主按钮
- 三类文案：`国内未发` / `在途` / `海外库存`（`POOL_DISPLAY_LABEL`）
- 不改事实表构建与三类权威口径；不内嵌完整时间轴到抽屉
- 用户未明确要求时不要 git commit；计划中的 commit 步可跳过或等用户指示

---

## File Structure

| 文件 | 职责 |
|------|------|
| `apps/web/server/lib/inventory-supply-lot-summary.ts` | `groupBy=sku` 读侧聚合、count、CSV |
| `apps/web/server/lib/inventory-supply-lot-summary.test.ts` | 纯函数/聚合断言 |
| `apps/web/server/routes/inventory-pools.ts` | 透传 `groupBy` |
| `apps/web/src/lib/api.ts` | 类型 + `groupBy` 查询参数 |
| `apps/web/src/components/InventoryPoolsSkuDrawer.tsx` | SKU 三类汇总+批次抽屉 |
| `apps/web/src/pages/InventoryPoolsPage.tsx` | 方案 A 列表 |
| `apps/web/src/pages/CurrentStockPage.tsx` | 壳层对齐 |
| `apps/web/src/pages/TransferDetailPage.tsx` | 壳层对齐 |
| `apps/web/src/pages/InventoryQueryPage.tsx` | 壳层对齐 |
| `apps/web/src/pages/ProcurementOpsPage.tsx` | 壳层对齐 |
| `apps/web/src/pages/InventoryUnallocatedPage.tsx` | 壳层对齐 |
| `apps/web/src/pages/AlertsPage.tsx` | SKU 全网编码可点 |

---

### Task 1: 后端按 SKU 汇总 summary

**Files:**
- Modify: `apps/web/server/lib/inventory-supply-lot-summary.ts`
- Modify: `apps/web/server/lib/inventory-supply-lot-summary.test.ts`
- Modify: `apps/web/server/routes/inventory-pools.ts`
- Modify: `apps/web/src/lib/api.ts`（类型可与 Task 2 一起，本任务至少后端可测）

**Interfaces:**
- Consumes: 现有 `SupplyLotSummaryFilters`、`enrichSupplyLotSummary`
- Produces:
  - `export type SupplyLotSummaryGroupBy = 'sku' | 'sku_warehouse'`
  - `listSupplyLotSummaries({ ..., groupBy?: SupplyLotSummaryGroupBy })`
  - `countSupplyLotSummaries(filters, groupBy?)`
  - 当 `groupBy='sku'`：`warehouseCode` 固定为 `'ALL'`；数量为该 SKU 全仓合计；`batchCount` 等为全仓合计

- [ ] **Step 1: 写失败测试 — 纯函数合并同 SKU 多仓行**

在 `inventory-supply-lot-summary.test.ts` 增加：

```ts
import { mergeWarehouseSummariesToSku } from './inventory-supply-lot-summary.js';

describe('mergeWarehouseSummariesToSku', () => {
  it('sums three pool qtys and batch counts across warehouses', () => {
    const merged = mergeWarehouseSummariesToSku([
      {
        skuId: 's1',
        skuCode: 'A',
        skuName: 'n',
        warehouseCode: 'US-WEST',
        overseasQty: 10,
        inTransitQty: 5,
        localQty: 2,
        undatedTransitQty: 1,
        inTransitBatchCount: 1,
        localBatchCount: 1,
        overseasBatchCount: 1,
        nextTransitAt: '2026-12-01',
        nextTransitQty: 5,
        nextTransitEstimated: false,
        nextLocalAt: null,
        nextLocalQty: 0,
        batchCount: 3,
        updatedAt: '2026-11-25T00:00:00.000Z',
      },
      {
        skuId: 's1',
        skuCode: 'A',
        skuName: 'n',
        warehouseCode: 'US-EAST',
        overseasQty: 20,
        inTransitQty: 0,
        localQty: 3,
        undatedTransitQty: 0,
        inTransitBatchCount: 0,
        localBatchCount: 1,
        overseasBatchCount: 2,
        nextTransitAt: null,
        nextTransitQty: 0,
        nextTransitEstimated: false,
        nextLocalAt: '2026-11-28',
        nextLocalQty: 3,
        batchCount: 3,
        updatedAt: '2026-11-26T00:00:00.000Z',
      },
    ]);
    assert.equal(merged.warehouseCode, 'ALL');
    assert.equal(merged.overseasQty, 30);
    assert.equal(merged.inTransitQty, 5);
    assert.equal(merged.localQty, 5);
    assert.equal(merged.batchCount, 6);
    assert.equal(merged.nextTransitAt, '2026-12-01');
    assert.equal(merged.updatedAt, '2026-11-26T00:00:00.000Z');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @scm/web exec tsx --test apps/web/server/lib/inventory-supply-lot-summary.test.ts`  
Expected: FAIL — `mergeWarehouseSummariesToSku` 未导出

- [ ] **Step 3: 实现合并函数 + SQL groupBy=sku 路径**

在 `inventory-supply-lot-summary.ts`：

1. 导出 `mergeWarehouseSummariesToSku(rows: SupplyLotSummaryRow[]): SupplyLotSummaryRow`：同 `skuId` 数量字段求和；`nextTransitAt` / `nextLocalAt` 取最早非空日期；`warehouseCode='ALL'`；`updatedAt` 取 max。
2. 扩展 `loadGroupedSummaries` / `countSupplyLotSummaries` / `listSupplyLotSummaries`：当 `groupBy === 'sku'` 时 `groupBy` 仅 `skuId, code, name`（无 `warehouseCode`）；enrich 时对该 SKU 拉全部 open lots（不按仓过滤），再 `enrichSupplyLotSummary`（base.`warehouseCode='ALL'`）。
3. CSV：`groupBy=sku` 时表头去掉「目的仓」，增加「合计」列（`local+inTransit+overseas`）；`sku_warehouse` 保持现状。
4. 路由 `GET /inventory/pools/summary` 与 `summary/export` 读取 `groupBy`（仅允许 `sku` | `sku_warehouse`，缺省 `sku_warehouse`）。

- [ ] **Step 4: 再跑测试**

Run: `pnpm --filter @scm/web exec tsx --test apps/web/server/lib/inventory-supply-lot-summary.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit（仅当用户要求）**

```bash
git add apps/web/server/lib/inventory-supply-lot-summary.ts apps/web/server/lib/inventory-supply-lot-summary.test.ts apps/web/server/routes/inventory-pools.ts
git commit -m "$(cat <<'EOF'
feat: add groupBy=sku for supply lot summaries

EOF
)"
```

---

### Task 2: 前端 API 透传 groupBy

**Files:**
- Modify: `apps/web/src/lib/api.ts`

**Interfaces:**
- Consumes: Task 1 的 `groupBy` 查询语义
- Produces: `SupplyLotSummaryFilters.groupBy?: 'sku' | 'sku_warehouse'`；`getSupplyLotSummaries` / `exportSupplyLotSummariesCsv` 写入 qs

- [ ] **Step 1: 扩展类型与客户端**

```ts
export type SupplyLotSummaryFilters = {
  q?: string;
  warehouse?: string;
  hasOverseas?: boolean;
  hasInTransit?: boolean;
  hasLocal?: boolean;
  hasUndatedTransit?: boolean;
  multiTransitBatch?: boolean;
  productScope?: ProductScope;
  groupBy?: 'sku' | 'sku_warehouse';
};
```

在 `getSupplyLotSummaries` / `exportSupplyLotSummariesCsv` 中：`if (params?.groupBy) qs.set('groupBy', params.groupBy);`

- [ ] **Step 2: 静态检查**

Run: `pnpm --filter @scm/web exec tsc --noEmit -p apps/web`（或仓库惯用的 typecheck 脚本）  
Expected: 无新增错误

- [ ] **Step 3: Commit（仅当用户要求）**

---

### Task 3: InventoryPoolsSkuDrawer

**Files:**
- Create: `apps/web/src/components/InventoryPoolsSkuDrawer.tsx`
- Optional test helpers 可内联组件内纯函数并单测：`apps/web/src/components/InventoryPoolsSkuDrawer.test.ts`（若仓库前端测试惯例允许；否则纯函数放到 `apps/web/src/lib/inventory-pools-sku-drawer.ts`）

**Interfaces:**
- Consumes: `api.getSupplyLots({ skuId, page: 1, pageSize: 100, productScope })`；`POOL_DISPLAY_LABEL`；`formatPlanningWarehouseLabel`
- Produces: `<InventoryPoolsSkuDrawer skuId skuCode skuName open onClose productScope summary?: { localQty, inTransitQty, overseasQty } />`

- [ ] **Step 1: 写分组纯函数测试**

```ts
// apps/web/src/lib/inventory-pools-sku-drawer.ts
export function groupLotsByPool(items: SupplyLotRow[]) {
  const order = ['local', 'in_transit', 'overseas'] as const;
  return order.map((id) => ({
    id,
    label: POOL_DISPLAY_LABEL[id],
    lots: items
      .filter((l) => l.pool === id)
      .sort((a, b) => (a.availableAt ?? '9999').localeCompare(b.availableAt ?? '9999')),
  }));
}
```

断言：三类顺序固定；空池仍返回（lots=[]）。

- [ ] **Step 2: 实现抽屉组件**

模式对齐 `InventoryOverviewRowDrawer`：`<dialog ref>` + `showModal` / `close`，`max-w-lg` 或 `max-w-xl` 右侧栏。

结构：
1. 顶栏：`{skuCode}` + 关闭；副标题 `skuName`；`Link`「打开库存时间轴」→ `/inventory/planning/${skuId}?scope=network`
2. 可选顶部合计条：国内未发 / 在途 / 海外 / 合计（来自列表行 summary）
3. 对 `groupLotsByPool` 结果每段：标题 + 汇总（件数=lots qty sum，批次数=lots.length，最近可用日=最早非空 availableAt）+ 表（数量、仓/位置用 `formatPlanningWarehouseLabel(code)`、生产状态/可出货日仅 local、预计可售日、来源）
4. `lots.length === 0` →「暂无」；`total > items.length` →「仅展示前 N 条」+ 链到 `?tab=pools&q=skuCode` 或时间轴

- [ ] **Step 3: 跑纯函数测试**

Run: `pnpm --filter @scm/web exec tsx --test apps/web/src/lib/inventory-pools-sku-drawer.test.ts`  
Expected: PASS

- [ ] **Step 4: Commit（仅当用户要求）**

---

### Task 4: 批次明细页改为方案 A

**Files:**
- Modify: `apps/web/src/pages/InventoryPoolsPage.tsx`

**Interfaces:**
- Consumes: `getSupplyLotSummaries({ groupBy: 'sku', ... })`；`InventoryPoolsSkuDrawer`
- Produces: 单列表 SKU 行；点行开抽屉；无双视图 / 无行内展开

- [ ] **Step 1: 删减状态与 UI**

删除：`viewMode`、`pool`、`VIEW_MODES`、`POOL_TABS`、`SummaryRow` 展开、`LotRow` 列表模式、批次视图专用 `dateUnknownOnly` 主路径（若保留筛选芯片可映射到 summary 的 having，否则去掉）。

- [ ] **Step 2: 列表请求**

```ts
const list = useQuery({
  queryKey: ['inventory-pools-sku-summary', page, pageSize, applied, productScope],
  queryFn: () =>
    api.getSupplyLotSummaries({
      ...toSummaryFilters(applied),
      groupBy: 'sku',
      page,
      pageSize,
      productScope,
    }),
});
```

表头：SKU、名称、国内未发、在途、海外库存、合计（`localQty+inTransitQty+overseasQty`）。行 `onClick` → `setDrawerSku(row)`。

- [ ] **Step 3: 页头壳层**

```tsx
<div className="space-y-6">
  <PageHeader
    title="批次明细"
    description="按 SKU 查看三类库存合计；点行查看国内未发 / 在途 / 海外库存的汇总与批次（含仓/位置）。默认由事实表权威行生成，本页只读。"
  >
    {/* 导出汇总 CSV（groupBy=sku）outline；从事实表同步 default */}
  </PageHeader>
  <ProductScopeSwitch />
  <Card>
    <CardHeader><CardTitle>SKU 三类合计（{total}）</CardTitle></CardHeader>
    <CardContent>
      {/* 筛选工具条：仓/位置、关键词、应用、快捷芯片 */}
      {/* 表格 + ListPagination */}
    </CardContent>
  </Card>
  <InventoryPoolsSkuDrawer ... />
</div>
```

- [ ] **Step 4: 浏览器手测清单**

1. `/inventory/overview?tab=pools` 列表无仓列、有合计  
2. 点行抽屉三段有数；仓/位置在批次行  
3. 「打开库存时间轴」进规划页网络视图  
4. 同步按钮仍可用  

- [ ] **Step 5: Commit（仅当用户要求）**

---

### Task 5: 当前库存 + 调拨明细壳层

**Files:**
- Modify: `apps/web/src/pages/CurrentStockPage.tsx`
- Modify: `apps/web/src/pages/TransferDetailPage.tsx`

**Interfaces:**
- Consumes: 现有 API 不变
- Produces: `space-y-6` + `PageHeader description` + 筛选在主 Card

- [ ] **Step 1: CurrentStockPage**

- 外层改 `space-y-6`
- `PageHeader title="当前库存" description="权威口径：…"`（把现有 `<p>` 挪进 description）
- `children` 清空或只留无筛选的操作（当前无导出则可空）
- KPI 网格保留
- 新主 `Card`：工具条放日期 `select` + SKU `Input`；其下原表格

- [ ] **Step 2: TransferDetailPage**

同样：description 收进 PageHeader；日期 / 上架筛选 / SKU 进主 Card 工具条；表格在 Card 内。

- [ ] **Step 3: 手测两 Tab 页头与筛选位置**

- [ ] **Step 4: Commit（仅当用户要求）**

---

### Task 6: 分仓明细 + 全链库存壳层

**Files:**
- Modify: `apps/web/src/pages/InventoryQueryPage.tsx`
- Modify: `apps/web/src/pages/ProcurementOpsPage.tsx`

**Interfaces:**
- Consumes: 现有 list API
- Produces: 无独立「筛选」Card；说明在 description

- [ ] **Step 1: InventoryQueryPage**

- 删除 `<p className="-mt-2 mb-2">…</p>`，改为 `PageHeader description="飞书分仓明细镜像；…"`
- 删除标题为「筛选」的 Card；把 `ProductScopeSwitch` 提到主 Card 前或工具条第一行
- 主 Card：`CardTitle`「分仓明细」；工具条含快照日期、输入框、「查询」、状态行 `InventorySnapshotStatusLine`；其下表格

- [ ] **Step 2: ProcurementOpsPage**

与分仓明细相同结构（文案改为全链库存）。

- [ ] **Step 3: 手测筛选仍生效、列设置/导出仍在页头**

- [ ] **Step 4: Commit（仅当用户要求）**

---

### Task 7: 未定仓壳层

**Files:**
- Modify: `apps/web/src/pages/InventoryUnallocatedPage.tsx`

- [ ] **Step 1: 对齐壳层**

- 已有 `description` 的 PageHeader 保留；外层已是 `space-y-6`
- KPI 保留在主 Card 前
- 将池 `select` + `ListSearchBar` 移入主 Card 工具条（不要散落在 KPI 与表之间的裸 flex）
- 主 Card `CardTitle`「未定仓批次（{total}）」

- [ ] **Step 2: 手测 skuId 深链与「查看全部」**

- [ ] **Step 3: Commit（仅当用户要求）**

---

### Task 8: 库存概览 SKU 全网链接

**Files:**
- Modify: `apps/web/src/pages/AlertsPage.tsx`（`grain === 'sku'` 表格行）

- [ ] **Step 1: SKU 编码可点**

将：

```tsx
<td className={stickySkuTd}>{a.skuCode}</td>
```

改为（仅 sku grain 表）：

```tsx
<td className={stickySkuTd}>
  <Link
    className="font-mono text-primary hover:underline"
    to={`/inventory/planning/${a.skuId}?scope=network`}
  >
    {a.skuCode}
  </Link>
</td>
```

确认已 `import { Link } from 'react-router-dom'`。

- [ ] **Step 2: 手测从概览进规划页网络视图**

- [ ] **Step 3: Commit（仅当用户要求）**

---

### Task 9: 验收、文档状态、Docker 重建

**Files:**
- Modify: `docs/superpowers/specs/2026-11-25-inventory-query-tabs-ui-design.md`（状态 → 已实现）

- [ ] **Step 1: 对照 spec 验收清单逐条勾选**

1. 7 Tab `PageHeader`+`description`，`space-y-6`  
2. 分仓/全链无独立筛选 Card  
3. 当前库存/调拨筛选在主 Card  
4. 批次明细 SKU 行 + 抽屉三类  
5. 无双视图/行内展开  
6. 抽屉与概览可进规划页  
7. Token 对齐  

- [ ] **Step 2: 跑相关单测**

```bash
pnpm --filter @scm/web exec tsx --test apps/web/server/lib/inventory-supply-lot-summary.test.ts
pnpm --filter @scm/web exec tsx --test apps/web/src/lib/inventory-pools-sku-drawer.test.ts
```

Expected: PASS

- [ ] **Step 3: 本地 Docker 重建**

```bash
pnpm docker:up
```

或仅 web：`docker compose build web && docker compose up -d web`  
确认 `web` Up/healthy。

- [ ] **Step 4: 更新 spec 状态为「已实现」**

- [ ] **Step 5: Commit（仅当用户要求）**

---

## Spec coverage (self-review)

| Spec 要求 | Task |
|-----------|------|
| 统一壳层 space-y-6 / PageHeader description | 4–7 |
| 分仓/全链取消筛选 Card | 6 |
| 当前库存/调拨筛选进主 Card | 5 |
| 批次明细方案 A 列表+抽屉 | 1–4 |
| 仓/位置仅抽屉批次行 | 3–4 |
| 概览 SKU 链规划页 | 8 |
| 不改权威口径 / 不内嵌时间轴 | 全局约束 |
| Docker 交付 | 9 |

无 TBD；`groupBy` 缺省 `sku_warehouse` 保证旧调用兼容。
