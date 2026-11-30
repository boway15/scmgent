import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planStaleZeroRows, type LatestStockRow } from './inventory-stale-rows.js';

function latest(partial: Partial<LatestStockRow> & Pick<LatestStockRow, 'warehouse'>): LatestStockRow {
  return {
    skuId: 'sku-1',
    recordedDate: '2026-11-23',
    qtyAvailable: 0,
    qtyInTransit: 0,
    qtyInProduction: 0,
    qtyReserved: 0,
    ...partial,
  };
}

describe('planStaleZeroRows', () => {
  const written = new Map([
    ['sku-1', { recordedDate: '2026-11-24', warehouses: new Set(['US-WEST']) }],
  ]);

  it('zeroes warehouses that had stock before but are missing from this batch', () => {
    const zeros = planStaleZeroRows({
      written,
      latest: [
        latest({ warehouse: 'US-WEST', recordedDate: '2026-11-24', qtyAvailable: 5 }),
        latest({ warehouse: 'US-EAST', qtyAvailable: 10 }),
        latest({ warehouse: 'IN-PRODUCTION', qtyInProduction: 40 }),
        latest({ warehouse: 'OVERSEAS', qtyInTransit: 3 }),
      ],
    });
    assert.deepEqual(
      zeros.map((row) => row.warehouse),
      ['US-EAST', 'IN-PRODUCTION', 'OVERSEAS'],
    );
    assert.ok(zeros.every((row) => row.recordedDate === '2026-11-24'));
  });

  it('skips rows already zero, newer than the batch, or for SKUs outside the batch', () => {
    const zeros = planStaleZeroRows({
      written,
      latest: [
        latest({ warehouse: 'US-EAST' }),
        latest({ warehouse: 'DE', recordedDate: '2026-11-25', qtyAvailable: 2 }),
        latest({ skuId: 'sku-2', warehouse: 'US-EAST', qtyAvailable: 9 }),
      ],
    });
    assert.deepEqual(zeros, []);
  });
});
