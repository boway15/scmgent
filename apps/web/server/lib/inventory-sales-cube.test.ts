import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assembleCubeSkuOutputs,
  buildCubeRowsForSku,
  assertNoRunningCube,
  resolveSalesWindowAsOf,
  type BuildCubeRowsForSkuInput,
} from './inventory-sales-cube.js';
import type { ShareParseResult } from './inventory-share-allocation.js';

function makeShare(weights: Array<{ warehouse: string; weight: number }>): ShareParseResult {
  const sum = weights.reduce((s, w) => s + w.weight, 0);
  return {
    method: 'sales_share',
    shareSum: sum,
    shareSumWarning: Math.abs(sum - 1) > 0.05,
    weights: weights.map((w) => ({ warehouse: w.warehouse, weight: w.weight / sum })),
  };
}

const baseInput = (over: Partial<BuildCubeRowsForSkuInput>): BuildCubeRowsForSkuInput => ({
  skuId: 'sku-1',
  skuCode: 'SKU-001',
  productScope: 'goods',
  category: 'Home',
  lifecycle: null,
  salesCountry: 'US',
  share: makeShare([
    { warehouse: 'US-EAST', weight: 0.6 },
    { warehouse: 'US-WEST', weight: 0.4 },
  ]),
  overseasAvailable: 100,
  overseasInTransit: 20,
  nativeByWarehouse: new Map(),
  sales7d: 10,
  sales14d: 20,
  sales30d: 100,
  totalLeadDaysByWarehouse: new Map([
    ['US-EAST', 30],
    ['US-WEST', 30],
  ]),
  defaultTotalLeadDays: 30,
  ...over,
});

describe('buildCubeRowsForSku', () => {
  it('with share: splits rows and sales30d sums to SKU total', () => {
    const rows = buildCubeRowsForSku(baseInput({}));
    assert.equal(rows.length, 2);
    const sum30 = rows.reduce((s, r) => s + (r.sales30d ?? 0), 0);
    assert.equal(sum30, 100);
    const east = rows.find((r) => r.warehouseCode === 'US-EAST')!;
    const west = rows.find((r) => r.warehouseCode === 'US-WEST')!;
    assert.equal(east.shareMethod, 'sales_share');
    assert.equal(west.shareMethod, 'sales_share');
    // effective = (overseas_available * weight) + (overseas_in_transit * weight)
    // EAST: 100*0.6 + 20*0.6 = 60 + 12 = 72
    assert.equal(east.effectiveQty, 72);
    assert.equal(west.effectiveQty, 48);
    // avg_daily_30d = sales30d / 30
    // EAST sales30d ~ 60 -> avg 2; cover = 72/2 = 36 (no stockout risk, lead 30)
    assert.ok(Math.abs((east.sales30d ?? 0) - 60) <= 1);
    assert.ok(Math.abs((west.sales30d ?? 0) - 40) <= 1);
  });

  it('native warehouse takes priority over share allocation', () => {
    const native = new Map([
      ['US-EAST', { qtyAvailable: 50, qtyInTransit: 5, qtyInProduction: 0 }],
    ]);
    const rows = buildCubeRowsForSku(
      baseInput({ nativeByWarehouse: native }),
    );
    const east = rows.find((r) => r.warehouseCode === 'US-EAST')!;
    assert.equal(east.shareMethod, 'native_warehouse');
    assert.equal(east.effectiveQty, 55); // 50 + 5 + 0
    // WEST still allocated from OVERSEAS by share
    const west = rows.find((r) => r.warehouseCode === 'US-WEST')!;
    assert.equal(west.shareMethod, 'sales_share');
  });

  it('no share + overseas>0: single OVERSEAS row with unallocated risk', () => {
    const rows = buildCubeRowsForSku(
      baseInput({
        share: {
          method: 'unallocated',
          shareSum: 0,
          shareSumWarning: false,
          weights: [],
        },
        overseasAvailable: 80,
        overseasInTransit: 0,
      }),
    );
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.warehouseCode, 'OVERSEAS');
    assert.equal(row.shareMethod, 'unallocated');
    assert.equal(row.effectiveQty, 80);
    assert.equal(row.primaryRisk, 'unallocated');
  });

  it('no share + native physical warehouses: emit warehouse rows instead of only OVERSEAS', () => {
    const native = new Map([
      ['US-WEST', { qtyAvailable: 0, qtyInTransit: 75, qtyInProduction: 0 }],
      ['US-SOUTHEAST', { qtyAvailable: 0, qtyInTransit: 65, qtyInProduction: 0 }],
      ['US-EAST', { qtyAvailable: 0, qtyInTransit: 60, qtyInProduction: 0 }],
      ['OVERSEAS', { qtyAvailable: 0, qtyInTransit: 135, qtyInProduction: 0 }],
    ]);
    const rows = buildCubeRowsForSku(
      baseInput({
        share: {
          method: 'unallocated',
          shareSum: 0,
          shareSumWarning: false,
          weights: [],
        },
        overseasAvailable: 0,
        overseasInTransit: 135,
        nativeByWarehouse: native,
        sales7d: 0,
        sales14d: 0,
        sales30d: 0,
        totalLeadDaysByWarehouse: new Map([
          ['US-WEST', 30],
          ['US-SOUTHEAST', 30],
          ['US-EAST', 30],
        ]),
      }),
    );
    const byWh = new Map(rows.map((r) => [r.warehouseCode, r]));
    assert.equal(byWh.get('US-WEST')?.effectiveQty, 75);
    assert.equal(byWh.get('US-WEST')?.shareMethod, 'native_warehouse');
    assert.equal(byWh.get('US-SOUTHEAST')?.effectiveQty, 65);
    assert.equal(byWh.get('US-EAST')?.effectiveQty, 60);
    assert.equal(byWh.get('OVERSEAS')?.effectiveQty, 135);
    assert.equal(byWh.get('OVERSEAS')?.shareMethod, 'unallocated');
  });

  it('no sales: sales30d/coverDays null', () => {
    const rows = buildCubeRowsForSku(
      baseInput({
        sales7d: 0,
        sales14d: 0,
        sales30d: 0,
      }),
    );
    for (const row of rows) {
      assert.equal(row.sales30d, null);
      assert.equal(row.coverDays, null);
      assert.equal(row.avgDaily30d, null);
      assert.equal(row.sellThrough30d, null);
    }
  });

  it('stockout risk when coverDays <= totalLeadDays', () => {
    // EAST: effective 72, sales30d 60 -> avg 2, cover 36 -> not risk (lead 30)
    // Make lead 40 so cover 36 <= 40 -> stockout
    const rows = buildCubeRowsForSku(
      baseInput({
        totalLeadDaysByWarehouse: new Map([
          ['US-EAST', 40],
          ['US-WEST', 40],
        ]),
        defaultTotalLeadDays: 40,
      }),
    );
    const east = rows.find((r) => r.warehouseCode === 'US-EAST')!;
    assert.equal(east.primaryRisk, 'stockout_risk');
  });

  it('imbalance: peer cover low and high within same SKU', () => {
    const rows = buildCubeRowsForSku(
      baseInput({
        overseasAvailable: 10,
        overseasInTransit: 0,
        sales7d: 1,
        sales14d: 2,
        sales30d: 100,
        nativeByWarehouse: new Map([
          ['US-WEST', { qtyAvailable: 10000, qtyInTransit: 0, qtyInProduction: 0 }],
        ]),
      }),
    );
    // EAST: 10*0.6=6 eff, sales30d 60 -> avg 2, cover 3 <= 30 (low)
    // WEST: native 10000, sales30d 40 -> avg 1.33, cover 7500 >= 180 (high)
    const east = rows.find((r) => r.warehouseCode === 'US-EAST')!;
    const west = rows.find((r) => r.warehouseCode === 'US-WEST')!;
    assert.equal(east.primaryRisk, 'stockout_risk');
    assert.ok(west.coverDays! >= 180);
    // imbalance should be in east's tags (peer-based)
    assert.ok(east.riskTags.includes('imbalance'));
  });

  it('allocates Europe sales only onto DE and leaves inventory share unchanged', () => {
    const rows = buildCubeRowsForSku(
      baseInput({
        share: makeShare([
          { warehouse: 'US-EAST', weight: 0.6 },
          { warehouse: 'DE', weight: 0.4 },
        ]),
        sales7d: 14,
        sales14d: 28,
        sales30d: 150,
        salesByRegion: [
          { region: 'US', sales7d: 10, sales14d: 20, sales30d: 100 },
          { region: 'EU', sales7d: 4, sales14d: 8, sales30d: 50 },
        ],
        totalLeadDaysByWarehouse: new Map([
          ['US-EAST', 30],
          ['DE', 30],
        ]),
      }),
    );
    const east = rows.find((row) => row.warehouseCode === 'US-EAST')!;
    const de = rows.find((row) => row.warehouseCode === 'DE')!;
    assert.equal(east.sales30d, 100);
    assert.equal(de.sales30d, 50);
    assert.equal(east.qtyAvailable, 60);
    assert.equal(de.qtyAvailable, 40);
  });
});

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
    assert.equal(assembled.regions.length, 1);
    assert.equal(assembled.regions[0]?.region, 'US');
    assert.equal(assembled.regions[0]?.effectiveQty, 120);
  });

  it('produces regional summary including native UK warehouse not present in turnover share columns', () => {
    const assembled = assembleCubeSkuOutputs({
      cube: baseInput({
        nativeByWarehouse: new Map([
          ['US-EAST', { qtyAvailable: 40, qtyInTransit: 20 }],
          ['UK-OVERSEAS', { qtyAvailable: 15, qtyInTransit: 45 }],
        ]),
        salesByRegion: [
          { region: 'US', sales7d: 7, sales14d: 14, sales30d: 60 },
          { region: 'UK', sales7d: 5, sales14d: 10, sales30d: 30 },
        ],
        totalLeadDaysByWarehouse: new Map([
          ['US-EAST', 60],
          ['US-WEST', 45],
          ['UK-OVERSEAS', 75],
        ]),
      }),
      qtyDomesticUnshipped: 30,
      networkSales30d: 90,
    });
    assert.deepEqual(
      assembled.regions.map((r) => r.region),
      ['US', 'UK'],
    );
    const uk = assembled.regions.find((r) => r.region === 'UK')!;
    assert.equal(uk.qtyAvailable, 15);
    assert.equal(uk.qtyInTransit, 45);
    assert.equal(uk.effectiveQty, 60);
    assert.equal(uk.onHandCoverDays, 15);
    assert.equal(uk.coverDays, 60);
    assert.equal(uk.stockSource, 'native_supplemented');
  });
});

describe('assertNoRunningCube', () => {
  it('throws when a running run exists', () => {
    assert.throws(
      () =>
        assertNoRunningCube({
          running: [{ id: 'r1', startedAt: new Date() }],
          force: false,
        }),
      /running/i,
    );
  });

  it('does not throw when force=true', () => {
    assert.doesNotThrow(() =>
      assertNoRunningCube({
        running: [{ id: 'r1', startedAt: new Date() }],
        force: true,
      }),
    );
  });

  it('does not throw when no running', () => {
    assert.doesNotThrow(() =>
      assertNoRunningCube({ running: [], force: false }),
    );
  });
});

describe('resolveSalesWindowAsOf', () => {
  it('ends sales windows 2 days before business date (sync lag)', () => {
    assert.equal(resolveSalesWindowAsOf('2026-11-11'), '2026-11-09');
    assert.equal(resolveSalesWindowAsOf('2026-03-01'), '2026-02-27');
  });
});
