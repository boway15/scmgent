import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMatrixRows,
  historyColumnsBesideForecast,
  reconcileMatrixForecasts,
  type MatrixRow,
} from './sales-analytics-matrix.js';
import type { SalesAnalyticsEntity } from './sales-analytics-types.js';

function entity(partial: Partial<SalesAnalyticsEntity> & { v: number[] }): SalesAnalyticsEntity {
  const n = partial.v.length;
  return {
    s: 'US',
    b: '项目1组',
    c: '床',
    p: '亚马逊',
    vw: Array.from({ length: n }, () => 0),
    ...partial,
  };
}

describe('buildMatrixRows', () => {
  it('uses unified trend×seasonal forecasts (varying months, not flat avg/naive)', () => {
    const periods = [
      '2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06',
      '2024-07', '2024-08', '2024-09', '2024-10', '2024-11', '2024-12',
      '2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06',
      '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
    ];
    const v = periods.map((p, i) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 12 ? 1.4 : mm === 8 ? 0.85 : 1;
      return Math.round((100 + i * 3) * season);
    });
    const rows = buildMatrixRows({
      entities: [entity({ v })],
      mode: 's',
      periods,
      gran: 'month',
      rangeStart: 0,
      rangeEnd: periods.length - 1,
      horizon: 5,
    });
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.match(row.modelLabel, /趋势\+限幅季节|锚定\+衰减趋势/);
    assert.doesNotMatch(row.modelLabel, /朴素法/);
    assert.equal(row.fc.length, 5);
    const uniq = new Set(row.fc.map((x) => x.val));
    assert.ok(uniq.size > 1, `expected varying fc months, got ${[...uniq]}`);
    assert.ok(row.reason.includes('与底部预估同口径'));
    assert.ok(row.r2 >= 0);
    assert.ok(['较高', '中等', '偏低'].includes(row.confidence));
  });

  it('labels week rows as linear trend without seasonal', () => {
    const periods = Array.from({ length: 20 }, (_, i) => {
      const w = i + 1;
      return `2025-W${String(w).padStart(2, '0')}`;
    });
    const v = periods.map((_, i) => 50 + i * 2);
    const rows = buildMatrixRows({
      entities: [entity({ v, vw: v })],
      mode: 'b',
      periods,
      gran: 'week',
      rangeStart: 0,
      rangeEnd: periods.length - 1,
      horizon: 4,
    });
    assert.equal(rows[0]!.modelLabel.includes('锚定'), true);
    assert.doesNotMatch(rows[0]!.modelLabel, /限幅季节/);
  });

  it('drops a history month once that month is also a forecast column', () => {
    assert.deepEqual(
      historyColumnsBesideForecast(['2026-09', '2026-11'], ['2026-10', '2026-11', '2026-12']),
      [0],
    );
  });

  it('reallocates each group so forecast columns sum to the shared forecast', () => {
    const rows = reconcileMatrixForecasts(
      [
        stubRow('A', 30, [
          { ym: '2026-10', val: 30 },
          { ym: '2026-11', val: 10 },
        ]),
        stubRow('B', 70, [
          { ym: '2026-10', val: 70 },
          { ym: '2026-11', val: 90 },
        ]),
      ],
      [
        { ym: '2026-10', val: 200 },
        { ym: '2026-11', val: 332 },
        { ym: '2026-12', val: 50 },
      ],
    );
    assert.deepEqual(
      rows[0]!.fc.map((point) => point.ym),
      ['2026-10', '2026-11', '2026-12'],
    );
    const targets = [200, 332, 50];
    targets.forEach((target, month) => {
      const sum = rows.reduce((total, row) => total + (row.fc[month]?.val ?? 0), 0);
      assert.equal(sum, target);
    });
    assert.equal(rows[0]!.fc[2]!.val, 15);
    assert.equal(rows[1]!.fc[2]!.val, 35);
  });
});

function stubRow(key: string, cum: number, fc: MatrixRow['fc']): MatrixRow {
  return {
    key,
    hist: [],
    cum,
    mom: null,
    yoy: null,
    peak: { period: '—', qty: 0 },
    trough: { period: '—', qty: 0 },
    modelLabel: '',
    reason: '',
    r2: 0,
    confidence: '偏低',
    fc,
    series: [],
  };
}
