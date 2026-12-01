import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPublishedForecastBreakdown } from './published-forecast-breakdown.js';

describe('buildPublishedForecastBreakdown', () => {
  it('aligns region and platform leaves to the network periods and averages every period', () => {
    const result = buildPublishedForecastBreakdown({
      skuId: 'sku-1',
      skuCode: 'DJ1',
      skuName: '灯',
      versionNo: 'F-12',
      publishedAt: '2026-11-01T00:00:00.000Z',
      currentPeriod: '2026-12',
      networkMap: new Map([
        ['2026-12', 12],
        ['2026-11', 0],
        ['2026-10', 6],
      ]),
      leaves: [
        {
          salesRegion: 'EU',
          platform: 'AMAZON',
          map: new Map([
            ['2026-10', 1],
            ['2026-11', 0],
            ['2026-12', 4],
          ]),
        },
        {
          salesRegion: 'US',
          platform: 'WALMART',
          map: new Map([
            ['2026-10', 5],
            ['2026-12', 8],
          ]),
        },
      ],
    });

    assert.deepEqual(result.periods, ['2026-10', '2026-11', '2026-12']);
    assert.deepEqual(result.network, [6, 0, 12]);
    assert.equal(result.networkAvg, 6);
    assert.equal(result.leaves[0]?.salesRegion, 'EU');
    assert.equal(result.leaves[0]?.avg, 5 / 3);
    assert.deepEqual(result.leaves[1]?.values, [5, null, 8]);
    assert.equal(result.leaves[1]?.avg, 6.5);
  });
});
