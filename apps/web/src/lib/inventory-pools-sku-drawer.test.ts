import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SupplyLotRow } from './api.js';
import { groupLotsByPool } from './inventory-pools-sku-drawer.js';

function baseLot(overrides: Partial<SupplyLotRow> & Pick<SupplyLotRow, 'pool'>): SupplyLotRow {
  return {
    id: 'lot-1',
    skuId: 'sku-1',
    skuCode: 'SKU001',
    skuName: '测试 SKU',
    warehouseCode: 'WH01',
    pool: overrides.pool,
    qty: 10,
    factoryCode: null,
    productionStatus: null,
    shipReadyAt: null,
    latestShipDate: null,
    availableAt: null,
    source: 'test',
    sourceId: null,
    status: 'open',
    etaEstimated: false,
    dateUnknown: false,
    zoneCode: null,
    sourceDocNo: null,
    updatedAt: '2026-01-01',
    ...overrides,
  };
}

describe('groupLotsByPool', () => {
  it('returns fixed order local → in_transit → overseas', () => {
    const items = [
      baseLot({ id: 'o1', pool: 'overseas', availableAt: '2026-03-01' }),
      baseLot({ id: 'l1', pool: 'local', availableAt: '2026-01-01' }),
      baseLot({ id: 't1', pool: 'in_transit', availableAt: '2026-02-01' }),
    ];
    const groups = groupLotsByPool(items);
    assert.deepEqual(
      groups.map((g) => g.id),
      ['local', 'in_transit', 'overseas'],
    );
    assert.deepEqual(
      groups.map((g) => g.label),
      ['国内未发', '在途', '海外库存'],
    );
  });

  it('keeps empty pools with lots=[]', () => {
    const groups = groupLotsByPool([
      baseLot({ id: 'l1', pool: 'local', availableAt: '2026-01-01' }),
    ]);
    assert.equal(groups.length, 3);
    assert.equal(groups[0]!.lots.length, 1);
    assert.equal(groups[1]!.lots.length, 0);
    assert.equal(groups[2]!.lots.length, 0);
  });

  it('sorts lots by availableAt with null last', () => {
    const items = [
      baseLot({ id: 'a', pool: 'local', availableAt: null }),
      baseLot({ id: 'b', pool: 'local', availableAt: '2026-03-01' }),
      baseLot({ id: 'c', pool: 'local', availableAt: '2026-01-15' }),
    ];
    const lots = groupLotsByPool(items)[0]!.lots;
    assert.deepEqual(
      lots.map((l) => l.id),
      ['c', 'b', 'a'],
    );
  });
});