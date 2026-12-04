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
    platform: null,
    action: 'price',
    priceReason: 'already_out',
    level: 'l3',
    bandDays: 0,
    ...partial,
  };
}

describe('alertDecisionUnitKey', () => {
  it('keys SKU×region units without warehouse and merges platforms', () => {
    assert.equal(
      alertDecisionUnitKey({
        skuId: 's1',
        warehouseCode: null,
        fulfillmentRegion: 'US',
        platform: 'WAYFAIR',
      }),
      's1::::US',
    );
    assert.equal(
      alertDecisionUnitKey({
        skuId: 's1',
        warehouseCode: null,
        fulfillmentRegion: 'US',
        platform: null,
      }),
      's1::::US',
    );
  });
});

describe('dedupeClassifiedAlertsByDecisionUnit', () => {
  it('keeps one row per SKU×region across platforms and prefers higher urgency', () => {
    const rows = [
      row({ id: 'h7', skuId: 's1', fulfillmentRegion: 'US', platform: 'WAYFAIR', level: 'l2', bandDays: 7 }),
      row({ id: 'imm', skuId: 's1', fulfillmentRegion: 'US', platform: 'WAYFAIR', level: 'l3', bandDays: 0 }),
      row({ id: 'h30', skuId: 's1', fulfillmentRegion: 'US', platform: 'AMAZON', level: 'l3', bandDays: 30 }),
      row({ id: 'eu', skuId: 's1', fulfillmentRegion: 'EU', platform: 'AMAZON', level: 'l3', bandDays: 5 }),
    ];
    const deduped = dedupeClassifiedAlertsByDecisionUnit(rows);
    assert.equal(deduped.length, 2);
    assert.equal(deduped.find((r) => r.fulfillmentRegion === 'US')?.id, 'imm');
    assert.equal(deduped.find((r) => r.fulfillmentRegion === 'EU')?.id, 'eu');
  });

  it('still separates legacy warehouse-scoped rows', () => {
    const rows = [
      row({ id: 'w1', skuId: 's1', warehouseCode: 'US-EAST', platform: null, fulfillmentRegion: null }),
      row({ id: 'w2', skuId: 's1', warehouseCode: 'US-WEST', platform: null, fulfillmentRegion: null }),
    ];
    assert.equal(dedupeClassifiedAlertsByDecisionUnit(rows).length, 2);
  });
});
