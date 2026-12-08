import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeWalkForwardMetrics } from './forecast-allcat-v41.js';
import {
  buildCappedLevelBackfill,
  buildSkuLineage,
  evaluateLineageBacktestGate,
  stitchMonthlyRows,
} from './forecast-sku-lineage.js';

const desk = [
  { skuId: 'old', code: 'DJ504725_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2025, month: 11, qtySold: 200 },
  { skuId: 'old', code: 'DJ504725_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2026, month: 3, qtySold: 400 },
  { skuId: 'new', code: 'DJ505785_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2026, month: 4, qtySold: 100 },
  { skuId: 'new', code: 'DJ505785_1', name: '铁木L桌', channel: 'AMAZON', saleYear: 2026, month: 8, qtySold: 300 },
  { skuId: 'sf', code: 'SFDJ504725_1', name: '铁木L桌', channel: 'SHOPIFY', saleYear: 2025, month: 11, qtySold: 80 },
];

describe('forecast-sku-lineage', () => {
  it('links the Amazon successor only to the Amazon predecessor', () => {
    const index = buildSkuLineage({
      rows: desk,
      historyCapEnd: new Date('2026-11-30T00:00:00Z'),
      windowStart: { year: 2026, month: 6 },
      windowEnd: { year: 2026, month: 11 },
    });
    const note = index.noteFor({ skuId: 'new', channel: 'AMAZON' });
    assert.equal(note?.role, 'successor');
    assert.deepEqual(note?.related.map((item) => item.code), ['DJ504725_1']);
    assert.equal(index.noteFor({ skuId: 'sf', channel: 'SHOPIFY' })?.role ?? null, null);
  });

  it('does not stitch months after the history cap month', () => {
    const stitched = stitchMonthlyRows({
      ownRows: [
        { saleYear: 2026, month: 4, qtySold: 100 },
        { saleYear: 2026, month: 8, qtySold: 300 },
      ],
      donorRows: [
        { skuId: 'old', code: 'DJ504725_1', saleYear: 2025, month: 11, qtySold: 200 },
        { skuId: 'old', code: 'DJ504725_1', saleYear: 2026, month: 6, qtySold: 999 },
      ],
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      regionShare: 1,
    });
    assert.deepEqual(stitched.rows, [
      { saleYear: 2025, month: 11, qtySold: 200 },
      { saleYear: 2026, month: 4, qtySold: 100 },
    ]);
  });

  it('splits donor qty by region share', () => {
    const stitched = stitchMonthlyRows({
      ownRows: [],
      donorRows: [{ skuId: 'old', code: 'DJ504725_1', saleYear: 2025, month: 11, qtySold: 100 }],
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      regionShare: 0.7,
    });
    assert.equal(stitched.rows[0]?.qtySold, 70);
  });

  it('marks simultaneous sellers as parallel', () => {
    const index = buildSkuLineage({
      rows: [
        { skuId: 'a', code: 'A_1', name: '同款', channel: 'AMAZON', saleYear: 2026, month: 7, qtySold: 40 },
        { skuId: 'b', code: 'B_1', name: '同款', channel: 'AMAZON', saleYear: 2026, month: 8, qtySold: 40 },
      ],
      historyCapEnd: new Date('2026-11-30T00:00:00Z'),
      windowStart: { year: 2026, month: 6 },
      windowEnd: { year: 2026, month: 11 },
    });
    assert.equal(index.noteFor({ skuId: 'a', channel: 'AMAZON' })?.role, 'parallel');
  });

  it('rejects a main KPI WMAPE above 36.80 and a bias outside ±5', () => {
    assert.equal(
      evaluateLineageBacktestGate({
        mainWmapePct: 36.81,
        mainBiasPct: -2,
        successorT4bBiasPct: -20,
        successorT99BiasPct: -20,
      }).pass,
      false,
    );
    assert.equal(
      evaluateLineageBacktestGate({
        mainWmapePct: 36.8,
        mainBiasPct: 6,
        successorT4bBiasPct: -20,
        successorT99BiasPct: -20,
      }).pass,
      false,
    );
    assert.equal(
      evaluateLineageBacktestGate({
        mainWmapePct: 36.8,
        mainBiasPct: -2.1,
        successorT4bBiasPct: -33.8,
        successorT99BiasPct: -50.1,
      }).pass,
      true,
    );
  });

  it('keeps the recent 6 months own-only and caps older fill at 1.15 times d6', () => {
    const capped = buildCappedLevelBackfill({
      ownRows: [
        { saleYear: 2026, month: 5, qtySold: 182 },
        { saleYear: 2026, month: 4, qtySold: 50 },
      ],
      fillRows: [
        { saleYear: 2026, month: 4, qtySold: 999 },
        { saleYear: 2025, month: 11, qtySold: 1000 },
        { saleYear: 2025, month: 3, qtySold: 800 },
      ],
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
    });
    const recent = capped.rows.filter((row) => row.countAsActive !== false);
    assert.deepEqual(
      recent.map((row) => [row.saleYear, row.month, row.qtySold]),
      [
        [2026, 4, 50],
        [2026, 5, 182],
      ],
    );
    const fill = capped.rows.find((row) => row.saleYear === 2025 && row.month === 11);
    assert.equal(fill?.countAsActive, false);
    assert.equal(fill?.qtySold, 303);
    assert.equal(capped.rows.some((row) => row.saleYear === 2025 && row.month === 3), false);

    const metrics = computeWalkForwardMetrics(capped.rows, 2026, 6, new Date('2026-05-31T00:00:00Z'));
    assert.equal(metrics.active12, 2);
    assert.equal(metrics.q6, 232);
    assert.ok(metrics.d12 <= 1.15 * metrics.d6 + 1e-9);
  });
});
