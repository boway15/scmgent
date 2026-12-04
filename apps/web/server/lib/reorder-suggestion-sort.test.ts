import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareSuggestionsByAddedDateDesc } from './reorder-suggestion-sort.js';

describe('compareSuggestionsByAddedDateDesc', () => {
  it('orders by add time descending even within the same day', () => {
    const older = {
      status: 'pending',
      suggestedDate: '2026-01-01',
      generatedAt: '2026-12-03T01:00:00.000Z',
      healthStatus: 'red',
    };
    const newer = {
      status: 'pending',
      suggestedDate: '2026-12-31',
      generatedAt: '2026-12-03T09:00:00.000Z',
      healthStatus: 'green',
    };
    const rows = [older, newer].sort(compareSuggestionsByAddedDateDesc);
    assert.equal(rows[0], newer);
    assert.equal(rows[1], older);
  });
});
