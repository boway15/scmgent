import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isAllCatAlgoMode,
  isAllCatV50AlgoMode,
  resolveForecastAlgoMode,
} from './forecast-algo-mode.js';
import {
  buildV50DetrendedSeasonalIndex,
  combineV50WithV42,
  computeV50DailyMetrics,
  resolveLastCompleteMonthlyYmIdx,
  ymToIdx,
} from './forecast-allcat-v50.js';

describe('forecast-allcat-v50', () => {
  it('supports allcat_v50 in forecast-algo-mode', () => {
    assert.equal(resolveForecastAlgoMode('allcat_v50'), 'allcat_v50');
    assert.equal(isAllCatV50AlgoMode('allcat_v50'), true);
    assert.equal(isAllCatAlgoMode('allcat_v50'), true);
  });

  it('resolveLastCompleteMonthlyYmIdx handles month-end and mid-month caps without leakage', () => {
    assert.equal(
      resolveLastCompleteMonthlyYmIdx(new Date(Date.UTC(2026, 4, 31))), // 2026-05-31
      ymToIdx(2026, 5),
    );
    assert.equal(
      resolveLastCompleteMonthlyYmIdx(new Date(Date.UTC(2026, 11, 8))), // 2026-12-08 (partial Dec)
      ymToIdx(2026, 11),
    );
    assert.equal(
      resolveLastCompleteMonthlyYmIdx(new Date(Date.UTC(2026, 1, 28))), // 2026-02-28 (non-leap)
      ymToIdx(2026, 2),
    );
  });

  it('buildV50DetrendedSeasonalIndex removes secular growth and respects capYmIdx', () => {
    const minYm = ymToIdx(2024, 1);
    const total = 30;
    const days = new Float64Array(total);
    const qty = new Float64Array(total);
    for (let off = 0; off < total; off += 1) {
      days[off] = 30;
      const month = ((minYm + off) % 12) + 1;
      const seasonal = month === 11 ? 1.5 : month === 2 ? 0.75 : 1.0;
      // +4% monthly secular growth + strong Nov peak
      const growth = Math.pow(1.04, off);
      qty[off] = Math.round(5000 * growth * seasonal);
    }
    const si = buildV50DetrendedSeasonalIndex(qty, minYm, days, minYm + 23, 3000);
    assert.ok(si[11]! > 1.35, `expected Nov peak > 1.35, got ${si[11]}`);
    assert.ok(si[2]! < 0.85, `expected Feb trough < 0.85, got ${si[2]}`);
    // Geometric mean across 12 months should be near 1.0 (detrended)
    let logSum = 0;
    for (let m = 1; m <= 12; m += 1) logSum += Math.log(si[m]!);
    assert.ok(Math.abs(logSum / 12) < 0.08, `expected detrended mean ~1, logAvg=${logSum / 12}`);
  });

  it('computeV50DailyMetrics captures tail-zero stockout, unconstrained rate, and spike-trimmed rate', () => {
    const daily = new Int32Array(100);
    // Days 0..89: steady 10/day, except 10-day zero run in days 40..49 and 1 huge spike of 100 on day 75
    for (let d = 0; d <= 89; d += 1) {
      if (d >= 40 && d <= 49) daily[d] = 0;
      else if (d === 75) daily[d] = 100;
      else daily[d] = 10;
    }
    // Last 10 days (80..89): 5 days of 10, last 5 days of 0
    for (let d = 85; d <= 89; d += 1) daily[d] = 0;

    const dm = computeV50DailyMetrics(daily, 89, 0);
    assert.ok(dm != null);
    assert.equal(dm.tailZeroDays, 5);
    assert.equal(dm.zeroRunDays90, 15); // 10-day mid run + 5-day tail run
    assert.ok(dm.unconstrained90 > dm.d90, 'unconstrained90 should recover zero-run days');
    assert.ok(dm.trimmed30 < dm.d30, 'trimmed30 should strip the 100-unit outlier spike');
  });

  it('combineV50WithV42 preserves zero ghost gates, blends geometrically by horizon, and enforces guardrails', () => {
    const ghost = combineV50WithV42({
      v42Daily: 0,
      v5MonthlyCalDaily: 12,
      v5DailySignalDaily: 15,
      horizonIndex: 0,
      tier: 'T4A',
    });
    assert.equal(ghost.finalDaily, 0);

    const near = combineV50WithV42({
      v42Daily: 10,
      v5MonthlyCalDaily: 14,
      v5DailySignalDaily: 16,
      horizonIndex: 0,
      tier: 'T2',
    });
    // k=0 uses 80% daily + 20% monthly => v5Pure=15.6; geo blend 85% v5 + 15% v42 => ~14.59
    assert.ok(near.finalDaily > 14.0 && near.finalDaily < 15.2, `unexpected near=${near.finalDaily}`);

    const far = combineV50WithV42({
      v42Daily: 10,
      v5MonthlyCalDaily: 8,
      v5DailySignalDaily: 20, // ignored at k=4!
      horizonIndex: 4,
      tier: 'T2',
    });
    assert.equal(far.dailyBlendWeight, 0);
    // geo mean of 8 and 10 (50/50) = sqrt(80) ~= 8.94
    assert.ok(Math.abs(far.finalDaily - Math.sqrt(80)) < 0.05, `unexpected far=${far.finalDaily}`);

    const capped = combineV50WithV42({
      v42Daily: 10,
      v5MonthlyCalDaily: 200,
      v5DailySignalDaily: 200,
      horizonIndex: 0,
      tier: 'T1',
    });
    assert.equal(capped.finalDaily, 30); // Main tier upper guardrail 3.0x

    const t3p = combineV50WithV42({
      v42Daily: 20,
      v5MonthlyCalDaily: 10,
      v5DailySignalDaily: null,
      horizonIndex: 4,
      tier: 'T3P',
    });
    // T3P reduces V4.2 blend weight to 0.65x of base (0.5 * 0.65 = 0.325) to curb V4.2 +50% over-forecasting
    assert.equal(t3p.v42BlendWeight, 0.325);
    assert.ok(t3p.finalDaily < Math.sqrt(200), `expected T3P finalDaily < 14.14, got ${t3p.finalDaily}`);
  });
});
