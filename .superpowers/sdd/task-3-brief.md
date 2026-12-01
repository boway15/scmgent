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

