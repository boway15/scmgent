import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MODEL_NAME,
  chooseModel,
  clipDashboardSeasonality,
  fitConfidenceFromR2,
  maxForecastMomPct,
  modelForecast,
  nextPeriodLabel,
  preprocessForecastSeries,
  dashboardInheritedSeasonality,
  projectRemainingPromoDays,
  thanksgivingYmd,
  trendSeasonalForecast,
  trendSeasonalModelLabel,
  trendSeasonalRowBasis,
  recentOneStepForecasts,
  buildForecastChartRows,
} from './sales-analytics-forecast.js';

function months(fromY: number, fromM: number, n: number): string[] {
  const p: string[] = [];
  let y = fromY;
  let m = fromM;
  for (let i = 0; i < n; i++) {
    p.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return p;
}

describe('sales-analytics-forecast', () => {
  it('picks naive for flat noisy short series', () => {
    const v = [10, 10, 10];
    const m = chooseModel(v, false);
    assert.ok(['naive', 'avg', 'trend'].includes(m.type));
    const fc = modelForecast(m, v.length, 3, '2026-07', false);
    assert.equal(fc.length, 3);
  });

  it('panel trend×seasonal yields varying months with clipped factors', () => {
    const periods = months(2024, 1, 24);
    const series = periods.map((p, i) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 12 ? 1.4 : mm === 8 ? 0.85 : 1;
      return Math.round((100 + i * 3) * season);
    });
    const panel = trendSeasonalForecast(series, periods, 5, false);
    assert.equal(panel.fc.length, 5);
    const vals = new Set(panel.fc.map((x) => x.val));
    assert.ok(vals.size > 1, `expected varying forecast months, got ${[...vals]}`);
    for (const m of Object.values(panel.sIdx)) {
      assert.ok(m >= 0.7 && m <= 1.3, `season factor ${m} out of clip range`);
    }
  });

  it('uses month thresholds and labels next periods', () => {
    const rising = [10, 20, 30, 40, 50, 60, 70, 80];
    const m = chooseModel(rising, false);
    assert.equal(m.type, 'trend');
    assert.equal(MODEL_NAME.trend, '线性趋势');

    assert.equal(nextPeriodLabel('2026-07', 1, false), '2026-08');
    assert.equal(nextPeriodLabel('2026-12', 2, false), '2027-02');
    assert.equal(nextPeriodLabel('2026-W50', 3, true), '2027-W01');

    const fc = modelForecast(m, rising.length, 2, '2026-07', false);
    assert.equal(fc[0]!.ym, '2026-08');
    assert.ok(fc[0]!.val > rising[rising.length - 1]!);
  });

  it('does not pick seasonal for week series', () => {
    const rising = [10, 20, 30, 40, 50, 60, 70, 80];
    const m = chooseModel(rising, true);
    assert.ok(m.type === 'trend' || m.type === 'avg' || m.type === 'naive');
    assert.notEqual(m.type, 'seasonal');
  });

  it('labels unified matrix model with confidence bands', () => {
    assert.equal(fitConfidenceFromR2(0.7), '较高');
    assert.equal(fitConfidenceFromR2(0.4), '中等');
    assert.equal(fitConfidenceFromR2(0.1), '偏低');
    assert.equal(trendSeasonalModelLabel(false, 0.7, 'seasonal'), '趋势+限幅季节');
    assert.match(trendSeasonalModelLabel(false, 0.2, 'seasonal'), /可信度偏低/);
    assert.match(trendSeasonalModelLabel(true, 0.4, 'trend'), /锚定\+衰减趋势.*可信度中等/);
    assert.equal(trendSeasonalModelLabel(false, 0.2, 'avg'), '移动平均（粗估）');
  });

  it('trims leading zeros so forecast does not start at zero', () => {
    const periods = months(2024, 9, 24);
    const series = periods.map((_, i) => (i < 16 ? 0 : Math.round(700 + (i - 16) * 60)));
    const panel = trendSeasonalForecast(series, periods, 6, false);
    assert.ok(panel.fc.every((x) => x.val > 0), `expected positive fc, got ${panel.fc.map((x) => x.val)}`);
    assert.ok(panel.anchor > 0);
  });

  it('falls back to moving average for noisy flat monthly series', () => {
    const periods = months(2024, 9, 24);
    const noise = [1.3, 0.6, 1.1, 0.75, 1.4, 0.9, 1.05, 0.8, 1.2, 0.7, 1.15, 0.85];
    const series = periods.map((_, i) => Math.round(1000 * noise[i % 12]!));
    const panel = trendSeasonalForecast(series, periods, 6, false);
    assert.equal(panel.path, 'avg');
    const uniq = new Set(panel.fc.map((x) => x.val));
    assert.equal(uniq.size, 1, 'avg path should produce flat forecast');
    for (let i = 1; i < panel.fc.length; i++) {
      assert.equal(panel.fc[i]!.val, panel.fc[0]!.val);
    }
  });

  it('excludes current month from fit and forecasts current month first', () => {
    const periods = months(2024, 10, 25);
    assert.equal(periods[periods.length - 1], '2026-10');
    const series = periods.map((p) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 12 ? 1.4 : mm === 2 ? 0.7 : 1;
      return Math.round(1100 * season);
    });
    const partialCurrent = 999_999;
    series[series.length - 1] = partialCurrent;
    const now = new Date(2026, 9, 6); // 2026-10-06
    const pre = preprocessForecastSeries(series, periods, false, now);
    assert.equal(pre.periods[pre.periods.length - 1], '2026-09');
    assert.notEqual(pre.series[pre.series.length - 1], partialCurrent);

    const panel = trendSeasonalForecast(series, periods, 3, false, now);
    assert.equal(panel.trainingEndLabel, '2026-09');
    assert.equal(panel.fc[0]!.ym, '2026-10');
    assert.ok(panel.anchor > 0 && panel.anchor < partialCurrent / 6);
  });

  it('keeps a repeated November and December lift at full strength', () => {
    const periods = months(2024, 1, 24);
    const series = periods.map((p, i) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 11 ? 1.23 : mm === 12 ? 1.3 : mm === 4 ? 0.82 : 1;
      return Math.round((180_000 + i * 4_000) * season);
    });
    const inherited = dashboardInheritedSeasonality(series, periods, new Date(2026, 0, 15));
    assert.ok(inherited);
    assert.ok(
      (inherited.sIdx[11] ?? 1) > 1.15,
      `expected full November factor, got ${inherited.sIdx[11]}`,
    );
    assert.ok(
      (inherited.sIdx[12] ?? 1) > 1.15,
      `expected full December factor, got ${inherited.sIdx[12]}`,
    );
  });

  it('still shrinks a two-year month when the two years disagree', () => {
    const periods = months(2024, 1, 24);
    const build = (nov: (year: number) => number) =>
      periods.map((p, i) => {
        const year = +p.split('-')[0]!;
        const mm = +p.split('-')[1]!;
        const season = mm === 11 ? nov(year) : 1;
        return Math.round((180_000 + i * 4_000) * season);
      });
    const steady = dashboardInheritedSeasonality(
      build(() => 1.4),
      periods,
      new Date(2026, 0, 15),
    );
    const jumpy = dashboardInheritedSeasonality(
      build((year) => (year === 2024 ? 1.75 : 1.05)),
      periods,
      new Date(2026, 0, 15),
    );
    assert.ok(steady && jumpy);
    const steadyNov = steady.sIdx[11] ?? 1;
    const jumpyNov = jumpy.sIdx[11] ?? 1;
    assert.ok(
      jumpyNov < steadyNov,
      `expected the disagreeing November (${jumpyNov}) to stay below the stable one (${steadyNov})`,
    );
  });

  it('clips dashboard seasonality to 0.7–1.3', () => {
    assert.equal(clipDashboardSeasonality(1.64), 1.3);
    assert.equal(clipDashboardSeasonality(0.55), 0.7);
    assert.equal(clipDashboardSeasonality(1.05), 1.05);
    assert.equal(clipDashboardSeasonality(1.15), 1.15);
    assert.equal(clipDashboardSeasonality(0.85), 0.85);
  });

  it('keeps forecast above flat anchor for sustained monthly growth', () => {
    const periods = months(2024, 1, 24);
    const series = periods.map((_, i) => Math.round(140_000 + i * 7_500));
    const panel = trendSeasonalForecast(series, periods, 12, false);
    assert.ok(panel.fc.length === 12);
    const lastFc = panel.fc[panel.fc.length - 1]!.val;
    assert.ok(
      lastFc > panel.anchor * 1.2,
      `expected late horizon above anchor, got fc=${lastFc} anchor=${panel.anchor}`,
    );
    const midIdx = 5;
    assert.ok(
      panel.fc[midIdx]!.val < panel.fc[midIdx + 1]!.val ||
        panel.fc[midIdx]!.val < panel.fc[panel.fc.length - 1]!.val,
      'forecast should trend up with series slope',
    );
  });

  it('reduces month-to-month swing versus unbounded seasonal extrapolation', () => {
    const periods = months(2024, 9, 24);
    const series = periods.map((p) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 12 ? 1.8 : mm === 2 ? 0.55 : 1;
      return Math.round(980 * season);
    });
    const panel = trendSeasonalForecast(series, periods, 6, false);
    const mom = maxForecastMomPct(panel.fc, series[series.length - 1]!);
    assert.ok(mom != null && mom < 35, `expected swing under 35%, got ${mom}%`);
    const hi = Math.max(...panel.fc.map((x) => x.val));
    const lo = Math.min(...panel.fc.map((x) => x.val));
    assert.ok(hi / lo < 2.2, `expected hi/lo ratio < 2.2, got ${(hi / lo).toFixed(2)}`);
  });

  it('keeps a short strong trend off the flat average', () => {
    const periods = months(2025, 1, 10);
    const series = periods.map((p, i) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 12 ? 1.5 : mm === 6 ? 0.7 : 1;
      return Math.round((800 + i * 80) * season);
    });
    const panel = trendSeasonalForecast(series, periods, 6, false, new Date(2026, 0, 15));
    assert.notEqual(panel.path, 'avg');
    const uniq = new Set(panel.fc.map((x) => x.val));
    assert.ok(uniq.size > 1, `expected a non-flat short-history forecast, got ${[...uniq]}`);
  });

  it('borrows full-cube seasonality onto a flat local level and shrinks when history is short', () => {
    const periods = months(2026, 5, 6);
    const series = periods.map(() => 53_129);
    const inherited = dashboardInheritedSeasonality(
      months(2024, 1, 28).map((p, i) => {
        const mm = +p.split('-')[1]!;
        const season = mm === 11 ? 1.2 : mm === 4 ? 0.8 : 1;
        return Math.round((200_000 + i * 1_000) * season);
      }),
      months(2024, 1, 28),
      new Date(2026, 10, 30),
    );
    assert.ok(inherited, 'expected inherited seasonality from the long series');
    const panel = trendSeasonalForecast(
      series,
      periods,
      6,
      false,
      new Date(2026, 10, 30),
      inherited,
    );
    assert.equal(panel.seasonalitySource, 'inherited');
    assert.ok(panel.seasonalityWeight < 1);
    assert.ok(panel.fc.every((p) => p.val > 40_000 && p.val < 70_000));
    const uniq = new Set(panel.fc.map((x) => x.val));
    assert.ok(uniq.size > 1, `expected borrowed seasonality to vary months, got ${[...uniq]}`);
    const basis = trendSeasonalRowBasis(panel, panel.fc[0]!.ym, false);
    assert.match(basis, /全量季节因子/);
    assert.match(basis, /已向 1 收缩/);
    assert.match(basis, /53129/);
  });

  it('keeps its own seasonality when the local series is long enough', () => {
    const periods = months(2024, 1, 24);
    const series = periods.map((p, i) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 12 ? 1.4 : mm === 8 ? 0.85 : 1;
      return Math.round((100 + i * 3) * season);
    });
    const inherited = {
      sIdx: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, i === 0 ? 1.15 : 0.85])),
      peakM: 1,
      troughM: 2,
      strength: 0.3,
      monthsUsed: 36,
    };
    const panel = trendSeasonalForecast(series, periods, 5, false, new Date(2026, 0, 15), inherited);
    assert.equal(panel.seasonalitySource, 'own');
    assert.equal(panel.path, 'seasonal');
    const vals = new Set(panel.fc.map((x) => x.val));
    assert.ok(vals.size > 1);
  });

  it('fills the open November with Sunday and Cyber Monday, and removes that spike from December', () => {
    assert.equal(thanksgivingYmd(2026), '2026-11-26');
    assert.equal(thanksgivingYmd(2025), '2025-11-27');
    const daily = Array.from({ length: 28 }, (_, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      qty: 10_000,
    }));
    for (let day = 19; day <= 25; day++) {
      daily[day - 1]!.qty = 11_000;
    }
    const actual = daily.reduce((s, d) => s + d.qty, 0);
    const projected = projectRemainingPromoDays({
      asOf: '2026-11-28',
      actualToDate: actual,
      daily,
    });
    assert.ok(projected);
    assert.equal(projected.days.map((d) => d.date).join(','), '2026-11-29,2026-11-30');
    assert.equal(projected.days[0]!.kind, 'promoWeekend');
    assert.equal(projected.days[1]!.kind, 'cyberMonday');
    assert.equal(projected.days[1]!.qty, Math.round(11_000 * 2.15));
    assert.ok(projected.total > actual);
    assert.ok(projected.cyberMondayExtra > 0);

    const periods = [...months(2024, 1, 34), '2026-11'];
    const series = periods.map((p, i) => (p === '2026-11' ? actual : 100_000 + i * 4_000));
    const panel = trendSeasonalForecast(
      series,
      periods,
      12,
      false,
      new Date(2026, 10, 30),
      null,
      { asOf: '2026-11-28', daily },
    );
    const nov = panel.fc.find((p) => p.ym === '2026-11');
    const dec = panel.fc.find((p) => p.ym === '2026-12');
    assert.equal(nov?.val, projected.total);
    assert.ok(dec);
    const novBasis = trendSeasonalRowBasis(panel, '2026-11', false);
    const decBasis = trendSeasonalRowBasis(panel, '2026-12', false);
    assert.match(novBasis, /趋势外推/);
    assert.doesNotMatch(novBasis, /已售|周末|网一/);
    assert.doesNotMatch(decBasis, /扣回|网一/);
  });

  it('keeps a one-step forecast for a month after it closes, instead of copying the actual', () => {
    const periods = months(2024, 1, 35);
    assert.equal(periods[periods.length - 1], '2026-11');
    const series = periods.map((p, i) => {
      const mm = +p.split('-')[1]!;
      const season = mm === 11 ? 1.15 : mm === 12 ? 1.25 : 1;
      return p === '2026-11' ? 120_000 : Math.round((180_000 + i * 3_000) * season);
    });
    const now = new Date(2026, 11, 1);
    const backcast = recentOneStepForecasts(series, periods, false, now, null, 1);
    assert.equal(backcast.length, 1);
    assert.equal(backcast[0]!.ym, '2026-11');
    assert.ok(
      Math.abs(backcast[0]!.val - 120_000) > 20_000,
      `expected November forecast to stay off the actual, got ${backcast[0]!.val}`,
    );

    const future = trendSeasonalForecast(series, periods, 2, false, now);
    const rows = buildForecastChartRows({
      periods,
      series,
      future: future.fc,
      backcast,
    });
    const nov = rows.find((row) => row.period === '2026-11');
    assert.equal(nov?.actual, 120_000);
    assert.equal(nov?.forecast, backcast[0]!.val);
    assert.notEqual(nov?.forecast, nov?.actual);
    assert.equal(rows.filter((row) => row.period === '2026-12').length, 1);
  });

  it('backcasts a closed month when the previous calendar month is missing', () => {
    const periods = [...months(2024, 1, 33), '2026-11'];
    assert.equal(periods[periods.length - 2], '2026-09');
    assert.equal(periods[periods.length - 1], '2026-11');
    const series = periods.map((p, i) => (p === '2026-11' ? 120_000 : Math.round(180_000 + i * 3_000)));
    const backcast = recentOneStepForecasts(series, periods, false, new Date(2026, 11, 1), null, 3);
    const nov = backcast.find((point) => point.ym === '2026-11');
    assert.ok(nov, `expected November in ${backcast.map((point) => point.ym).join(',')}`);
    assert.ok(
      Math.abs(nov.val - 120_000) > 20_000,
      `expected November forecast to stay off the actual, got ${nov.val}`,
    );
  });

  it('does not backcast a month that is still open', () => {
    const periods = months(2024, 1, 35);
    const series = periods.map((_, i) => 100_000 + i * 1_000);
    const backcast = recentOneStepForecasts(series, periods, false, new Date(2026, 10, 20), null, 3);
    assert.deepEqual(
      backcast.map((point) => point.ym),
      ['2026-08', '2026-09', '2026-10'],
    );
  });
});
