import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateRollingOrigins,
  compareRollingOrigins,
  lastCompleteMonth,
  monthlyOrigins,
  rollingOriginVersionName,
  summarizeRollingGroup,
  summarizeRollingOrigin,
  type RollingOriginRow,
} from './forecast-rolling-origin.js';

function row(partial: Partial<RollingOriginRow> & Pick<RollingOriginRow, 'monthKey' | 'tier'>): RollingOriginRow {
  return {
    forecast: 10,
    actual: 10,
    recent30: null,
    recent90: null,
    p10: null,
    p90: null,
    ...partial,
  };
}

function close(actual: number | null, expected: number) {
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
}

describe('summarizeRollingGroup', () => {
  it('averages monthly WMAPE and signed MAPE with one vote per month', () => {
    const rows = [
      row({ monthKey: '2026-06', tier: 'T2', forecast: 12, actual: 10 }),
      row({ monthKey: '2026-06', tier: 'T2', forecast: 8, actual: 10 }),
      row({ monthKey: '2026-07', tier: 'T3', forecast: 5, actual: 100 }),
    ];
    const stats = summarizeRollingGroup(rows, 'MAIN');
    assert.equal(stats.rows, 3);
    assert.equal(stats.months, 2);
    close(stats.monthlyWmape, (0.2 + 0.95) / 2);
    close(stats.monthlyMape, (0 + -0.95) / 2);
  });

  it('keeps T4B and T99 out of MAIN and counts zero forecasts as misses', () => {
    const rows = [
      row({ monthKey: '2026-06', tier: 'T2', forecast: 10, actual: 10 }),
      row({ monthKey: '2026-06', tier: 'T4B', forecast: 1, actual: 10 }),
      row({ monthKey: '2026-06', tier: 'T99', forecast: 0, actual: 4 }),
      row({ monthKey: '2026-06', tier: 'T99', forecast: 3, actual: 0 }),
    ];
    const main = summarizeRollingGroup(rows, 'MAIN');
    assert.equal(main.rows, 1);
    close(main.monthlyWmape, 0);

    const t99 = summarizeRollingGroup(rows, 'T99');
    assert.equal(t99.rows, 0);
    assert.equal(t99.monthlyWmape, null);
    assert.equal(t99.missRows, 1);
    assert.equal(t99.missVolume, 4);
  });

  it('scores naive recent averages and interval coverage on the same rows', () => {
    const rows = [
      row({ monthKey: '2026-06', tier: 'T3', forecast: 10, actual: 10, recent30: 5, recent90: 10, p10: 8, p90: 12 }),
      row({ monthKey: '2026-06', tier: 'T3', forecast: 10, actual: 20, recent30: 20, recent90: 10, p10: 8, p90: 12 }),
    ];
    const stats = summarizeRollingGroup(rows, 'T3');
    close(stats.naiveRecent30Wmape, 5 / 30);
    close(stats.naiveRecent90Wmape, 10 / 30);
    close(stats.intervalCoverage, 0.5);
    close(stats.aboveP90Rate, 0.5);
  });
});

describe('rolling origin aggregation and comparison', () => {
  const base = [
    summarizeRollingOrigin({
      origin: '2026-06-01',
      versionName: 'a',
      rows: [row({ monthKey: '2026-06', tier: 'T2', forecast: 14, actual: 10 })],
    }),
    summarizeRollingOrigin({
      origin: '2026-07-01',
      versionName: 'b',
      rows: [row({ monthKey: '2026-07', tier: 'T2', forecast: 9, actual: 10 })],
    }),
  ];
  const candidate = [
    summarizeRollingOrigin({
      origin: '2026-06-01',
      versionName: 'c',
      rows: [row({ monthKey: '2026-06', tier: 'T2', forecast: 12, actual: 10 })],
    }),
    summarizeRollingOrigin({
      origin: '2026-07-01',
      versionName: 'd',
      rows: [row({ monthKey: '2026-07', tier: 'T2', forecast: 8, actual: 10 })],
    }),
  ];

  it('gives each origin one vote', () => {
    const agg = aggregateRollingOrigins(base, 'MAIN');
    assert.equal(agg.origins, 2);
    close(agg.meanMonthlyWmape, (0.4 + 0.1) / 2);
    close(agg.minMonthlyWmape, 0.1);
    close(agg.maxMonthlyWmape, 0.4);
    close(agg.meanMonthlyMape, (0.4 - 0.1) / 2);
  });

  it('counts origins where the candidate improves', () => {
    const cmp = compareRollingOrigins(base, candidate, 'MAIN');
    assert.equal(cmp.comparedOrigins, 2);
    assert.equal(cmp.improvedWmapeOrigins, 1);
    assert.equal(cmp.improvedAbsMapeOrigins, 1);
    close(cmp.rows[0]!.deltaWmape, -0.2);
    close(cmp.rows[1]!.deltaWmape, 0.1);
  });

  it('does not count float-level differences as improvement', () => {
    const cmp = compareRollingOrigins(base, base, 'MAIN');
    assert.equal(cmp.improvedWmapeOrigins, 0);
    assert.equal(cmp.improvedAbsMapeOrigins, 0);
  });
});

describe('rolling origin helpers', () => {
  it('drops a partial last month', () => {
    assert.equal(lastCompleteMonth('2026-12-06'), '2026-11');
    assert.equal(lastCompleteMonth('2026-11-30'), '2026-11');
    assert.equal(lastCompleteMonth('2026-01-15'), '2025-12');
  });

  it('builds monthly origins and version names', () => {
    assert.deepEqual(monthlyOrigins('2026-11', '2027-01'), ['2026-11-01', '2026-12-01', '2027-01-01']);
    assert.equal(rollingOriginVersionName('2026-06-01', 'cur'), 'wf-ro-2026-06-cur');
  });
});
