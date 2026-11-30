import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  mergeLegacyPositionSnapshots,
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
