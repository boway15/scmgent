import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertRowCount, getMaxRows } from './upload-guard.js';

describe('upload-guard sales row cap', () => {
  it('accepts daily sales wide tables above the old 35000 SKU-row cap', () => {
    assert.equal(getMaxRows('sales'), 200_000);
    assert.doesNotThrow(() => assertRowCount(35_001, 'sales'));
    assert.throws(() => assertRowCount(200_001, 'sales'), /Maximum is 200000/);
  });
});
