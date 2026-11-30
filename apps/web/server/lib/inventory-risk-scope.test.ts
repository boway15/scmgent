import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getInventoryRiskCountsForScope } from './alert-action-index.js';
import type { ProjectGroupScope } from './data-scope.js';

const emptyRestricted: ProjectGroupScope = {
  mode: 'restricted',
  groups: ['pg_empty'],
  categoryKeys: [],
  projectGroupKeys: [],
  sourceKeys: [],
};

describe('getInventoryRiskCountsForScope', () => {
  it('returns zero risk counts when the user has no visible categories', async () => {
    const counts = await getInventoryRiskCountsForScope('goods', emptyRestricted);
    assert.deepEqual(counts, {
      stockout_now: 0,
      stockout_imminent: 0,
      price: 0,
      ship_urgent: 0,
      ship: 0,
      order_tight: 0,
      order: 0,
      healthy: 0,
      mild_overstock: 0,
      overstock: 0,
      confirmed_slow: 0,
    });
  });
});
