import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  enrichSupplyLotSummary,
  mergeWarehouseSummariesToSku,
} from './inventory-supply-lot-summary.js';

describe('enrichSupplyLotSummary', () => {
  const base = {
    skuId: 'sku-1',
    skuCode: 'SKU-1',
    skuName: 'Test',
    warehouseCode: 'US-WEST',
    overseasQty: 100,
    inTransitQty: 80,
    localQty: 50,
    updatedAt: '2026-09-22T00:00:00.000Z',
  };

  it('picks earliest dated in-transit arrival and sums qty on that date', () => {
    const summary = enrichSupplyLotSummary(base, [
      {
        skuId: 'sku-1',
        warehouseCode: 'US-WEST',
        pool: 'in_transit',
        qty: 30,
        availableAt: '2026-10-05',
        dateUnknown: false,
        etaEstimated: false,
      },
      {
        skuId: 'sku-1',
        warehouseCode: 'US-WEST',
        pool: 'in_transit',
        qty: 20,
        availableAt: '2026-10-05',
        dateUnknown: false,
        etaEstimated: true,
      },
      {
        skuId: 'sku-1',
        warehouseCode: 'US-WEST',
        pool: 'in_transit',
        qty: 30,
        availableAt: '2026-10-20',
        dateUnknown: false,
        etaEstimated: false,
      },
    ]);

    assert.equal(summary.nextTransitAt, '2026-10-05');
    assert.equal(summary.nextTransitQty, 50);
    assert.equal(summary.nextTransitEstimated, true);
    assert.equal(summary.inTransitBatchCount, 3);
  });

  it('tracks undated transit separately from next arrival', () => {
    const summary = enrichSupplyLotSummary(base, [
      {
        skuId: 'sku-1',
        warehouseCode: 'US-WEST',
        pool: 'in_transit',
        qty: 40,
        availableAt: null,
        dateUnknown: true,
        etaEstimated: true,
      },
      {
        skuId: 'sku-1',
        warehouseCode: 'US-WEST',
        pool: 'in_transit',
        qty: 10,
        availableAt: '2026-11-01',
        dateUnknown: false,
        etaEstimated: false,
      },
    ]);

    assert.equal(summary.undatedTransitQty, 40);
    assert.equal(summary.nextTransitAt, '2026-11-01');
    assert.equal(summary.nextTransitQty, 10);
  });

  it('computes next local available date from local lots', () => {
    const summary = enrichSupplyLotSummary(base, [
      {
        skuId: 'sku-1',
        warehouseCode: 'US-WEST',
        pool: 'local',
        qty: 20,
        availableAt: '2026-12-01',
        dateUnknown: false,
        etaEstimated: false,
      },
      {
        skuId: 'sku-1',
        warehouseCode: 'US-WEST',
        pool: 'local',
        qty: 30,
        availableAt: '2026-11-15',
        dateUnknown: false,
        etaEstimated: false,
      },
    ]);

    assert.equal(summary.nextLocalAt, '2026-11-15');
    assert.equal(summary.nextLocalQty, 30);
    assert.equal(summary.localBatchCount, 2);
  });
});

describe('groupBy=sku with filters.warehouse', () => {
  it('enrich batch counts use warehouse-scoped lots only (matches SQL qty scope)', () => {
    const base = {
      skuId: 's1',
      skuCode: 'A',
      skuName: 'n',
      warehouseCode: 'ALL',
      overseasQty: 0,
      inTransitQty: 15,
      localQty: 0,
      updatedAt: '2026-11-25T00:00:00.000Z',
    };
    const warehouseALots = [
      {
        skuId: 's1',
        warehouseCode: 'WH-A',
        pool: 'in_transit' as const,
        qty: 10,
        availableAt: '2026-12-01',
        dateUnknown: false,
        etaEstimated: false,
      },
      {
        skuId: 's1',
        warehouseCode: 'WH-A',
        pool: 'in_transit' as const,
        qty: 5,
        availableAt: '2026-12-15',
        dateUnknown: false,
        etaEstimated: false,
      },
    ];
    const scoped = enrichSupplyLotSummary(base, warehouseALots);
    assert.equal(scoped.inTransitBatchCount, 2);
    assert.equal(scoped.batchCount, 2);
    assert.equal(scoped.nextTransitAt, '2026-12-01');

    const otherWarehouseLot = {
      skuId: 's1',
      warehouseCode: 'WH-B',
      pool: 'in_transit' as const,
      qty: 100,
      availableAt: '2026-11-01',
      dateUnknown: false,
      etaEstimated: false,
    };
    const misaligned = enrichSupplyLotSummary(base, [...warehouseALots, otherWarehouseLot]);
    assert.equal(misaligned.inTransitBatchCount, 3);
    assert.equal(misaligned.nextTransitAt, '2026-11-01');
  });
});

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
