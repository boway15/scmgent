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

