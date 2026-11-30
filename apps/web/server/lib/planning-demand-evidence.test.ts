import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDemandEvidence } from './planning-demand-evidence.js';

describe('buildDemandEvidence', () => {
  it('aggregates recent averages and fills daily series gaps with zero', () => {
    const evidence = buildDemandEvidence({
      today: '2026-11-27',
      salesRows: [
        { saleDate: '2026-11-27', qtySold: 10 },
        { saleDate: '2026-11-26', qtySold: 20 },
        { saleDate: '2026-11-20', qtySold: 14 },
        { saleDate: '2026-11-01', qtySold: 30 },
        { saleDate: '2026-10-01', qtySold: 99 },
      ],
      planningAvgDaily: 12.5,
      planningHorizonDays: 3,
      recentSeriesDays: 7,
      recentWmape: 0.18,
    });

    // 7-day window 2026-11-21..11-27: qty 10+20 = 30 → 30/7
    assert.equal(evidence.recentAvgDaily7, Number((30 / 7).toFixed(4)));
    // 14-day includes 11-20: 30+14 = 44 → 44/14
    assert.equal(evidence.recentAvgDaily14, Number((44 / 14).toFixed(4)));
    // 30-day includes 11-01: 44+30 = 74 → 74/30
    assert.equal(evidence.recentAvgDaily30, Number((74 / 30).toFixed(4)));

    assert.equal(evidence.recentDailySeries.length, 7);
    assert.deepEqual(evidence.recentDailySeries[0], { date: '2026-11-21', qty: 0 });
    assert.deepEqual(evidence.recentDailySeries.at(-1), { date: '2026-11-27', qty: 10 });
    assert.deepEqual(
      evidence.recentDailySeries.find((row) => row.date === '2026-11-26'),
      { date: '2026-11-26', qty: 20 },
    );

    assert.deepEqual(evidence.planningDemandSeries, [
      { date: '2026-11-27', qty: 12.5 },
      { date: '2026-11-28', qty: 12.5 },
      { date: '2026-11-29', qty: 12.5 },
    ]);
    assert.equal(evidence.recentWmape, 0.18);
  });

  it('returns null averages when the window has no sales rows', () => {
    const evidence = buildDemandEvidence({
      today: '2026-11-27',
      salesRows: [{ saleDate: '2025-01-01', qtySold: 5 }],
      planningAvgDaily: 0,
    });
    assert.equal(evidence.recentAvgDaily7, null);
    assert.equal(evidence.recentAvgDaily14, null);
    assert.equal(evidence.recentAvgDaily30, null);
    assert.equal(evidence.planningDemandSeries.length, 14);
  });
});
