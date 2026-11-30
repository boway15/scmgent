# 批次明细抽屉可读性 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 批次明细抽屉按池展示业务字段：海外「仓区→仓库→数量」、在途「调拨明细单号+到货日期」、国内「需求单号+货好时间」；海外权威粒度从仓区改为仓库。

**Architecture:** 改 `authorityRowsFromQueryPayloads` 的 `locationCode` 为仓库名（不再按 zone 合并）；调拨/跟单把业务单号写入 `sourceRef`，跟单货好时间写入 `availableAt`；`buildLotsFromStockPositions` 产出 `zoneCode`/`sourceDocNo`/`shipReadyAt`；`inventory_supply_lots` 增列并经 `listSupplyLots` 暴露；抽屉按池换列。

**Tech Stack:** Hono、React、Drizzle、`node:test` + `tsx --test`、scm-design Token

**Spec:** `docs/superpowers/specs/2026-11-25-inventory-pools-drawer-clarity-design.md`

## Global Constraints

- 三类互斥口径与汇总三列含义不变（海外库存 = overseas + platform 合计）
- 海外抽屉仅三列：仓区 | 仓库 | 数量
- 在途/国内用业务单号替换「来源」位，不再展示裸露 `stock_position`
- 国内仍不指定物理仓；抽屉不展示逻辑仓长文案
- 用户未明确要求时不要 git commit；计划中的 commit 步可跳过或等用户指示
- 交付后默认本地 `pnpm docker:up`（或仅 rebuild web）

---

## File Structure

| 文件 | 职责 |
|------|------|
| `apps/web/server/lib/stock-position.ts` | 海外按仓库 location；调拨单号列解析 |
| `apps/web/server/lib/stock-position.test.ts` | 上述纯函数单测 |
| `apps/web/server/lib/stock-position-build.ts` | 调拨 `sourceRef` 改用单号 |
| `apps/web/server/lib/procurement-feishu-supply.ts` | （若需）复用 `parseProcurementMirrorDate`；跟单字段已在此 |
| `apps/web/server/lib/inventory-supply-lots.ts` | `BuiltSupplyLot` 增 `zoneCode` / `sourceDocNo` |
| `apps/web/server/lib/inventory-supply-lots-from-stock-position.ts` | 映射 zone/单号/货好时间 |
| `apps/web/server/lib/inventory-supply-lots-from-stock-position.test.ts` | 映射单测 |
| `packages/db/src/schema/inventory-supply-lots.ts` | 表字段 `zone_code` / `source_doc_no` |
| `packages/db/drizzle/0154_supply_lots_zone_source_doc.sql` | 迁移 |
| `packages/db/drizzle/meta/_journal.json` | 登记 0154 |
| `apps/web/server/lib/inventory-supply-lot-sync.ts` | persist + `listSupplyLots` 读写新列 |
| `apps/web/src/lib/api.ts` | `SupplyLotRow` 类型 |
| `apps/web/src/components/InventoryPoolsSkuDrawer.tsx` | 按池换列 |

---

### Task 1: 海外权威按仓库分行

**Files:**
- Modify: `apps/web/server/lib/stock-position.ts`（`sliceFromWarehouseLabel`、`authorityRowsFromQueryPayloads` 聚合）
- Modify: `apps/web/server/lib/stock-position.test.ts`

**Interfaces:**
- Consumes: `classifyWarehouseZone(warehouseName)`
- Produces: `StockPositionRow.locationCode` = **仓库名**（宽表列后缀或长表「仓库」）；同 SKU×stage×仓库 才合并；`sourceRef` 仍为列名；stage/zone 判定逻辑不变（仍用 `classifyWarehouseZone` 得 stage）

- [ ] **Step 1: 写失败测试 — 同仓区两仓分行且数量不合并丢行**

在 `stock-position.test.ts` 的 `authorityRowsFromQueryPayloads` 下增加（若现有「美东」用例依赖 location=zone，一并改断言）：

```ts
it('keeps separate overseas rows per warehouse label under the same zone', () => {
  const { rows } = authorityRowsFromQueryPayloads([
    {
      skuCode: 'A1',
      payload: {
        海外仓库存_美东: '10',
        '海外仓库存_HK-SLM美东芝加哥仓-转运仓': '3',
      },
    },
  ]);
  const overseas = rows.filter((r) => r.stage === 'overseas');
  assert.equal(overseas.length, 2);
  assert.equal(
    overseas.reduce((s, r) => s + r.qty, 0),
    13,
  );
  const locations = overseas.map((r) => r.locationCode).sort();
  assert.deepEqual(locations, ['HK-SLM美东芝加哥仓-转运仓', '美东'].sort());
});
```

同时把既有断言从「location 为 zone」改为「location 为仓库名」，例如 `美东` 行 `locationCode === '美东'`；`byStage('overseas')` 合计断言保持不变。

- [ ] **Step 2: 跑测确认失败**

```bash
pnpm exec tsx --test apps/web/server/lib/stock-position.test.ts
```

Expected: 新用例 FAIL（仍按 zone 合并或 location 仍为 `US-EAST`）

- [ ] **Step 3: 改 `sliceFromWarehouseLabel` + 聚合键**

```ts
// sliceFromWarehouseLabel 返回：
locationCode: input.warehouseName.trim(), // 不再用 classified.zoneCode
// stage 仍来自 classified.stockRole；unknown 仍 !classified

// authorityRowsFromQueryPayloads 聚合：
const aggKey = `${slice.skuCode}\0${slice.stage}\0${slice.locationCode}`;
// locationBasis: classified 有 zone 且非 UNKNOWN → actual；否则 unassigned
// 未知仓 issues 的 locationCode 用仓库名
```

`absorbQueryOverseasSlice` 的 key 已含 `column`，可保持。确保 `warehouseName` 空串仍跳过。

- [ ] **Step 4: 跑测通过**

```bash
pnpm exec tsx --test apps/web/server/lib/stock-position.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit（可选）**

```bash
git add apps/web/server/lib/stock-position.ts apps/web/server/lib/stock-position.test.ts
git commit -m "$(cat <<'EOF'
fix: store overseas stock positions by warehouse label

EOF
)"
```

---

### Task 2: 调拨明细单号写入 sourceRef

**Files:**
- Modify: `apps/web/server/lib/stock-position.ts`（`resolveTransferDetailColumns`）
- Modify: `apps/web/server/lib/stock-position-build.ts`（构造 `TransferTransitInput.sourceRef`）
- Modify: `apps/web/server/lib/stock-position.test.ts`

**Interfaces:**
- Consumes: 调拨 payload 字段名
- Produces: `resolveTransferDetailColumns` 增加 `docNo: string | null`；构建时 `sourceRef = docNo || \`row:${index}\``（截断至 `source_ref` 长度 200）

- [ ] **Step 1: 写失败测试**

```ts
it('resolves 调拨明细单号 / 单据编号 as docNo', () => {
  const cols = resolveTransferDetailColumns([
    '单据编号',
    'SKU编码',
    '发货数量',
    '目的仓',
    '运输状态',
  ]);
  assert.equal(cols.docNo, '单据编号');
});

it('prefers 调拨明细单号 over 单据编号', () => {
  const cols = resolveTransferDetailColumns([
    '调拨明细单号',
    '单据编号',
    'SKU',
    '调拨数量',
  ]);
  assert.equal(cols.docNo, '调拨明细单号');
});
```

- [ ] **Step 2: 跑测确认失败**

```bash
pnpm exec tsx --test apps/web/server/lib/stock-position.test.ts
```

Expected: FAIL（无 `docNo`）

- [ ] **Step 3: 实现列别名 + build 写入**

在 `stock-position.ts`：

```ts
const DOC_NO_ALIASES = ['调拨明细单号', '单据编号', '调拨单号', '明细单号'];
// resolveTransferDetailColumns return 增加：
docNo: pick(DOC_NO_ALIASES),
```

在 `stock-position-build.ts` 映射 inputs 处：

```ts
const docRaw = colMap.docNo ? row.payload[colMap.docNo] : undefined;
const docNo = (docRaw ?? '').trim();
sourceRef: (docNo || `row:${index}`).slice(0, 200),
```

- [ ] **Step 4: 跑测通过**

```bash
pnpm exec tsx --test apps/web/server/lib/stock-position.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit（可选）**

```bash
git add apps/web/server/lib/stock-position.ts apps/web/server/lib/stock-position-build.ts apps/web/server/lib/stock-position.test.ts
git commit -m "$(cat <<'EOF'
fix: prefer transfer detail document numbers in sourceRef

EOF
)"
```

---

### Task 3: 国内需求单号 + 货好时间进入权威行

**Files:**
- Modify: `apps/web/server/lib/stock-position.ts`（`authorityRowsFromFollowUp`）
- Modify: `apps/web/server/lib/stock-position.test.ts`（若有跟单用例则扩展；否则新增）

**Interfaces:**
- Consumes: `rowData['需求单号']`、`parseProcurementMirrorDate(rowData['预计货好时间'])`
- Produces: `sourceRef = 需求单号.trim() || 原 sourceRef`；`availableAt = 货好日`（有则 `dateBasis: 'estimated'`，无则保持现逻辑 `null` + unknown/estimated）

- [ ] **Step 1: 写失败测试**

```ts
it('writes 需求单号 to sourceRef and 预计货好时间 to availableAt', () => {
  const { rows } = authorityRowsFromFollowUp([
    {
      sourceRef: 'bitable-1',
      rowData: {
        SKU: 'A1',
        单据状态: '待入库',
        未调拨数量: '5',
        需求单号: 'REQ-9',
        预计货好时间: '2026-12-15',
      },
    },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.sourceRef, 'REQ-9');
  assert.equal(rows[0]!.availableAt, '2026-12-15');
});
```

（字段名若与现有跟单测试 fixture 不一致，对齐 `isDomesticUnshippedDocStatus` / `resolveDomesticUnshippedQty` 实际读取的键。）

- [ ] **Step 2: 跑测确认失败**

```bash
pnpm exec tsx --test apps/web/server/lib/stock-position.test.ts
```

Expected: FAIL

- [ ] **Step 3: 实现**

在 `authorityRowsFromFollowUp` 的 `out.push` 前：

```ts
const requestNo = (data['需求单号'] ?? '').trim();
const shipReadyAt = parseProcurementMirrorDate(data['预计货好时间']);
// push:
sourceRef: requestNo || row.sourceRef,
availableAt: shipReadyAt,
dateBasis: shipReadyAt
  ? 'estimated'
  : stage === 'factory_pending'
    ? 'unknown'
    : 'estimated',
```

从 `procurement-feishu-supply.js` import `parseProcurementMirrorDate`（若尚未导入）。

- [ ] **Step 4: 跑测通过**

```bash
pnpm exec tsx --test apps/web/server/lib/stock-position.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit（可选）**

```bash
git add apps/web/server/lib/stock-position.ts apps/web/server/lib/stock-position.test.ts
git commit -m "$(cat <<'EOF'
fix: attach follow-up request no and goods-ready date to factory positions

EOF
)"
```

---

### Task 4: 批次表增列 + 从头寸映射 zone/单号/货好

**Files:**
- Modify: `packages/db/src/schema/inventory-supply-lots.ts`
- Create: `packages/db/drizzle/0154_supply_lots_zone_source_doc.sql`
- Modify: `packages/db/drizzle/meta/_journal.json`（idx 156, tag `0154_supply_lots_zone_source_doc`）
- Modify: `apps/web/server/lib/inventory-supply-lots.ts`（`BuiltSupplyLot`）
- Modify: `apps/web/server/lib/inventory-supply-lots-from-stock-position.ts`
- Modify: `apps/web/server/lib/inventory-supply-lots-from-stock-position.test.ts`
- Modify: `apps/web/server/lib/inventory-supply-lot-sync.ts`（`persistBuiltLots`、`listSupplyLots`）
- Modify: `apps/web/src/lib/api.ts`（`SupplyLotRow`）

**Interfaces:**
- Consumes: Task 1–3 的 `locationCode` / `sourceRef` / `availableAt`
- Produces:
  - DB: `zone_code varchar(40)` nullable；`source_doc_no varchar(100)` nullable
  - `BuiltSupplyLot.zoneCode?: string | null`；`sourceDocNo?: string | null`；local 时 `shipReadyAt` 来自头寸 `availableAt`
  - `listSupplyLots` / `SupplyLotRow` 含 `zoneCode`、`sourceDocNo`

映射规则：

```ts
// overseas / platform → pool overseas:
warehouseCode = locationCode.slice(0, 100)  // 仓库名
zoneCode = classifyWarehouseZone(locationCode)?.zoneCode ?? null
sourceDocNo = null
shipReadyAt = null

// transit:
warehouseCode = UNASSIGNED→OVERSEAS else locationCode
zoneCode = null
sourceDocNo = sourceRef 不以 'row:' 开头则用 sourceRef，否则 null
// 或更简单：sourceDocNo = sourceRef（UI 对 row: 显示 —）
shipReadyAt = null
availableAt 照旧

// factory local:
warehouseCode = IN-PRODUCTION
zoneCode = null
sourceDocNo = sourceRef（需求单号）
shipReadyAt = availableAt（货好时间）
// availableAt 可继续等于货好日，供 eligibility；抽屉国内不展示可售日
```

`sourceDocNo` 展示规则（UI Task 5）：若为空或匹配 `/^row:\d+$/` 或像 UUID/bitable 的无业务单号，显示 `—`。推荐在映射层：仅当 `sourceRef` 不像 `row:\d+` 时写入 `sourceDocNo`。

- [ ] **Step 1: 写失败测试（映射）**

```ts
it('maps overseas warehouse + zoneCode from location label', () => {
  const { lots } = buildLotsFromStockPositions({
    today: '2026-11-25',
    rows: [
      {
        skuId: 'sku-a',
        skuCode: 'A1',
        stage: 'overseas',
        locationCode: '美东',
        qty: 10,
        availableAt: null,
        dateBasis: 'actual',
        sourceRef: '海外仓库存_美东',
      },
    ],
  });
  assert.equal(lots[0]!.warehouseCode, '美东');
  assert.equal(lots[0]!.zoneCode, 'US-EAST');
  assert.equal(lots[0]!.sourceDocNo ?? null, null);
});

it('maps transit sourceDocNo and local shipReadyAt', () => {
  const { lots } = buildLotsFromStockPositions({
    today: '2026-11-25',
    rows: [
      {
        skuId: 'sku-a',
        skuCode: 'A1',
        stage: 'transit',
        locationCode: 'WH1',
        qty: 2,
        availableAt: '2026-12-01',
        dateBasis: 'confirmed',
        sourceRef: 'TD-001',
      },
      {
        skuId: 'sku-a',
        skuCode: 'A1',
        stage: 'factory_ready',
        locationCode: 'UNASSIGNED',
        qty: 5,
        availableAt: '2026-12-15',
        dateBasis: 'estimated',
        sourceRef: 'REQ-9',
      },
    ],
  });
  const transit = lots.find((l) => l.pool === 'in_transit')!;
  const local = lots.find((l) => l.pool === 'local')!;
  assert.equal(transit.sourceDocNo, 'TD-001');
  assert.equal(local.sourceDocNo, 'REQ-9');
  assert.equal(local.shipReadyAt, '2026-12-15');
});
```

更新既有测试：海外 `locationCode: 'US-WEST'` 的用例改为仓库名（如真实仓名），并断言 `zoneCode`；或保留 zone 码作为 location 时 `classifyWarehouseZone` 可能返回 null——按 Task 1 新语义用中文仓名。

- [ ] **Step 2: 跑测确认失败**

```bash
pnpm exec tsx --test apps/web/server/lib/inventory-supply-lots-from-stock-position.test.ts
```

Expected: FAIL

- [ ] **Step 3: Schema + 迁移 + 映射 + persist/list**

迁移 SQL：

```sql
ALTER TABLE "inventory_supply_lots" ADD COLUMN IF NOT EXISTS "zone_code" varchar(40);
--> statement-breakpoint
ALTER TABLE "inventory_supply_lots" ADD COLUMN IF NOT EXISTS "source_doc_no" varchar(100);
```

Journal 追加 idx 156 / tag `0154_supply_lots_zone_source_doc`。

`BuiltSupplyLot` 与 `persistBuiltLots` insert/onConflictDoUpdate 包含新列；`listSupplyLots` select 新列；`api.ts`：

```ts
zoneCode: string | null;
sourceDocNo: string | null;
```

- [ ] **Step 4: 跑测通过 + 迁移**

```bash
pnpm exec tsx --test apps/web/server/lib/inventory-supply-lots-from-stock-position.test.ts
pnpm db:migrate
```

Expected: 测试 PASS；迁移成功

- [ ] **Step 5: Commit（可选）**

```bash
git add packages/db apps/web/server/lib/inventory-supply-lots.ts apps/web/server/lib/inventory-supply-lots-from-stock-position.ts apps/web/server/lib/inventory-supply-lots-from-stock-position.test.ts apps/web/server/lib/inventory-supply-lot-sync.ts apps/web/src/lib/api.ts
git commit -m "$(cat <<'EOF'
feat: persist zone and source document number on supply lots

EOF
)"
```

---

### Task 5: 抽屉按池换列

**Files:**
- Modify: `apps/web/src/components/InventoryPoolsSkuDrawer.tsx`

**Interfaces:**
- Consumes: `SupplyLotRow.zoneCode` / `sourceDocNo` / `shipReadyAt` / `availableAt` / `warehouseCode` / `qty`
- Produces: 按池表头与行；空值 `—`

- [ ] **Step 1: 改 `PoolLotRow` 与表头**

海外：

| 仓区 | 仓库 | 数量 |
| `lot.zoneCode \|\| '未知'` | `formatPlanningWarehouseLabel(lot.warehouseCode)` 或直接仓库名 | `qty` |

在途：

| 数量 | 目的仓 | 到货日期 | 调拨明细单号 |
| qty | warehouse 文案 | `availableAt \|\| '—'` | `sourceDocNo \|\| '—'` |

国内：

| 数量 | 采购跟单需求单号 | 货好时间 |
| qty | `sourceDocNo \|\| '—'` | `shipReadyAt \|\| '—'` |

删除共用「预计可售日」「来源」及国内生产状态/可出货日/仓位列。`shareSourceLabel` 若仍有占比拆仓，仅在在途目的仓旁保留 hint（可选）；海外不需要。

表头按 `group.id` 分支，与行一致。

- [ ] **Step 2: 本地类型检查**

```bash
pnpm --filter web exec tsc -p tsconfig.json --noEmit
```

（若 monorepo 脚本不同，用仓库惯用的 web typecheck 命令。）Expected: 无因 `SupplyLotRow` 新字段导致的错误。

- [ ] **Step 3: Commit（可选）**

```bash
git add apps/web/src/components/InventoryPoolsSkuDrawer.tsx
git commit -m "$(cat <<'EOF'
feat: show business columns in inventory pools SKU drawer

EOF
)"
```

---

### Task 6: 重建、同步与验收

**Files:** 无新文件；运行环境

- [ ] **Step 1: Docker 重建 web**

```bash
pnpm docker:up
```

或仅：

```bash
docker compose build web && docker compose up -d web
```

确认 `web` Up/healthy。

- [ ] **Step 2: 重跑供给批次同步**

在库存查询「批次明细」触发同步，或：

```bash
# 按现网方式调用 POST /api/inventory/pools/sync（需登录/环境）
```

无新 `zoneCode`/`sourceDocNo` 的旧行在同步前抽屉显示 `—` 属预期。

- [ ] **Step 3: 手工验收（对照 spec）**

1. 海外：仅仓区|仓库|数量；同仓区多仓分行；合计≈汇总卡  
2. 在途：单号 + 到货日期；无 `stock_position` 文案  
3. 国内：需求单号 + 货好时间；无逻辑仓长文案  
4. 相关单测全绿：

```bash
pnpm exec tsx --test apps/web/server/lib/stock-position.test.ts apps/web/server/lib/inventory-supply-lots-from-stock-position.test.ts
```

- [ ] **Step 4: 将 spec 状态改为「已实现」**

编辑 `docs/superpowers/specs/2026-11-25-inventory-pools-drawer-clarity-design.md` 头部 `状态：已实现`。

---

## Self-Review

1. **Spec coverage:** 海外三列+按仓分行 → T1+T4+T5；在途单号/到货 → T2+T4+T5；国内单号/货好 → T3+T4+T5；空值/同步/验收 → T6；非目标未纳入。  
2. **Placeholders:** 无 TBD；测试与关键代码块已写出。  
3. **Types:** `zoneCode` / `sourceDocNo` 在 BuiltSupplyLot → DB → list → `SupplyLotRow` → UI 一致。
