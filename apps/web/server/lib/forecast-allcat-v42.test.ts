import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLCAT_V42_MODEL,
  computeAllCatV42ForecastForMonth,
  mapV42SkuTrendFactor,
  resolveT4bListedDaysLevel,
  resolveV42ConservativeFactor,
  resolveV42FarHorizonDiscount,
  resolveV42SeasonFactor,
  resolveV42TrendFactors,
  type AllCatV42Factors,
} from './forecast-allcat-v42.js';
import { roundDaily } from './forecast-baseline.js';

function makeSteadyMonthlyRows(dailyAvg: number, endYear: number, endMonth: number, months = 18) {
  const rows: Array<{ saleYear: number; month: number; qtySold: number }> = [];
  let y = endYear;
  let m = endMonth;
  for (let i = 0; i < months; i += 1) {
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    rows.push({ saleYear: y, month: m, qtySold: Math.round(dailyAvg * days) });
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return rows;
}

describe('forecast-allcat-v42 (V4.2 四因子单品可反算模型)', () => {
  it('exact 4-factor back-calculation: baseDaily × seasonFactor × trendFactor × riskFactor = forecastDaily', () => {
    const monthlyRows = makeSteadyMonthlyRows(20, 2026, 5, 18);
    const byMonth: Record<number, number> = {
      1: 0.85, 2: 0.8, 3: 0.9, 4: 0.95, 5: 1.0, 6: 1.05,
      7: 1.1, 8: 1.05, 9: 0.95, 10: 1.0, 11: 1.35, 12: 1.0,
    };
    const res = computeAllCatV42ForecastForMonth({
      productCategory: 'A类产品',
      platform: 'AMAZON',
      forecastYear: 2026,
      forecastMonth: 8,
      horizonIndex: 2,
      monthlyRows,
      recent30DailyAvg: 20,
      recent90DailyAvg: 20,
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      seasonalIndex: { byMonth, sampleQty: 20000, level: 'category', k: 20000 },
      categoryTrend: { factor: 1.1, rawRatio: 1.12, level: 'category', sampleQty: 15000 },
    });

    assert.equal(res.tier, 'T1');
    const v42 = res.horizonFactors.v42 as AllCatV42Factors;
    assert.equal(v42.model, ALLCAT_V42_MODEL);
    assert.equal(v42.guardApplied, 'none');
    const product = roundDaily(v42.baseDaily * v42.seasonFactor * v42.trendFactor * v42.riskFactor);
    assert.equal(res.forecastDaily, product);
    assert.equal(v42.rawDaily, product);
    assert.equal(v42.farHorizonDiscount, 0.97);
    assert.equal(v42.conservativeFactor, 0.92);
    // 0.8 * 1.0 + 0.2 * 1.1 = 1.02
    assert.equal(v42.trendFactor, 1.02);
  });

  it('T1/T2 upside reaches 1.25 when recent30/recent90 >= 1.0 confirms momentum, capped lower if unconfirmed', () => {
    assert.equal(
      mapV42SkuTrendFactor({ ratio: 2.3, tier: 'T1', recentMomentumConfirmed: true }),
      1.25,
    );
    assert.equal(
      mapV42SkuTrendFactor({ ratio: 2.3, tier: 'T1', recentMomentumConfirmed: false }),
      1.12,
    );
    assert.equal(
      mapV42SkuTrendFactor({ ratio: 2.3, tier: 'T3', recentMomentumConfirmed: true }),
      1.15,
    );
    assert.equal(
      mapV42SkuTrendFactor({ ratio: 1.0, tier: 'T1', recentMomentumConfirmed: true }),
      1.0,
    );
    assert.equal(
      mapV42SkuTrendFactor({ ratio: 0.4, tier: 'T1', recentMomentumConfirmed: false }),
      0.4,
    );
  });

  it('T1–T3P blends 80% SKU trend + 20% category trend, while T4A/T4B adopts pure category trend', () => {
    const baseMetrics = {
      d6: 10, d3: 12, d2: 12, d12: 10, d3Prev: 10,
      active6: 6, active12: 12, cv6: 0.2, trendRatio: 1.0,
    };
    const t1 = resolveV42TrendFactors({
      tier: 'T1',
      metrics: baseMetrics,
      recent30DailyAvg: 10,
      recent90DailyAvg: 10,
      categoryTrendFactor: 1.2,
      categoryTrendLevel: 'category',
    });
    assert.equal(t1.trendFactor, 1.04); // 0.8*1.0 + 0.2*1.2

    const t4a = resolveV42TrendFactors({
      tier: 'T4A',
      metrics: { ...baseMetrics, trendRatio: 0.5 },
      recent30DailyAvg: 2,
      recent90DailyAvg: 2,
      categoryTrendFactor: 0.85,
      categoryTrendLevel: 'category',
    });
    assert.equal(t4a.trendFactor, 0.85);
  });

  it('far-horizon discount steps down 1.00->0.90 across k=0..5, except Nov/Dec peak when allowPeakFull=true', () => {
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 0, forecastMonth: 6, allowPeakFull: true }), 1.0);
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 1, forecastMonth: 7, allowPeakFull: true }), 1.0);
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 2, forecastMonth: 8, allowPeakFull: true }), 0.97);
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 3, forecastMonth: 9, allowPeakFull: true }), 0.95);
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 4, forecastMonth: 10, allowPeakFull: true }), 0.92);
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 5, forecastMonth: 1, allowPeakFull: true }), 0.9);
    // Nov/Dec peak full retention
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 5, forecastMonth: 11, allowPeakFull: true }), 1.0);
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 5, forecastMonth: 12, allowPeakFull: true }), 1.0);
    // Nov/Dec when collapsing YoY (<0.60) -> still apply far-horizon discount
    assert.equal(resolveV42FarHorizonDiscount({ horizonIndex: 5, forecastMonth: 11, allowPeakFull: false }), 0.9);
  });

  it('season factor blends category SI and SKU seasonal ratio when active12>=12, else uses category SI only', () => {
    const byMonth: Record<number, number> = {
      1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1,
      7: 1, 8: 1, 9: 1, 10: 1, 11: 1.5, 12: 1,
    };
    const full = resolveV42SeasonFactor({
      tier: 'T1',
      metrics: { d6: 10, d3: 10, d2: 10, d12: 10, d3Prev: 10, active6: 6, active12: 12, cv6: 0.1, trendRatio: 1 },
      baseDaily: 10,
      seasonalDaily: 11, // skuSeasonRatio = 1.1
      forecastMonth: 11,
      endYear: 2026,
      endMonth: 5,
      seasonalIndex: { byMonth, sampleQty: 20000, k: 20000 }, // w = 0.5 -> 0.5*1.5 + 0.5*1.1 = 1.3
    });
    assert.equal(full.seasonFactor, 1.3);
    assert.equal(full.skuSeasonRatio, 1.1);
    assert.equal(full.categorySeasonWeight, 0.5);

    const shortHist = resolveV42SeasonFactor({
      tier: 'T3',
      metrics: { d6: 5, d3: 5, d2: 5, d12: 5, d3Prev: 5, active6: 6, active12: 8, cv6: 0.2, trendRatio: 1 },
      baseDaily: 5,
      seasonalDaily: 10,
      forecastMonth: 11,
      endYear: 2026,
      endMonth: 5,
      seasonalIndex: { byMonth, sampleQty: 20000, k: 20000 },
    });
    assert.equal(shortHist.seasonFactor, 1.5);
    assert.equal(shortHist.skuSeasonRatio, null);
  });

  it('V4.2 conservativeFactor removes double-discounting on T1 (0.92) and T4A (0.85)', () => {
    assert.equal(resolveV42ConservativeFactor('T1', 'A', 0), 0.92);
    assert.equal(resolveV42ConservativeFactor('T1', 'B', 5), 0.92);
    assert.equal(resolveV42ConservativeFactor('T4A', 'A', 0), 0.85);
    assert.equal(resolveV42ConservativeFactor('T4A', 'A', 4), 0.85);
    assert.equal(resolveV42ConservativeFactor('T2', 'A', 0), 0.87);
    assert.equal(resolveV42ConservativeFactor('T3', 'A', 0), 0.9);
    assert.equal(resolveV42ConservativeFactor('T4B', 'A', 0), 0.9);
    assert.equal(resolveV42ConservativeFactor('T4B', 'A', 4), 0.85);
  });

  it('applies single-pass guards: ghost zero-gate for dead T4A and secondary channel run-rate cap', () => {
    const rows = makeSteadyMonthlyRows(0.3, 2026, 5, 12);
    const ghost = computeAllCatV42ForecastForMonth({
      productCategory: 'A类产品',
      platform: 'AMAZON',
      forecastYear: 2026,
      forecastMonth: 6,
      horizonIndex: 0,
      monthlyRows: rows,
      recent30DailyAvg: 0,
      recent90DailyAvg: 0.05,
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
    });
    assert.equal(ghost.forecastDaily, 0);
    assert.equal((ghost.horizonFactors.v42 as AllCatV42Factors).guardApplied, 'ghost_zero');

    const secRows = makeSteadyMonthlyRows(6, 2026, 5, 12);
    const sec = computeAllCatV42ForecastForMonth({
      productCategory: 'A类产品',
      platform: 'WAYFAIR',
      forecastYear: 2026,
      forecastMonth: 6,
      horizonIndex: 0,
      monthlyRows: secRows,
      recent30DailyAvg: 1.0,
      recent90DailyAvg: 4.0,
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
    });
    assert.ok(sec.forecastDaily <= 1.25 + 1e-9, `secondary weak channel cap should limit to <= 1.25, got ${sec.forecastDaily}`);
    assert.equal((sec.horizonFactors.v42 as AllCatV42Factors).guardApplied, 'secondary_cap');
  });

  it('uses listed days for T4B with fewer than 6 active months and leaves a full 6 months unchanged', () => {
    const level = resolveT4bListedDaysLevel({ q3: 90, q6: 120, active3: 2, active6: 2, spanDays: 46 });
    assert.ok(level);
    assert.equal(level?.effDays3, 46);
    assert.equal(level?.effDays6, 46);
    assert.ok((level?.baseDaily ?? 0) > 0.45 * (90 / 91) + 0.4 * (120 / 182));
    assert.equal(resolveT4bListedDaysLevel({ q3: 90, q6: 200, active3: 3, active6: 6, spanDays: 40 }), null);

    const rows = [
      { saleYear: 2026, month: 4, qtySold: 40 },
      { saleYear: 2026, month: 5, qtySold: 50 },
    ];
    const recent = computeAllCatV42ForecastForMonth({
      productCategory: 'C类产品',
      platform: 'AMAZON',
      forecastYear: 2026,
      forecastMonth: 6,
      horizonIndex: 0,
      monthlyRows: rows,
      recent30DailyAvg: 1.2,
      recent90DailyAvg: 0.8,
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      firstSaleDate: '2026-04-16',
    });
    const old = computeAllCatV42ForecastForMonth({
      productCategory: 'C类产品',
      platform: 'AMAZON',
      forecastYear: 2026,
      forecastMonth: 6,
      horizonIndex: 0,
      monthlyRows: rows,
      recent30DailyAvg: 1.2,
      recent90DailyAvg: 0.8,
      historyCapEnd: new Date('2026-05-31T00:00:00Z'),
      firstSaleDate: '2024-01-01',
    });
    if (recent.tier === 'T4B' && recent.metrics.active6 < 6) {
      const factors = recent.horizonFactors.v42 as AllCatV42Factors;
      assert.equal(factors.listedDays6, 46);
      assert.ok(recent.baseDaily > old.baseDaily);
    }
  });
});
