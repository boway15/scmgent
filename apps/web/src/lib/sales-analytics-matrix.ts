import {
  nextPeriodLabel,
  trendSeasonalForecast,
  trendSeasonalModelLabel,
  trendSeasonalModelReason,
  fitConfidenceFromR2,
  type FitConfidence,
} from './sales-analytics-forecast.js';
import { momPct, sumSeries, yoyPct } from './sales-analytics-metrics.js';
import type {
  DashboardInheritedSeasonality,
  ForecastPoint,
  SalesAnalyticsEntity,
  SalesAnalyticsGranularity,
} from './sales-analytics-types.js';

export type MatrixMode = 'b' | 's' | 'sb' | 'sc' | 'sp' | 'bc' | 'bp';

export type MatrixDimKey = 's' | 'b' | 'c' | 'p';

export const MATRIX_DIMS: Record<MatrixMode, MatrixDimKey[]> = {
  b: ['b'],
  s: ['s'],
  sb: ['s', 'b'],
  sc: ['s', 'c'],
  sp: ['s', 'p'],
  bc: ['b', 'c'],
  bp: ['b', 'p'],
};

export const MATRIX_MODE_OPTIONS: Array<{ value: MatrixMode; label: string }> = [
  { value: 'b', label: '组别' },
  { value: 's', label: '站点' },
  { value: 'sb', label: '站点 × 组别' },
  { value: 'sc', label: '站点 × 品类' },
  { value: 'sp', label: '站点 × 平台' },
  { value: 'bc', label: '组别 × 品类' },
  { value: 'bp', label: '组别 × 平台' },
];

export const DIM_NAME: Record<MatrixDimKey, string> = {
  s: '站点',
  b: '组别',
  c: '品类',
  p: '平台',
};

export type MatrixRow = {
  key: string;
  hist: number[];
  cum: number;
  mom: number | null;
  yoy: number | null;
  peak: { period: string; qty: number };
  trough: { period: string; qty: number };
  modelLabel: string;
  reason: string;
  r2: number;
  confidence: FitConfidence;
  fc: ForecastPoint[];
  series: number[];
};

/** 预测列已经覆盖的月份不再作为历史列重复出现。 */
export function historyColumnsBesideForecast(
  histPeriods: string[],
  forecastMonths: string[],
): number[] {
  const forecast = new Set(forecastMonths);
  const indexes: number[] = [];
  histPeriods.forEach((period, index) => {
    if (!forecast.has(period)) indexes.push(index);
  });
  return indexes;
}

/**
 * 各组预测按当月占比分摊，使该列合计等于底部预估。
 * 某月各组都没有预测时，改按区间累计占比。
 */
export function reconcileMatrixForecasts(rows: MatrixRow[], totalFc: ForecastPoint[]): MatrixRow[] {
  if (!rows.length || !totalFc.length) return rows;
  const allocated = totalFc.map((point) => {
    const raws = rows.map((row) => row.fc.find((item) => item.ym === point.ym)?.val ?? 0);
    const fallback = rows.map((row) => Math.max(0, row.cum));
    return allocateToTarget(raws, fallback, Math.round(point.val));
  });
  return rows.map((row, rowIndex) => ({
    ...row,
    fc: totalFc.map((point, monthIndex) => ({
      ym: point.ym,
      val: allocated[monthIndex]?.[rowIndex] ?? 0,
    })),
  }));
}

function allocateToTarget(raws: number[], fallback: number[], target: number): number[] {
  if (target <= 0) return raws.map(() => 0);
  const rawSum = raws.reduce((sum, value) => sum + value, 0);
  const weights = rawSum > 0 ? raws : fallback;
  const weightSum = weights.reduce((sum, value) => sum + value, 0);
  if (weightSum <= 0) {
    return raws.map((_, index) => (index === 0 ? target : 0));
  }
  const exact = weights.map((weight) => (weight / weightSum) * target);
  const floors = exact.map((value) => Math.floor(value));
  let remain = target - floors.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, frac: value - (floors[index] ?? 0) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const item of order) {
    if (remain <= 0) break;
    floors[item.index] = (floors[item.index] ?? 0) + 1;
    remain -= 1;
  }
  return floors;
}

export function breakdownKey(e: SalesAnalyticsEntity, dims: MatrixDimKey[]): string {
  return dims.map((d) => e[d]).join(' / ');
}

export function downloadMatrixCsv(filename: string, headers: string[], rows: string[][]) {
  const lines = [headers, ...rows].map((r) =>
    r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','),
  );
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function buildMatrixRows(args: {
  entities: SalesAnalyticsEntity[];
  mode: MatrixMode;
  periods: string[];
  gran: SalesAnalyticsGranularity;
  rangeStart: number;
  rangeEnd: number;
  horizon: number;
  inherited?: DashboardInheritedSeasonality | null;
  openMonth?: { asOf: string; daily: Array<{ date: string; qty: number }> } | null;
}): MatrixRow[] {
  const { entities, mode, periods, gran, rangeStart, rangeEnd, horizon, inherited, openMonth } = args;
  const dims = MATRIX_DIMS[mode];
  const isWeek = gran === 'week';
  const groups = new Map<string, SalesAnalyticsEntity[]>();
  for (const e of entities) {
    const k = breakdownKey(e, dims);
    const list = groups.get(k);
    if (list) list.push(e);
    else groups.set(k, [e]);
  }

  const lastLbl = periods[periods.length - 1] ?? '';
  const windowPeriods = periods.slice(rangeStart, rangeEnd + 1);

  const rows: MatrixRow[] = [];
  for (const [key, es] of groups) {
    const series = sumSeries(es, gran);
    const hist = series.slice(rangeStart, rangeEnd + 1);
    let peakI = 0;
    let peakV = -Infinity;
    let troughI = 0;
    let troughV = Infinity;
    hist.forEach((x, i) => {
      if (x > peakV) {
        peakV = x;
        peakI = i;
      }
      if (x < troughV) {
        troughV = x;
        troughI = i;
      }
    });

    // Same path as ForecastPanel: always trend × monthly seasonal (weeks: linear only).
    let fc: ForecastPoint[];
    let modelLabel: string;
    let reason: string;
    let r2 = 0;
    let confidence: FitConfidence = '偏低';

    if (series.length >= 2 && lastLbl) {
      const panel = trendSeasonalForecast(
        series,
        periods,
        horizon,
        isWeek,
        new Date(),
        inherited,
        openMonth,
      );
      fc = panel.fc;
      r2 = panel.r2;
      confidence = fitConfidenceFromR2(panel.r2);
      modelLabel = trendSeasonalModelLabel(isWeek, panel.r2, panel.path);
      reason = trendSeasonalModelReason(panel, isWeek, series.length);
    } else {
      fc = Array.from({ length: horizon }, (_, i) => ({
        ym: nextPeriodLabel(lastLbl, i + 1, isWeek),
        val: 0,
      }));
      modelLabel = isWeek ? '线性趋势' : '趋势+季节';
      reason = '历史期不足，无法拟合趋势；预测置 0。看板粗估，非系统发布预测。';
    }

    rows.push({
      key,
      hist,
      cum: hist.reduce((a, b) => a + b, 0),
      mom: momPct(series, rangeEnd),
      yoy: yoyPct(series, periods, rangeEnd),
      peak: { period: windowPeriods[peakI] ?? '—', qty: Number.isFinite(peakV) ? peakV : 0 },
      trough: {
        period: windowPeriods[troughI] ?? '—',
        qty: Number.isFinite(troughV) ? troughV : 0,
      },
      modelLabel,
      reason,
      r2,
      confidence,
      fc,
      series,
    });
  }

  return rows.sort((a, b) => b.cum - a.cum);
}
