import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveDataFreshnessOverall } from './data-freshness.js';

describe('resolveDataFreshnessOverall', () => {
  it('marks fresh when today pipeline succeeded and sales are current', () => {
    assert.equal(
      resolveDataFreshnessOverall({
        salesStatus: 'ok',
        stockStatus: 'published',
        pipelineStatus: 'success',
        pipelineIsToday: true,
      }),
      'fresh',
    );
  });

  it('marks partial when stock position fell back', () => {
    assert.equal(
      resolveDataFreshnessOverall({
        salesStatus: 'ok',
        stockStatus: 'partial',
        pipelineStatus: 'success',
        pipelineIsToday: true,
      }),
      'partial',
    );
  });

  it('marks running while pipeline is in progress', () => {
    assert.equal(
      resolveDataFreshnessOverall({
        salesStatus: 'ok',
        stockStatus: 'published',
        pipelineStatus: 'running',
        pipelineIsToday: true,
      }),
      'running',
    );
  });
});
