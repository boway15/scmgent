import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SAFETY_STOCK_UPSERT_CHUNK,
  dedupeSafetyStockUpserts,
} from './replenishmentForecast.js';

describe('dedupeSafetyStockUpserts', () => {
  it('keeps the last row for the same sku×warehouse', () => {
    const rows = dedupeSafetyStockUpserts([
      {
        skuId: 'a',
        warehouseCode: 'US-EAST',
        safetyStockQty: 1,
        reorderPoint: 2,
        reorderQty: 3,
      },
      {
        skuId: 'a',
        warehouseCode: 'US-EAST',
        safetyStockQty: 10,
        reorderPoint: 20,
        reorderQty: 30,
      },
      {
        skuId: 'b',
        warehouseCode: 'DE',
        safetyStockQty: 4,
        reorderPoint: 5,
        reorderQty: 6,
      },
    ]);
    assert.equal(rows.length, 2);
    assert.equal(rows.find((r) => r.skuId === 'a')?.safetyStockQty, 10);
    assert.equal(rows.find((r) => r.skuId === 'b')?.reorderQty, 6);
  });

  it('keeps upsert chunks small enough for postgres parameter limits', () => {
    assert.ok(SAFETY_STOCK_UPSERT_CHUNK <= 1000);
    assert.equal(SAFETY_STOCK_UPSERT_CHUNK, 500);
  });
});
