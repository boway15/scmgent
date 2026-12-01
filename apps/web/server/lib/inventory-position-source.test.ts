import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  loadStockPositionSnapshotMap,
  mergeLegacyPositionSnapshots,
  shareSnapshotLoad,
  shouldMergeLegacyPositionKey,
} from './inventory-position-source.js';
import type { InventorySnapshot } from './inventory-snapshot.js';

function snap(
  warehouseCode: string,
  qty: Partial<Pick<InventorySnapshot, 'qtyAvailable' | 'qtyInTransit' | 'qtyInProduction'>>,
): InventorySnapshot {
  return {
    warehouseCode,
    qtyAvailable: qty.qtyAvailable ?? 0,
    qtyInTransit: qty.qtyInTransit ?? 0,
    qtyInProduction: qty.qtyInProduction ?? 0,
    qtyReserved: 0,
  };
}

describe('shouldMergeLegacyPositionKey', () => {
  it('allows all legacy keys when SKU has no stock_position rows', () => {
    assert.equal(
      shouldMergeLegacyPositionKey({
        key: 'sku::OVERSEAS',
        stockPositionWarehouseCodes: new Set(),
      }),
      true,
    );
  });

  it('blocks OVERSEAS and IN-PRODUCTION when SKU already has stock_position keys', () => {
    const codes = new Set(['US-EAST']);
    assert.equal(
      shouldMergeLegacyPositionKey({
        key: 'sku::OVERSEAS',
        stockPositionWarehouseCodes: codes,
      }),
      false,
    );
    assert.equal(
      shouldMergeLegacyPositionKey({
        key: 'sku::IN-PRODUCTION',
        stockPositionWarehouseCodes: codes,
      }),
      false,
    );
  });
});

describe('loadStockPositionSnapshotMap', () => {
  it('asks the authority loader only for the requested sku ids', async () => {
    const seen: Array<readonly string[] | undefined> = [];
    const { map } = await loadStockPositionSnapshotMap(['sku-1'], '2026-12-01', async (_date, skuIds) => {
      seen.push(skuIds);
      return {
        snapshotDate: '2026-12-01',
        status: 'published',
        rows: [
          {
            skuId: 'sku-1',
            skuCode: 'A',
            stage: 'factory_ready',
            locationCode: 'US-EAST',
            locationBasis: 'actual',
            qty: 4,
            availableAt: null,
            dateBasis: 'unknown',
            source: 'test',
            sourceRef: '',
          },
          {
            skuId: 'sku-2',
            skuCode: 'B',
            stage: 'factory_ready',
            locationCode: 'US-EAST',
            locationBasis: 'actual',
            qty: 9,
            availableAt: null,
            dateBasis: 'unknown',
            source: 'test',
            sourceRef: '',
          },
        ],
      };
    });
    assert.deepEqual(seen, [['sku-1']]);
    assert.equal(map.get('sku-1::IN-PRODUCTION')?.qtyInProduction, 4);
    assert.equal(map.has('sku-2::IN-PRODUCTION'), false);
  });

  it('does not load authority rows when no sku is requested', async () => {
    let calls = 0;
    const { map } = await loadStockPositionSnapshotMap([], '2026-12-01', async () => {
      calls += 1;
      return { snapshotDate: '2026-12-01', status: 'published', rows: [] };
    });
    assert.equal(calls, 0);
    assert.equal(map.size, 0);
  });
});

describe('shareSnapshotLoad', () => {
  it('runs the loader once for the same key inside the ttl', async () => {
    let calls = 0;
    const cache = new Map();
    const load = () => {
      calls += 1;
      return Promise.resolve(calls);
    };
    const first = await shareSnapshotLoad(cache, 'sku-1|2026-12-01', 15_000, load, 1_000);
    const second = await shareSnapshotLoad(cache, 'sku-1|2026-12-01', 15_000, load, 1_100);
    assert.equal(first, 1);
    assert.equal(second, 1);
    assert.equal(calls, 1);
  });
});

describe('mergeLegacyPositionSnapshots', () => {
  it('does not resurrect OVERSEAS/IN-PRODUCTION when physical transit already exists', () => {
    const sp = new Map<string, InventorySnapshot>([
      ['sku-a::US-WEST', snap('US-WEST', { qtyInTransit: 75 })],
      ['sku-a::US-EAST', snap('US-EAST', { qtyInTransit: 60 })],
    ]);
    const legacy = new Map<string, InventorySnapshot>([
      ['sku-a::OVERSEAS', snap('OVERSEAS', { qtyInTransit: 135 })],
      ['sku-a::IN-PRODUCTION', snap('IN-PRODUCTION', { qtyInProduction: 65 })],
      ['sku-a::DE', snap('DE', { qtyAvailable: 3 })],
    ]);
    const merged = mergeLegacyPositionSnapshots(sp, legacy);
    assert.equal(merged.has('sku-a::OVERSEAS'), false);
    assert.equal(merged.has('sku-a::IN-PRODUCTION'), false);
    assert.equal(merged.get('sku-a::DE')?.qtyAvailable, 3);
    assert.equal(merged.get('sku-a::US-WEST')?.qtyInTransit, 75);
  });

  it('keeps full legacy when SKU absent from stock_position map', () => {
    const sp = new Map<string, InventorySnapshot>();
    const legacy = new Map<string, InventorySnapshot>([
      ['sku-b::OVERSEAS', snap('OVERSEAS', { qtyInTransit: 10 })],
    ]);
    const merged = mergeLegacyPositionSnapshots(sp, legacy);
    assert.equal(merged.get('sku-b::OVERSEAS')?.qtyInTransit, 10);
  });
});
