import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildInventorySalesAnalyticsExportFilters } from './download-exporters.js';

describe('buildInventorySalesAnalyticsExportFilters', () => {
  it('keeps restricted project-group scope so export matches the on-screen rows', () => {
    const filters = buildInventorySalesAnalyticsExportFilters({
      productScope: 'goods',
      projectGroupScope: {
        mode: 'restricted',
        groups: ['PG1'],
        categoryKeys: ['家居/美四'],
        projectGroupKeys: ['PG1'],
        sourceKeys: ['家居/美四'],
      },
    });
    assert.equal(filters.productScope, 'goods');
    assert.equal(filters.includeIdle, false);
    assert.equal(filters.projectGroupScope?.mode, 'restricted');
    if (filters.projectGroupScope?.mode !== 'restricted') return;
    assert.deepEqual(filters.projectGroupScope.categoryKeys, ['家居/美四']);
    assert.deepEqual(filters.projectGroupScope.groups, ['PG1']);
  });

  it('treats a missing scope as unrestricted and still hides idle rows', () => {
    const filters = buildInventorySalesAnalyticsExportFilters({});
    assert.equal(filters.projectGroupScope?.mode, 'all');
    assert.equal(filters.includeIdle, false);
  });
});
