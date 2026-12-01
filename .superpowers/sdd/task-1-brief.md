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

