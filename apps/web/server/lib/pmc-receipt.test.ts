import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { receiptInventoryQty } from './pmc-receipt.js';

describe('receiptInventoryQty', () => {
  it('moves received qty from transit into available', () => {
    assert.deepEqual(receiptInventoryQty({ qtyAvailable: 10, qtyInTransit: 30 }, 20), {
      qtyAvailable: 30,
      qtyInTransit: 10,
    });
  });

  it('does not push transit below zero when the snapshot never saw the shipment', () => {
    assert.deepEqual(receiptInventoryQty({ qtyAvailable: 0, qtyInTransit: 5 }, 20), {
      qtyAvailable: 20,
      qtyInTransit: 0,
    });
  });
});
