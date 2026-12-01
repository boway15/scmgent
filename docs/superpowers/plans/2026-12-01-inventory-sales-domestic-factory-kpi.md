# 存销分析国内工厂看板 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在存销分析上方增加「国内未发」和「国内可售天数」两张卡，按 SKU 去重、用全网日均做算术平均；选了仓区或履约区域时不显示数字。

**Architecture:** 立方重建时把国内未发大于 0 的 SKU 写入 `inventory_sales_domestic_skus`，近 30 日总销量用重建时已经取出的 SKU 窗口合计。概览接口按 SKU 筛选读这张表，在查询时做算术平均。仓区行表、明细、导出、五维归类不读这张表。

**Tech Stack:** Postgres + Drizzle、Hono、React、`node:test` + `tsx`。

## Global Constraints

- 明细表、抽屉、导出、五维归类、现有四张仓区卡的口径不改。
- 国内未发是 `IN-PRODUCTION` 在产量，只统计大于 0 的 SKU，不并进有效供给。
- 可售天数 = 有动销 SKU 的「国内未发 ÷（近 30 日总销量 ÷ 30）」算术平均。总销量含英国、加拿大。无动销不进平均，全部无动销时 `avgCoverDays` 为 null。
- 只有国内未发、没有仓区行的 SKU 也要写入。
- 缩小范围：SKU 搜索、商品范围、项目组、账号数据范围、生命周期、销售国家。
- 不改变数字：主风险、覆盖组距、隐藏空闲行。页面没有品类筛选，不按品类过滤。
- 仓区多选非空，或履约区域非空（含 OTHER），`applicable` 为 false，四个数字为 null，不查询国内表。
- 已有 ready run 不回填。没有事实行时，未选仓区则件数 0、天数 null。
- `domestic` 是概览对象上与 `totals` 并列的字段，不放进 `totals` 内部。

---

### Task 1: 国内事实与天数纯函数

**Files:**
- Create: `apps/web/server/lib/inventory-sales-domestic.ts`
- Test: `apps/web/server/lib/inventory-sales-domestic.test.ts`

**Interfaces:**
- Consumes: 无
- Produces:
  - `buildDomesticSkuFact(input) => DomesticSkuFact | null`
  - `summarizeDomesticSkuFacts(facts) => DomesticOverviewNumbers`
  - `inactiveDomesticOverview() => DomesticOverviewNumbers`
  - `isDomesticOverviewApplicable(filters) => boolean`
  - `DomesticSkuFact`、`DomesticOverviewNumbers`、`DomesticSkuFilter`

- [ ] **Step 1: Write the failing test**

Create `apps/web/server/lib/inventory-sales-domestic.test.ts`:

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDomesticSkuFact,
  inactiveDomesticOverview,
  isDomesticOverviewApplicable,
  summarizeDomesticSkuFacts,
} from './inventory-sales-domestic.js';

describe('buildDomesticSkuFact', () => {
  it('keeps network sales and drops zero qty', () => {
    const fact = buildDomesticSkuFact({
      skuId: 'sku-1',
      skuCode: 'SKU-001',
      productScope: 'goods',
      lifecycle: null,
      salesCountry: 'US',
      qtyDomesticUnshipped: 15,
      networkSales30d: 90,
    });
    assert.deepEqual(fact, {
      skuId: 'sku-1',
      skuCode: 'SKU-001',
      productScope: 'goods',
      lifecycle: null,
      salesCountry: 'US',
      qtyDomesticUnshipped: 15,
      networkSales30d: 90,
    });
    assert.equal(
      buildDomesticSkuFact({
        skuId: 'sku-0',
        skuCode: 'SKU-000',
        productScope: 'goods',
        lifecycle: '在售',
        salesCountry: null,
        qtyDomesticUnshipped: 0,
        networkSales30d: 90,
      }),
      null,
    );
  });
});

describe('summarizeDomesticSkuFacts', () => {
  it('averages per-SKU cover and skips zero-velocity SKUs', () => {
    const summary = summarizeDomesticSkuFacts([
      { qtyDomesticUnshipped: 30, networkSales30d: 30 },
      { qtyDomesticUnshipped: 10, networkSales30d: 60 },
      { qtyDomesticUnshipped: 8, networkSales30d: 0 },
    ]);
    assert.equal(summary.applicable, true);
    assert.equal(summary.qtySum, 48);
    assert.equal(summary.skuCount, 3);
    assert.equal(summary.withVelocitySkuCount, 2);
    assert.equal(summary.avgCoverDays, 17.5);
  });

  it('returns null days when every domestic SKU has no sales', () => {
    const summary = summarizeDomesticSkuFacts([
      { qtyDomesticUnshipped: 4, networkSales30d: 0 },
    ]);
    assert.equal(summary.qtySum, 4);
    assert.equal(summary.skuCount, 1);
    assert.equal(summary.withVelocitySkuCount, 0);
    assert.equal(summary.avgCoverDays, null);
  });
});

describe('isDomesticOverviewApplicable', () => {
  it('turns off only for warehouse or fulfillment region', () => {
    assert.equal(isDomesticOverviewApplicable({}), true);
    assert.equal(isDomesticOverviewApplicable({ warehouseCodes: ['  '] }), true);
    assert.equal(isDomesticOverviewApplicable({ fulfillmentRegion: '' }), true);
    assert.equal(isDomesticOverviewApplicable({ warehouseCodes: ['US-EAST'] }), false);
    assert.equal(isDomesticOverviewApplicable({ fulfillmentRegion: 'EU' }), false);
    assert.equal(isDomesticOverviewApplicable({ fulfillmentRegion: ' OTHER ' }), false);
    assert.deepEqual(inactiveDomesticOverview(), {
      applicable: false,
      qtySum: null,
      skuCount: null,
      avgCoverDays: null,
      withVelocitySkuCount: null,
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts`

Expected: FAIL，找不到 `./inventory-sales-domestic.js`。

- [ ] **Step 3: Write minimal implementation**

Create `apps/web/server/lib/inventory-sales-domestic.ts` with the pure functions below. 查询函数留到 Task 4，本任务不要 import `@scm/db`。

```ts
import type { ProductScope } from './planning-accessory-filter.js';

export type DomesticSkuFact = {
  skuId: string;
  skuCode: string;
  productScope: ProductScope;
  lifecycle: string | null;
  salesCountry: string | null;
  qtyDomesticUnshipped: number;
  networkSales30d: number;
};

export type DomesticOverviewNumbers = {
  applicable: boolean;
  qtySum: number | null;
  skuCount: number | null;
  avgCoverDays: number | null;
  withVelocitySkuCount: number | null;
};

export type DomesticSkuFilter = {
  q?: string;
  warehouseCodes?: string[];
  projectGroups?: string[];
  lifecycles?: string[];
  productScope?: string;
  salesCountry?: string;
  fulfillmentRegion?: string;
  projectGroupScope?: import('./data-scope.js').ProjectGroupScope;
};

export function buildDomesticSkuFact(input: {
  skuId: string;
  skuCode: string;
  productScope: ProductScope;
  lifecycle: string | null;
  salesCountry: string | null;
  qtyDomesticUnshipped: number;
  networkSales30d: number;
}): DomesticSkuFact | null {
  const qty = Math.max(0, Math.trunc(input.qtyDomesticUnshipped));
  if (qty <= 0) return null;
  return {
    skuId: input.skuId,
    skuCode: input.skuCode,
    productScope: input.productScope,
    lifecycle: input.lifecycle,
    salesCountry: input.salesCountry,
    qtyDomesticUnshipped: qty,
    networkSales30d: Math.max(0, Math.trunc(input.networkSales30d)),
  };
}

export function inactiveDomesticOverview(): DomesticOverviewNumbers {
  return {
    applicable: false,
    qtySum: null,
    skuCount: null,
    avgCoverDays: null,
    withVelocitySkuCount: null,
  };
}

export function isDomesticOverviewApplicable(filters: {
  warehouseCodes?: string[];
  fulfillmentRegion?: string;
}): boolean {
  const warehouses = (filters.warehouseCodes ?? []).map((code) => code.trim()).filter(Boolean);
  if (warehouses.length > 0) return false;
  if ((filters.fulfillmentRegion ?? '').trim() !== '') return false;
  return true;
}

export function summarizeDomesticSkuFacts(
  facts: Array<{ qtyDomesticUnshipped: number; networkSales30d: number }>,
): DomesticOverviewNumbers {
  let qtySum = 0;
  let skuCount = 0;
  let withVelocitySkuCount = 0;
  let coverSum = 0;
  for (const fact of facts) {
    const qty = fact.qtyDomesticUnshipped;
    if (!(qty > 0)) continue;
    skuCount += 1;
    qtySum += qty;
    if (fact.networkSales30d > 0) {
      withVelocitySkuCount += 1;
      coverSum += (qty * 30) / fact.networkSales30d;
    }
  }
  return {
    applicable: true,
    qtySum,
    skuCount,
    withVelocitySkuCount,
    avgCoverDays: withVelocitySkuCount > 0 ? coverSum / withVelocitySkuCount : null,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts`

Expected: PASS，3 个用例。

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/inventory-sales-domestic.ts apps/web/server/lib/inventory-sales-domestic.test.ts
git commit -m "feat: add domestic factory cover-day calculations"
```

---

### Task 2: 国内 SKU 事实表

**Files:**
- Modify: `packages/db/src/schema/inventory-sales-analytics.ts`
- Create: `packages/db/drizzle/0161_inventory_sales_domestic_skus.sql`
- Modify: `packages/db/drizzle/meta/_journal.json`

**Interfaces:**
- Consumes: 现有 `inventorySalesCubeRuns`
- Produces: `inventorySalesDomesticSkus`，由 `packages/db/src/schema/index.ts` 已有的 `export * from './inventory-sales-analytics'` 导出

- [ ] **Step 1: Add the Drizzle table**

在 `packages/db/src/schema/inventory-sales-analytics.ts` 的 `inventorySalesCubeRows` 定义之后追加：

```ts
export const inventorySalesDomesticSkus = pgTable(
  'inventory_sales_domestic_skus',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => inventorySalesCubeRuns.id, { onDelete: 'cascade' }),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id),
    skuCode: varchar('sku_code', { length: 64 }).notNull(),
    productScope: varchar('product_scope', { length: 32 }).notNull(),
    lifecycle: varchar('lifecycle', { length: 64 }),
    salesCountry: varchar('sales_country', { length: 64 }),
    qtyDomesticUnshipped: integer('qty_domestic_unshipped').notNull(),
    networkSales30d: integer('network_sales_30d').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniq: uniqueIndex('inventory_sales_domestic_skus_run_sku_uidx').on(t.runId, t.skuId),
    runIdx: index('inventory_sales_domestic_skus_run_idx').on(t.runId),
  }),
);
```

- [ ] **Step 2: Add the SQL migration**

Create `packages/db/drizzle/0161_inventory_sales_domestic_skus.sql`:

```sql
CREATE TABLE IF NOT EXISTS "inventory_sales_domestic_skus" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "sku_id" uuid NOT NULL,
  "sku_code" varchar(64) NOT NULL,
  "product_scope" varchar(32) NOT NULL,
  "lifecycle" varchar(64),
  "sales_country" varchar(64),
  "qty_domestic_unshipped" integer NOT NULL,
  "network_sales_30d" integer NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inventory_sales_domestic_skus"
    ADD CONSTRAINT "inventory_sales_domestic_skus_run_id_inventory_sales_cube_runs_id_fk"
    FOREIGN KEY ("run_id") REFERENCES "public"."inventory_sales_cube_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inventory_sales_domestic_skus"
    ADD CONSTRAINT "inventory_sales_domestic_skus_sku_id_skus_id_fk"
    FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_sales_domestic_skus_run_sku_uidx"
  ON "inventory_sales_domestic_skus" ("run_id", "sku_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_sales_domestic_skus_run_idx"
  ON "inventory_sales_domestic_skus" ("run_id");
```

把下面这项追加到 `packages/db/drizzle/meta/_journal.json` 的 `entries` 数组末尾。`idx` 必须比当前最后一项大 1；若文件里最后一项已经不是 162，顺延，不要重排旧项。

```json
{
  "idx": 163,
  "version": "6",
  "when": 1791164000000,
  "tag": "0161_inventory_sales_domestic_skus",
  "breakpoints": true
}
```

- [ ] **Step 3: Commit**

```bash
git add packages/db/src/schema/inventory-sales-analytics.ts packages/db/drizzle/0161_inventory_sales_domestic_skus.sql packages/db/drizzle/meta/_journal.json
git commit -m "feat: add inventory sales domestic SKU snapshot"
```

---

### Task 3: 重建时写入国内事实

**Files:**
- Modify: `apps/web/server/lib/inventory-sales-cube.ts`
- Test: `apps/web/server/lib/inventory-sales-cube.test.ts`

**Interfaces:**
- Consumes: `buildDomesticSkuFact`、`DomesticSkuFact`、`buildCubeRowsForSku`
- Produces: `assembleCubeSkuOutputs(input) => { rows: CubeRowForSku[]; domestic: DomesticSkuFact | null }`

- [ ] **Step 1: Write the failing test**

在 `apps/web/server/lib/inventory-sales-cube.test.ts` 增加 import：`assembleCubeSkuOutputs`。在 `buildCubeRowsForSku` 的 describe 之后追加：

```ts
describe('assembleCubeSkuOutputs', () => {
  it('keeps domestic qty when the SKU has no warehouse row', () => {
    const assembled = assembleCubeSkuOutputs({
      cube: baseInput({
        share: { method: 'unallocated', shareSum: 0, shareSumWarning: false, weights: [] },
        overseasAvailable: 0,
        overseasInTransit: 0,
        nativeByWarehouse: new Map([
          ['IN-PRODUCTION', { qtyAvailable: 0, qtyInTransit: 0, qtyInProduction: 15 }],
        ]),
        sales30d: 40,
      }),
      qtyDomesticUnshipped: 15,
      networkSales30d: 90,
    });
    assert.equal(assembled.rows.length, 0);
    assert.equal(assembled.domestic?.qtyDomesticUnshipped, 15);
    assert.equal(assembled.domestic?.networkSales30d, 90);
  });

  it('drops a zero domestic qty even when warehouse rows exist', () => {
    const assembled = assembleCubeSkuOutputs({
      cube: baseInput({}),
      qtyDomesticUnshipped: 0,
      networkSales30d: 100,
    });
    assert.equal(assembled.rows.length, 2);
    assert.equal(assembled.domestic, null);
  });
});
```

`networkSales30d: 90` 大于仓区可分摊的 `sales30d: 40`，用来锁住英国、加拿大留在国内事实里，不从仓区行之和回推。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-cube.test.ts`

Expected: FAIL，`assembleCubeSkuOutputs` 未导出。

- [ ] **Step 3: Export the assembler and call it from rebuild**

在 `apps/web/server/lib/inventory-sales-cube.ts` 顶部 import 增加：

```ts
import {
  buildDomesticSkuFact,
  type DomesticSkuFact,
} from './inventory-sales-domestic.js';
import { inventorySalesDomesticSkus } from '@scm/db';
```

`@scm/db` 的现有 import 里追加 `inventorySalesDomesticSkus`，不要新增第二段 db import。

在 `buildCubeRowsForSku` 函数之后追加：

```ts
export function assembleCubeSkuOutputs(input: {
  cube: BuildCubeRowsForSkuInput;
  qtyDomesticUnshipped: number;
  networkSales30d: number;
}): { rows: CubeRowForSku[]; domestic: DomesticSkuFact | null } {
  return {
    rows: buildCubeRowsForSku(input.cube),
    domestic: buildDomesticSkuFact({
      skuId: input.cube.skuId,
      skuCode: input.cube.skuCode,
      productScope: input.cube.productScope,
      lifecycle: input.cube.lifecycle ?? null,
      salesCountry: input.cube.salesCountry ?? null,
      qtyDomesticUnshipped: input.qtyDomesticUnshipped,
      networkSales30d: input.networkSales30d,
    }),
  };
}
```

在 `rebuildInventorySalesCube` 里，`const allRows = []` 旁边增加 `const domesticFacts: DomesticSkuFact[] = []`。把当前这段：

```ts
const rows = buildCubeRowsForSku({ ... });
for (const row of rows) {
  allRows.push({ skuId: sku.id, skuCode: sku.code, qtyDomesticUnshipped, row });
}
```

换成：

```ts
const assembled = assembleCubeSkuOutputs({
  cube: {
    skuId: sku.id,
    skuCode: sku.code,
    productScope,
    category: sku.category,
    lifecycle: sku.lifecycle,
    salesCountry: sku.salesCountry,
    share,
    overseasAvailable,
    overseasInTransit,
    nativeByWarehouse,
    sales7d: sales.sales7d,
    sales14d: sales.sales14d,
    sales30d: sales.sales30d,
    salesByRegion: sales.byRegion,
    totalLeadDaysByWarehouse,
    defaultTotalLeadDays: DEFAULT_TOTAL_LEAD_DAYS,
    riskThresholdsForWarehouse: (warehouseCode) => {
      const values = ruleResolvers.replenishment({
        projectGroup: sku.projectGroup,
        warehouse: warehouseCode,
      }).values;
      return {
        overstockThresholdDays: values.overstockThresholdDays,
        slowMovingDailyMax: values.slowMovingDailyMax,
        slowMovingMinCoverageDays: values.slowMovingMinCoverageDays,
      };
    },
  },
  qtyDomesticUnshipped,
  networkSales30d: sales.sales30d,
});
for (const row of assembled.rows) {
  allRows.push({
    skuId: sku.id,
    skuCode: sku.code,
    qtyDomesticUnshipped,
    row,
  });
}
if (assembled.domestic) domesticFacts.push(assembled.domestic);
```

仓区行批量插入之后、更新 run 为 ready 之前，按同样的 `ROW_INSERT_CHUNK` 插入国内事实：

```ts
for (let i = 0; i < domesticFacts.length; i += ROW_INSERT_CHUNK) {
  const chunk = domesticFacts.slice(i, i + ROW_INSERT_CHUNK);
  await db.insert(inventorySalesDomesticSkus).values(
    chunk.map((fact) => ({
      runId: run.id,
      skuId: fact.skuId,
      skuCode: fact.skuCode,
      productScope: fact.productScope,
      lifecycle: fact.lifecycle,
      salesCountry: fact.salesCountry,
      qtyDomesticUnshipped: fact.qtyDomesticUnshipped,
      networkSales30d: fact.networkSales30d,
    })),
  );
}
```

不要改 `inventory_sales_cube_rows` 的列和插入字段。不要给旧 run 补写。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-cube.test.ts server/lib/inventory-sales-domestic.test.ts`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/inventory-sales-cube.ts apps/web/server/lib/inventory-sales-cube.test.ts
git commit -m "feat: snapshot domestic factory qty during cube rebuild"
```

---

### Task 4: 概览接口返回 domestic

**Files:**
- Modify: `apps/web/server/lib/inventory-sales-domestic.ts`
- Modify: `apps/web/server/lib/inventory-sales-cube.ts` 的 `InventorySalesAnalyticsOverview` 与 `getInventorySalesAnalyticsOverview`

**Interfaces:**
- Consumes: `DomesticSkuFilter`、`isDomesticOverviewApplicable`、`summarizeDomesticSkuFacts`、`inactiveDomesticOverview`、`inventorySalesDomesticSkus`
- Produces: `queryDomesticOverview(runId, filters) => Promise<DomesticOverviewNumbers>`；`InventorySalesAnalyticsOverview.domestic`

- [ ] **Step 1: Add the query**

在 `inventory-sales-domestic.ts` 增加数据库查询。筛选只实现 Global Constraints 里列出的缩小项。不要读取 `primaryRisk`、`coverBand`、`includeIdle`、仓区、履约区域；后两者由 `isDomesticOverviewApplicable` 提前返回。

```ts
import { and, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { db, inventorySalesDomesticSkus, skus } from '@scm/db';
import { parseForecastSkuQuery } from './forecast-sku-query.js';
import { parseProductScope } from './planning-accessory-filter.js';

const DOMESTIC_FILTER_LIMIT = 50;
const DOMESTIC_NONE = '__none__';

function normalizeDomesticMulti(values: string[] | undefined, label: string): string[] | undefined {
  if (!values?.length) return undefined;
  const next = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (next.length > DOMESTIC_FILTER_LIMIT) throw new Error(`${label}最多选择 ${DOMESTIC_FILTER_LIMIT} 个`);
  return next.length ? next : undefined;
}

function domesticLifecycleSql(values: string[]): SQL | undefined {
  const hasNone = values.includes(DOMESTIC_NONE);
  const concretes = values.filter((value) => value !== DOMESTIC_NONE);
  const parts: SQL[] = [];
  if (hasNone) {
    parts.push(
      sql`(${inventorySalesDomesticSkus.lifecycle} IS NULL OR TRIM(${inventorySalesDomesticSkus.lifecycle}) = '')`,
    );
  }
  if (concretes.length) parts.push(inArray(inventorySalesDomesticSkus.lifecycle, concretes));
  if (!parts.length) return undefined;
  return parts.length === 1 ? parts[0]! : or(...parts);
}

export async function queryDomesticOverview(
  runId: string | null,
  filters: DomesticSkuFilter,
): Promise<DomesticOverviewNumbers> {
  if (!isDomesticOverviewApplicable(filters)) return inactiveDomesticOverview();
  if (!runId) return summarizeDomesticSkuFacts([]);

  const conditions: SQL[] = [eq(inventorySalesDomesticSkus.runId, runId)];
  const skuQuery = parseForecastSkuQuery(filters.q);
  if (skuQuery.kind === 'fuzzy') {
    conditions.push(ilike(inventorySalesDomesticSkus.skuCode, `%${skuQuery.token}%`));
  } else if (skuQuery.kind === 'exact') {
    if (skuQuery.codes.length > DOMESTIC_FILTER_LIMIT) {
      throw new Error(`SKU 最多填写 ${DOMESTIC_FILTER_LIMIT} 个`);
    }
    conditions.push(inArray(sql`upper(${inventorySalesDomesticSkus.skuCode})`, skuQuery.codes));
  }
  const projectGroups = normalizeDomesticMulti(filters.projectGroups, '项目组');
  if (projectGroups?.length) {
    conditions.push(
      inArray(
        inventorySalesDomesticSkus.skuId,
        db.select({ id: skus.id }).from(skus).where(inArray(skus.projectGroup, projectGroups)),
      ),
    );
  }
  const lifecycles = normalizeDomesticMulti(filters.lifecycles, '生命周期');
  if (lifecycles?.length) {
    const lifeCond = domesticLifecycleSql(lifecycles);
    if (lifeCond) conditions.push(lifeCond);
  }
  conditions.push(
    eq(inventorySalesDomesticSkus.productScope, parseProductScope(filters.productScope)),
  );
  if (filters.salesCountry) {
    conditions.push(eq(inventorySalesDomesticSkus.salesCountry, filters.salesCountry));
  }
  const scope = filters.projectGroupScope;
  if (scope && scope.mode === 'restricted') {
    if (scope.categoryKeys.length === 0) {
      conditions.push(sql`false`);
    } else {
      conditions.push(
        inArray(
          inventorySalesDomesticSkus.skuId,
          db
            .select({ id: skus.id })
            .from(skus)
            .where(
              sql`replace(trim(coalesce(${skus.category}, '')), '\\', '/') IN (${sql.join(
                scope.categoryKeys.map((key) => sql`${key}`),
                sql`, `,
              )})`,
            ),
        ),
      );
    }
  }

  const rows = await db
    .select({
      qtyDomesticUnshipped: inventorySalesDomesticSkus.qtyDomesticUnshipped,
      networkSales30d: inventorySalesDomesticSkus.networkSales30d,
    })
    .from(inventorySalesDomesticSkus)
    .where(and(...conditions));
  return summarizeDomesticSkuFacts(rows);
}
```

- [ ] **Step 2: Attach domestic on the overview response**

把 Task 3 加在 `inventory-sales-cube.ts` 的 import 扩成：

```ts
import {
  buildDomesticSkuFact,
  inactiveDomesticOverview,
  isDomesticOverviewApplicable,
  queryDomesticOverview,
  summarizeDomesticSkuFacts,
  type DomesticOverviewNumbers,
  type DomesticSkuFact,
} from './inventory-sales-domestic.js';
```

`InventorySalesAnalyticsOverview` 增加并列字段：

```ts
domestic: DomesticOverviewNumbers;
```

`getInventorySalesAnalyticsOverview` 的 `empty` 增加：

```ts
domestic: {
  applicable: true,
  qtySum: 0,
  skuCount: 0,
  avgCoverDays: null,
  withVelocitySkuCount: 0,
},
```

`if (!runId) return empty` 改为：

```ts
if (!runId) {
  return {
    ...empty,
    domestic: isDomesticOverviewApplicable(filters)
      ? summarizeDomesticSkuFacts([])
      : inactiveDomesticOverview(),
  };
}
```

现有 `Promise.all` 增加一项 `queryDomesticOverview(runId, filters)`，成功返回的对象加上 `domestic`，值为该项结果。不要改 `totals` 各字段的 SQL。

- [ ] **Step 3: Run tests**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts server/lib/inventory-sales-cube.test.ts`

Expected: PASS。本任务没有新的数据库集成测试；筛选是否漏掉仓区，由 `isDomesticOverviewApplicable` 和查询函数里不引用仓区列来保证。

- [ ] **Step 4: Commit**

```bash
git add apps/web/server/lib/inventory-sales-domestic.ts apps/web/server/lib/inventory-sales-cube.ts
git commit -m "feat: return domestic factory totals on sales overview"
```

---

### Task 5: 上方两张卡

**Files:**
- Modify: `apps/web/src/lib/api.ts` 的 `InventorySalesAnalyticsOverview`
- Modify: `apps/web/src/pages/InventorySalesAnalyticsPage.tsx`
- Modify: `docs/superpowers/specs/2026-12-01-inventory-sales-domestic-factory-kpi-design.md` 状态行

**Interfaces:**
- Consumes: `InventorySalesAnalyticsOverview.domestic`
- Produces: 页面上四张仓区卡下面的两张国内卡

- [ ] **Step 1: Extend the client type**

在 `apps/web/src/lib/api.ts` 的 `InventorySalesAnalyticsOverview` 上，与 `totals` 并列增加：

```ts
domestic: {
  applicable: boolean;
  qtySum: number | null;
  skuCount: number | null;
  avgCoverDays: number | null;
  withVelocitySkuCount: number | null;
};
```

- [ ] **Step 2: Render the cards**

在 `InventorySalesAnalyticsPage` 里，`<CommandTotals ... />` 正下方插入：

```tsx
<DomesticFactoryCards overview={overview} loading={overviewQuery.isLoading} />
```

在 `CommandTotals` 函数之后追加。不改 `CommandTotals` 的四张卡，不改 `TABLE_COLUMNS`。

```tsx
const DOMESTIC_INACTIVE_SUB = '已选仓区或履约区域，国内工厂不按仓统计，本次不显示';

function DomesticFactoryCards({
  overview,
  loading,
}: {
  overview?: InventorySalesAnalyticsOverview;
  loading: boolean;
}) {
  const domestic = overview?.domestic;
  const inactive = !loading && domestic?.applicable === false;
  const cards = [
    {
      key: 'domestic-qty',
      label: '国内未发',
      tip: '采购跟单国内未发（待入库 / 部分入库 / 生产中），按 SKU 计一次。不按仓区拆。选了仓区或履约区域时本卡不显示数字。',
      value: loading ? '…' : inactive ? '—' : fmtInt(domestic?.qtySum ?? 0),
      sub: loading ? '' : inactive ? DOMESTIC_INACTIVE_SUB : `${fmtInt(domestic?.skuCount ?? 0)} 个 SKU`,
    },
    {
      key: 'domestic-cover',
      label: '国内可售天数',
      tip: '有国内未发且近 30 日全网有销量的 SKU，各自用国内未发 ÷（近 30 日总销量 ÷ 30），再取算术平均。全网销量含英国、加拿大。选了仓区或履约区域时本卡不显示数字。',
      value: loading ? '…' : inactive ? '—' : fmtNum(domestic?.avgCoverDays ?? null, ' 天'),
      sub: loading
        ? ''
        : inactive
          ? DOMESTIC_INACTIVE_SUB
          : `有动销 ${fmtInt(domestic?.withVelocitySkuCount ?? 0)}/${fmtInt(domestic?.skuCount ?? 0)} 个 SKU`,
    },
  ];
  return (
    <div className="grid items-stretch gap-4 sm:grid-cols-2">
      {cards.map((kpi) => (
        <Card key={kpi.key} title={kpi.tip} className="cursor-help">
          <CardContent className="flex min-h-[8rem] flex-col px-6 pb-5 pt-6">
            <p className={inventoryKpiLabelClass}>{kpi.label}</p>
            <p className={cn(inventoryKpiValueClass, 'mt-2')}>{kpi.value}</p>
            {kpi.sub ? (
              <p className="mt-auto pt-2 text-sm leading-snug text-text-hint line-clamp-2">{kpi.sub}</p>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
```

把规格文件状态从「待实现」改为「已实现」。

- [ ] **Step 3: Run tests and rebuild the local web container**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts server/lib/inventory-sales-cube.test.ts`

Expected: PASS。

然后在仓库根目录执行 `pnpm docker:up`。确认 `web` 为 Up。刷新存销分析：未选仓区时能看到两张新卡；选一个仓区后两张卡主数字为「—」，副文案为「已选仓区或履约区域，国内工厂不按仓统计，本次不显示」。未重建立方前，未选仓区的件数是 0、天数是「—」。明细列不新增、不删除。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/lib/api.ts apps/web/src/pages/InventorySalesAnalyticsPage.tsx docs/superpowers/specs/2026-12-01-inventory-sales-domestic-factory-kpi-design.md
git commit -m "feat: show domestic factory qty and cover days on sales analytics"
```
