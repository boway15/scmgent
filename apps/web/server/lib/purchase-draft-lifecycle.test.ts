import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPurchaseDraftTransition,
  deriveReceiptStatus,
  normalizePurchaseDraftStatus,
} from './purchase-draft-lifecycle.js';

describe('purchase-draft-lifecycle', () => {
  it('migrates legacy submitted to confirmed', () => {
    assert.equal(normalizePurchaseDraftStatus('submitted'), 'confirmed');
  });

  it('allows draft to confirmed', () => {
    assert.doesNotThrow(() => assertPurchaseDraftTransition('draft', 'confirmed'));
  });

  it('blocks received to draft', () => {
    assert.throws(() => assertPurchaseDraftTransition('received', 'draft'));
  });

  it('derives partial vs full receipt', () => {
    assert.equal(deriveReceiptStatus(5, 10), 'partial_received');
    assert.equal(deriveReceiptStatus(10, 10), 'received');
  });
});
