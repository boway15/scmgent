import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  alertDecisionUnitKey,
  dedupeClassifiedAlertsByDecisionUnit,
  type ClassifiedAlertLike,
} from './alert-decision-unit.js';

function row(partial: Partial<ClassifiedAlertLike> & Pick<ClassifiedAlertLike, 'id' | 'skuId'>): ClassifiedAlertLike {
  return {
    skuCode: 'A',
    skuName: 'n',
    warehouseCode: null,
    fulfillmentRegion: 'US',
    platform: 'AMAZON',
    action: 'price',
    priceReason: 'already_out',
    level: 'l3',
    bandDays: 0,
    ...partial,
  };
}

describe('alertDecisionUnitKey', () => {
  it('keys region×channel units without warehouse', () => {
    assert.equal(
      alertDecisionUnitKey({
        skuId: 's1',
        warehouseCode: null,
        fulfillmentRegion: 'US',
        platform: 'WAYFAIR',
      }),
      's1::::US::WAYFAIR',
    );
  });
});

describe('dedupeClassifiedAlertsByDecisionUnit', () => {
  it('keeps one row per SKU×region×channel and prefers higher urgency', () => {
    const rows = [
      row({ id: 'h7', skuId: 's1', platform: 'WAYFAIR', level: 'l2', bandDays: 7 }),
      row({ id: 'imm', skuId: 's1', platform: 'WAYFAIR', level: 'l3', bandDays: 0 }),
      row({ id: 'h30', skuId: 's1', platform: 'WAYFAIR', level: 'l3', bandDays: 30 }),
      row({ id: 'amz', skuId: 's1', platform: 'AMAZON', level: 'l3', bandDays: 0 }),
    ];
    const deduped = dedupeClassifiedAlertsByDecisionUnit(rows);
    assert.equal(deduped.length, 2);
    assert.equal(deduped.find((r) => r.platform === 'WAYFAIR')?.id, 'imm');
    assert.equal(deduped.find((r) => r.platform === 'AMAZON')?.id, 'amz');
  });

  it('still separates legacy warehouse-scoped rows', () => {
    const rows = [
      row({ id: 'w1', skuId: 's1', warehouseCode: 'US-EAST', platform: null, fulfillmentRegion: null }),
      row({ id: 'w2', skuId: 's1', warehouseCode: 'US-WEST', platform: null, fulfillmentRegion: null }),
    ];
    assert.equal(dedupeClassifiedAlertsByDecisionUnit(rows).length, 2);
  });
});
