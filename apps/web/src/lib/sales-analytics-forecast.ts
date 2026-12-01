import type {
  ChosenModel,
  DashboardInheritedSeasonality,
  ForecastModelType,
  ForecastPoint,
  LinearFit,
  SeasonalParams,
} from './sales-analytics-types.js';

export const MODEL_NAME: Record<ForecastModelType, string> = {
  trend: '线性趋势',
  seasonal: '趋势+季节',
  avg: '移动平均',
  naive: '朴素法',
};

/** 看板粗估的月度季节限幅。宽于发布版预测的 0.85–1.15，避免旺季、淡季被压成同一条边界。 */
export const DASHBOARD_SEASONALITY_CLIP_MIN = 0.7;
export const DASHBOARD_SEASONALITY_CLIP_MAX = 1.3;

export function dashboardSeasonalityClipLabel(): string {
  return `${DASHBOARD_SEASONALITY_CLIP_MIN}–${DASHBOARD_SEASONALITY_CLIP_MAX}`;
}
export const DASHBOARD_MIN_MONTHS_FOR_SEASONAL = 24;

export type DashboardForecastPath = 'seasonal' | 'trend' | 'avg' | 'naive';

export type TrendSeasonalForecastResult = {
  path: DashboardForecastPath;
  a: number;
  b: number;
  r2: number;
  sIdx: Record<number, number>;
  peakM: number;
  troughM: number;
  last: number;
  anchor: number;
  avgWindow?: number;
  /** 参与拟合的最后一期标签（月度为上月末，不含当月） */
  trainingEndLabel: string;
  /** own：本序列季节；inherited：全量季节（可能已向 1 收缩）；none：未乘季节 */
  seasonalitySource: 'own' | 'inherited' | 'none';
  /** 1 表示原样使用因子；小于 1 表示向 1 收缩的权重 */
  seasonalityWeight: number;
  /** 未结束月份按已售 + 剩余节日日预估回填；没有则为空 */
  openMonthDetail?: OpenMonthProjection | null;
  fc: ForecastPoint[];
};

function nextWeekLabel(lastLbl: string, k: number): string {
  const m = /^(\d{4})-W(\d{1,2})$/.exec(lastLbl);
  if (!m) return lastLbl;
  let yr = +m[1]!;
  let wk = +m[2]! + k;
  while (wk > 52) {
    wk -= 52;
    yr++;
  }
  return `${yr}-W${String(wk).padStart(2, '0')}`;
}

/** 两期标签相距几步。月序列缺一个月时，11 月相对 9 月是 2，不是 1。 */
export function stepsUntil(from: string, to: string, isWeek: boolean): number | null {
  if (isWeek || /^(\d{4})-W(\d{1,2})$/.test(from)) {
    const a = /^(\d{4})-W(\d{1,2})$/.exec(from);
    const b = /^(\d{4})-W(\d{1,2})$/.exec(to);
    if (!a || !b) return null;
    return (+b[1]! - +a[1]!) * 52 + (+b[2]! - +a[2]!);
  }
  const [y1, m1] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  if (!y1 || !m1 || !y2 || !m2) return null;
  return (y2 - y1) * 12 + (m2 - m1);
}

export function nextPeriodLabel(label: string, k: number, isWeek: boolean): string {
  if (isWeek || /^(\d{4})-W(\d{1,2})$/.test(label)) return nextWeekLabel(label, k);
  const [y, m] = label.split('-').map(Number);
  let yy = y ?? 0;
  let mm = (m ?? 0) + k;
  while (mm > 12) {
    mm -= 12;
    yy++;
  }
  return `${yy}-${String(mm).padStart(2, '0')}`;
}

function fitLinear(v: number[]): LinearFit {
  const n = v.length;
  const xs = Array.from({ length: n }, (_, i) => i);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = v.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (v[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  const b = den ? num / den : 0;
  const a = my - b * mx;
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const pr = a + b * xs[i]!;
    ssRes += (v[i]! - pr) ** 2;
    ssTot += (v[i]! - my) ** 2;
  }
  const r2 = ssTot ? 1 - ssRes / ssTot : 0;
  return { n, a, b, r2, my };
}

/** 两年倍数相差在此以内，且同向偏离 1，视为稳定季节（如 11/12 月活动），用满幅。 */
const TWO_YEAR_SEASON_AGREEMENT = 1.15;

/** 黑五与网一之间的周末，相对节前一周。取 2025 周日、2026 周六的观察值。 */
export const PROMO_WEEKEND_UPLIFT = 1.38;
/** 网一相对节前一周。2025-12-01 约为节前一周的 2.15 倍。 */
export const CYBER_MONDAY_UPLIFT = 2.15;
export const BLACK_FRIDAY_UPLIFT = 2.5;
export const THANKSGIVING_UPLIFT = 1.2;

export type OpenMonthDay = { date: string; qty: number };
export type RetailDayKind = 'normal' | 'thanksgiving' | 'blackFriday' | 'promoWeekend' | 'cyberMonday';
export type OpenMonthProjection = {
  month: string;
  asOf: string;
  actualToDate: number;
  baselineDaily: number;
  days: Array<{ date: string; qty: number; kind: RetailDayKind }>;
  /** 已售 + 剩余日期。 */
  total: number;
  /** 网一高出普通日的部分。今年落在 11 月时，从 12 月预测里扣回，避免两年历史把网一算进 12 月。 */
  cyberMondayExtra: number;
};

function parseUtcYmd(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

function formatUtcYmd(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

function addUtcDays(ymd: string, days: number): string {
  const dt = parseUtcYmd(ymd);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUtcYmd(dt);
}

/** 美国感恩节：11 月第四个周四。网一是其后的周一。 */
export function thanksgivingYmd(year: number): string {
  const first = new Date(Date.UTC(year, 10, 1));
  const offset = (4 - first.getUTCDay() + 7) % 7;
  return formatUtcYmd(new Date(Date.UTC(year, 10, 1 + offset + 21)));
}

export function retailDayKind(ymd: string): RetailDayKind {
  const year = Number(ymd.slice(0, 4));
  if (!Number.isFinite(year)) return 'normal';
  const tg = thanksgivingYmd(year);
  if (ymd === tg) return 'thanksgiving';
  if (ymd === addUtcDays(tg, 1)) return 'blackFriday';
  if (ymd === addUtcDays(tg, 2) || ymd === addUtcDays(tg, 3)) return 'promoWeekend';
  if (ymd === addUtcDays(tg, 4)) return 'cyberMonday';
  return 'normal';
}

function upliftForKind(kind: RetailDayKind): number {
  if (kind === 'cyberMonday') return CYBER_MONDAY_UPLIFT;
  if (kind === 'promoWeekend') return PROMO_WEEKEND_UPLIFT;
  if (kind === 'blackFriday') return BLACK_FRIDAY_UPLIFT;
  if (kind === 'thanksgiving') return THANKSGIVING_UPLIFT;
  return 1;
}

function monthEndYmd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y ?? 1970, m ?? 1, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, '0')}`;
}

/**
 * 未结束的月份：已售保持不动，只补 asOf 之后的日期。
 * 节前 7 天的日均作底，周末和网一按历史倍数放大。筛选后的序列按已售占比缩放。
 */
export function projectRemainingPromoDays(input: {
  asOf: string;
  actualToDate: number;
  daily: OpenMonthDay[];
}): OpenMonthProjection | null {
  const month = input.asOf.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month) || input.actualToDate <= 0) return null;
  const inMonth = input.daily.filter((d) => d.date.slice(0, 7) === month && d.date <= input.asOf);
  const dailySum = inMonth.reduce((s, d) => s + d.qty, 0);
  if (dailySum <= 0) return null;
  const scale = input.actualToDate / dailySum;
  const year = Number(month.slice(0, 4));
  const tg = thanksgivingYmd(year);
  const windowStart = addUtcDays(tg, -7);
  const windowEnd = addUtcDays(tg, -1);
  const baselinePool = inMonth.filter((d) => d.date >= windowStart && d.date <= windowEnd && d.qty > 0);
  const pool = baselinePool.length >= 3
    ? baselinePool
    : inMonth.filter((d) => d.qty > 0 && retailDayKind(d.date) === 'normal');
  if (pool.length === 0) return null;
  const baselineDaily = pool.reduce((s, d) => s + d.qty, 0) / pool.length;
  if (baselineDaily <= 0) return null;

  const end = monthEndYmd(month);
  const days: OpenMonthProjection['days'] = [];
  let cyberMondayExtra = 0;
  for (let date = addUtcDays(input.asOf, 1); date <= end; date = addUtcDays(date, 1)) {
    const kind = retailDayKind(date);
    const qty = Math.max(0, Math.round(baselineDaily * upliftForKind(kind) * scale));
    days.push({ date, qty, kind });
    if (kind === 'cyberMonday') {
      cyberMondayExtra += Math.max(0, qty - Math.round(baselineDaily * scale));
    }
  }
  const added = days.reduce((s, d) => s + d.qty, 0);
  return {
    month,
    asOf: input.asOf,
    actualToDate: input.actualToDate,
    baselineDaily: baselineDaily * scale,
    days,
    total: input.actualToDate + added,
    cyberMondayExtra,
  };
}

function seasonalShrinkWeight(samples: number[]): number {
  if (samples.length >= 3) return 1;
  if (samples.length === 2) {
    const a = samples[0]!;
    const b = samples[1]!;
    if (a > 0 && b > 0 && (a - 1) * (b - 1) > 0) {
      const hi = Math.max(a, b);
      const lo = Math.min(a, b);
      if (hi / lo <= TWO_YEAR_SEASON_AGREEMENT) return 1;
    }
    return 0.65;
  }
  return 0.35;
}

export function clipDashboardSeasonality(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  return Math.max(
    DASHBOARD_SEASONALITY_CLIP_MIN,
    Math.min(DASHBOARD_SEASONALITY_CLIP_MAX, raw),
  );
}

function seasonalFactors(v: number[], fit: LinearFit, periods: string[]): SeasonalParams {
  const sIdx: Record<number, number> = {};
  let peakM = 1;
  let troughM = 1;
  const season: Record<number, number[]> = {};
  for (let i = 0; i < v.length; i++) {
    const mm = +(periods[i] ?? '').split('-')[1]!;
    if (!mm) continue;
    const trend = fit.a + fit.b * i;
    if (trend > 0) (season[mm] ??= []).push(v[i]! / trend);
  }
  let ssum = 0;
  let scnt = 0;
  for (let m = 1; m <= 12; m++) {
    const arr = season[m];
    if (arr?.length) {
      const avg = arr.reduce((x, y) => x + y, 0) / arr.length;
      sIdx[m] = avg;
      ssum += avg;
      scnt++;
    } else {
      sIdx[m] = 1;
    }
  }
  const mean = scnt ? ssum / scnt : 1;
  for (let m = 1; m <= 12; m++) sIdx[m]! /= mean;
  for (let m = 1; m <= 12; m++) {
    if (sIdx[m]! > sIdx[peakM]!) peakM = m;
    if (sIdx[m]! < sIdx[troughM]!) troughM = m;
  }
  let smax = sIdx[1]!;
  let smin = sIdx[1]!;
  for (let m = 1; m <= 12; m++) {
    if (sIdx[m]! > smax) smax = sIdx[m]!;
    if (sIdx[m]! < smin) smin = sIdx[m]!;
  }
  return { sIdx, peakM, troughM, strength: mean ? (smax - smin) / mean : 0 };
}

/** 季节因子：按样本数向 1 收缩，并限幅到看板区间 */
function seasonalFactorsRobust(
  v: number[],
  fit: LinearFit,
  periods: string[],
): SeasonalParams {
  const season: Record<number, number[]> = {};
  for (let i = 0; i < v.length; i++) {
    const mm = +(periods[i] ?? '').split('-')[1]!;
    if (!mm) continue;
    const trend = fit.a + fit.b * i;
    if (trend > 0) (season[mm] ??= []).push(v[i]! / trend);
  }

  const rawIdx: Record<number, number> = {};
  let ssum = 0;
  let scnt = 0;
  for (let m = 1; m <= 12; m++) {
    const arr = season[m];
    if (arr?.length) {
      const avg = arr.reduce((x, y) => x + y, 0) / arr.length;
      rawIdx[m] = avg;
      ssum += avg;
      scnt++;
    } else {
      rawIdx[m] = 1;
    }
  }
  const mean = scnt ? ssum / scnt : 1;

  const sIdx: Record<number, number> = {};
  for (let m = 1; m <= 12; m++) {
    const normalized = mean ? rawIdx[m]! / mean : 1;
    const shrunk = 1 + (normalized - 1) * seasonalShrinkWeight(season[m] ?? []);
    sIdx[m] = clipDashboardSeasonality(shrunk);
  }

  let peakM = 1;
  let troughM = 1;
  for (let m = 1; m <= 12; m++) {
    if (sIdx[m]! > sIdx[peakM]!) peakM = m;
    if (sIdx[m]! < sIdx[troughM]!) troughM = m;
  }
  const smax = Math.max(...Object.values(sIdx));
  const smin = Math.min(...Object.values(sIdx));
  return { sIdx, peakM, troughM, strength: smax - smin };
}

function trimLeadingZeros(
  series: number[],
  periods: string[],
): { series: number[]; periods: string[] } {
  let start = 0;
  while (start < series.length && (series[start] ?? 0) <= 0) start++;
  if (start >= series.length) return { series: [], periods: [] };
  return { series: series.slice(start), periods: periods.slice(start) };
}

function isCurrentMonthPeriod(period: string, now: Date): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) return false;
  return +m[1]! === now.getFullYear() && +m[2]! === now.getMonth() + 1;
}

/** 月度：末期为当月时剔除，拟合与锚定仅用到上月末；首条预测为当月。 */
function excludeTrailingCurrentMonth(
  series: number[],
  periods: string[],
  isWeek: boolean,
  now: Date,
): { series: number[]; periods: string[] } {
  if (isWeek || series.length === 0) return { series, periods };
  const lastPeriod = periods[periods.length - 1];
  if (!lastPeriod || !isCurrentMonthPeriod(lastPeriod, now)) return { series, periods };
  return {
    series: series.slice(0, -1),
    periods: periods.slice(0, -1),
  };
}

export function preprocessForecastSeries(
  series: number[],
  periods: string[],
  isWeek: boolean,
  now: Date = new Date(),
): { series: number[]; periods: string[] } {
  const trimmed = trimLeadingZeros(series, periods);
  if (trimmed.series.length === 0) return trimmed;
  return excludeTrailingCurrentMonth(trimmed.series, trimmed.periods, isWeek, now);
}

function computeAnchor(v: number[], isWeek: boolean): number {
  const W = isWeek ? Math.min(8, v.length) : Math.min(6, v.length);
  if (W <= 0) return 0;
  const tail = v.slice(-W);
  return tail.reduce((a, b) => a + b, 0) / W;
}

function dampedTrendFactor(b: number, anchor: number, k: number, isWeek: boolean): number {
  if (anchor <= 0) return 1;
  const trendRel = b / anchor;
  const halfLife = isWeek ? 16 : 8;
  /** 双曲衰减：远期仍保留斜率，避免月度 8 期后完全贴死在锚定水平 */
  const decay = 1 / (1 + k / halfLife);
  const raw = 1 + trendRel * k * decay;
  return Math.max(0.7, Math.min(1.45, raw));
}

/** 上升趋势取 max(线性外推, 锚定衰减)；下降取 min，弱趋势仍以锚定为主 */
function computeForecastBaseLevel(
  fit: LinearFit,
  n: number,
  k: number,
  anchor: number,
  isWeek: boolean,
): number {
  const linear = fit.a + fit.b * (n - 1 + k);
  const damped = anchor * dampedTrendFactor(fit.b, anchor, k, isWeek);
  if (fit.r2 < 0.35) return damped;
  if (fit.b > 0) return Math.max(damped, Math.max(0, linear));
  if (fit.b < 0) return Math.min(damped, Math.max(0, linear));
  return damped;
}

function forecastMonth(lastLbl: string, k: number): number {
  let mm = +(lastLbl.split('-')[1] ?? 1) + k;
  while (mm > 12) mm -= 12;
  return mm;
}

function emptyForecastResult(last: number): TrendSeasonalForecastResult {
  const sIdx: Record<number, number> = {};
  for (let m = 1; m <= 12; m++) sIdx[m] = 1;
  return {
    path: 'naive',
    a: 0,
    b: 0,
    r2: 0,
    sIdx,
    peakM: 1,
    troughM: 1,
    last,
    anchor: last,
    trainingEndLabel: '',
    seasonalitySource: 'none',
    seasonalityWeight: 0,
    fc: [],
  };
}

function factorAt(sIdx: Record<number, number> | undefined, month: number): number {
  if (!sIdx) return 1;
  const rec = sIdx as Record<string, number>;
  const raw = rec[month] ?? rec[String(month)];
  return Number.isFinite(raw) ? raw : 1;
}

function shrinkSeasonality(
  sIdx: Record<number, number>,
  weight: number,
): { sIdx: Record<number, number>; peakM: number; troughM: number } {
  const next: Record<number, number> = {};
  for (let m = 1; m <= 12; m++) {
    const raw = factorAt(sIdx, m);
    next[m] = clipDashboardSeasonality(1 + (raw - 1) * weight);
  }
  let peakM = 1;
  let troughM = 1;
  for (let m = 1; m <= 12; m++) {
    if (next[m]! > next[peakM]!) peakM = m;
    if (next[m]! < next[troughM]!) troughM = m;
  }
  return { sIdx: next, peakM, troughM };
}

/**
 * 全量月度季节因子。历史不足 24 个月或季节强度不够时返回 null，调用方不要借用。
 * 在按项目组裁剪之前对合计序列调用。
 */
export function dashboardInheritedSeasonality(
  series: number[],
  periods: string[],
  now: Date = new Date(),
): DashboardInheritedSeasonality | null {
  const { series: clean, periods: cleanPeriods } = preprocessForecastSeries(
    series,
    periods,
    false,
    now,
  );
  if (clean.length < DASHBOARD_MIN_MONTHS_FOR_SEASONAL || !cleanPeriods[0]) return null;
  const fit = fitLinear(clean);
  const sf = seasonalFactorsRobust(clean, fit, cleanPeriods);
  if (sf.strength <= 0.05) return null;
  return {
    sIdx: sf.sIdx,
    peakM: sf.peakM,
    troughM: sf.troughM,
    strength: sf.strength,
    monthsUsed: clean.length,
  };
}

/**
 * Auto-select lightweight forecast model.
 * Month: r2>=0.55 && trendRel>0.02 → trend/seasonal; r2>=0.35 → avg; else naive.
 * Week: no seasonal; slightly looser trend/avg thresholds (prototype).
 * Pass `periods` (month labels) to allow seasonal selection.
 */
export function chooseModel(v: number[], isWeek: boolean, periods?: string[]): ChosenModel {
  const fit = fitLinear(v);
  const meanV = fit.my || 1;
  const trendRel = Math.abs(fit.b) / meanV;
  const last = v[v.length - 1] ?? 0;
  let type: ForecastModelType;
  let params: ChosenModel['params'] = {};

  if (isWeek) {
    const W = Math.min(8, v.length);
    const tail = v.slice(-W);
    const base = tail.reduce((a, b) => a + b, 0) / tail.length;
    if (fit.r2 >= 0.5 && trendRel > 0.015) type = 'trend';
    else if (fit.r2 >= 0.3) {
      type = 'avg';
      params = { W, base };
    } else type = 'naive';
  } else {
    if (fit.r2 >= 0.55 && trendRel > 0.02) {
      if (periods?.length) {
        const sf = seasonalFactors(v, fit, periods);
        if (sf.strength > 0.12) {
          type = 'seasonal';
          params = sf;
        } else type = 'trend';
      } else type = 'trend';
    } else if (fit.r2 >= 0.35) {
      const W = Math.min(6, v.length);
      const tail = v.slice(-W);
      const base = tail.reduce((a, b) => a + b, 0) / tail.length;
      type = 'avg';
      params = { W, base };
    } else type = 'naive';
  }

  return { type, fit, params, last };
}

export function modelForecast(
  m: ChosenModel,
  n: number,
  H: number,
  lastLbl: string,
  isWeek: boolean,
): ForecastPoint[] {
  const { type, fit, params, last } = m;
  const fc: ForecastPoint[] = [];
  if (type === 'trend' || type === 'seasonal') {
    for (let k = 1; k <= H; k++) {
      const t = n - 1 + k;
      let val = fit.a + fit.b * t;
      if (type === 'seasonal' && params.sIdx) {
        let mm = +lastLbl.split('-')[1]! + k;
        while (mm > 12) mm -= 12;
        val *= params.sIdx[mm] ?? 1;
      }
      if (val < 0) val = 0;
      fc.push({ ym: nextPeriodLabel(lastLbl, k, isWeek), val: Math.round(val) });
    }
  } else if (type === 'avg') {
    for (let k = 1; k <= H; k++) {
      fc.push({ ym: nextPeriodLabel(lastLbl, k, isWeek), val: Math.round(params.base ?? 0) });
    }
  } else {
    for (let k = 1; k <= H; k++) {
      fc.push({ ym: nextPeriodLabel(lastLbl, k, isWeek), val: Math.round(last) });
    }
  }
  return fc;
}

const MONTH_NAME = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
];

function signed(x: number): string {
  return `${x >= 0 ? '+' : ''}${x.toFixed(1)}`;
}

function fmtPieces(n: number): string {
  return Math.round(n).toLocaleString('zh-CN');
}

function flatFactors(): Record<number, number> {
  return Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, 1]));
}

/**
 * 看板统一粗估。
 * 水平取本序列：趋势够强走线性与锚定衰减的较优值；否则有斜率就只做衰减趋势，没有斜率就用近 6 期均值。
 * 季节：本序列满 24 个月且季节明显时用自己的因子；否则借用全量因子，并按历史长短向 1 收缩。
 */
export function trendSeasonalForecast(
  series: number[],
  periods: string[],
  horizon: number,
  isWeek: boolean,
  now: Date = new Date(),
  inherited?: DashboardInheritedSeasonality | null,
  openMonth?: { asOf: string; daily: OpenMonthDay[] } | null,
): TrendSeasonalForecastResult {
  if (series.length < 2 || !periods[periods.length - 1]) {
    const last = series[series.length - 1] ?? 0;
    return emptyForecastResult(last);
  }

  const { series: clean, periods: cleanPeriods } = preprocessForecastSeries(
    series,
    periods,
    isWeek,
    now,
  );
  const last = clean[clean.length - 1] ?? 0;
  const forecastBaseLbl = cleanPeriods[cleanPeriods.length - 1] ?? '';

  if (clean.length < 2 || !forecastBaseLbl) {
    const fcBase = forecastBaseLbl || periods[periods.length - 1] || '';
    return {
      ...emptyForecastResult(last),
      trainingEndLabel: forecastBaseLbl,
      fc: Array.from({ length: horizon }, (_, i) => ({
        ym: nextPeriodLabel(fcBase, i + 1, isWeek),
        val: 0,
      })),
    };
  }

  const fit = fitLinear(clean);
  const anchor = computeAnchor(clean, isWeek);
  const auto = chooseModel(clean, isWeek, cleanPeriods);
  const n = clean.length;
  const minAvgHistory = isWeek ? 8 : 6;
  const avgWindow = Math.min(minAvgHistory, n);
  const trendRel = Math.abs(fit.b) / (anchor || 1);
  const strongTrend =
    auto.type === 'trend' ||
    (auto.type === 'seasonal' && n >= DASHBOARD_MIN_MONTHS_FOR_SEASONAL);

  const ownSf = isWeek ? null : seasonalFactorsRobust(clean, fit, cleanPeriods);
  const useOwnSeasonal =
    !isWeek &&
    auto.type === 'seasonal' &&
    n >= DASHBOARD_MIN_MONTHS_FOR_SEASONAL &&
    (ownSf?.strength ?? 0) > 0.05;

  let sIdx = flatFactors();
  let peakM = 1;
  let troughM = 1;
  let seasonalitySource: TrendSeasonalForecastResult['seasonalitySource'] = 'none';
  let seasonalityWeight = 0;

  if (useOwnSeasonal && ownSf) {
    sIdx = ownSf.sIdx;
    peakM = ownSf.peakM;
    troughM = ownSf.troughM;
    seasonalitySource = 'own';
    seasonalityWeight = 1;
  } else if (!isWeek && inherited && inherited.strength > 0.05) {
    seasonalityWeight = Math.max(0, Math.min(1, n / DASHBOARD_MIN_MONTHS_FOR_SEASONAL));
    if (seasonalityWeight > 0) {
      const shrunk = shrinkSeasonality(inherited.sIdx, seasonalityWeight);
      sIdx = shrunk.sIdx;
      peakM = shrunk.peakM;
      troughM = shrunk.troughM;
      seasonalitySource = 'inherited';
    }
  }

  const hasSlope = strongTrend || trendRel > 0.02;
  const path: DashboardForecastPath = useOwnSeasonal
    ? 'seasonal'
    : hasSlope
      ? 'trend'
      : n >= minAvgHistory
        ? 'avg'
        : 'naive';

  const fc: ForecastPoint[] = [];
  for (let k = 1; k <= horizon; k++) {
    let val: number;
    if (strongTrend) {
      val = computeForecastBaseLevel(fit, n, k, anchor, isWeek);
    } else if (trendRel > 0.02) {
      val = anchor * dampedTrendFactor(fit.b, anchor, k, isWeek);
    } else if (n >= minAvgHistory) {
      val = anchor;
    } else {
      val = last;
    }
    if (seasonalitySource !== 'none') {
      val *= factorAt(sIdx, forecastMonth(forecastBaseLbl, k));
    }
    if (val < 0) val = 0;
    fc.push({ ym: nextPeriodLabel(forecastBaseLbl, k, isWeek), val: Math.round(val) });
  }

  const openMonthDetail = !isWeek && openMonth
    ? applyOpenMonth(fc, series, periods, openMonth)
    : null;

  return {
    path,
    a: fit.a,
    b: fit.b,
    r2: fit.r2,
    sIdx,
    peakM,
    troughM,
    last,
    anchor: path === 'naive' ? last : anchor,
    avgWindow,
    trainingEndLabel: forecastBaseLbl,
    seasonalitySource,
    seasonalityWeight,
    openMonthDetail,
    fc,
  };
}

/**
 * 已结束月份的一步回看。拟合只用该月之前的数据，过月后仍保留当时的预估，方便和实际对照偏差。
 * 未结束的当月不在这里，仍走未来预估（含未结束月回填）。
 */
export function recentOneStepForecasts(
  series: number[],
  periods: string[],
  isWeek: boolean,
  now: Date = new Date(),
  inherited?: DashboardInheritedSeasonality | null,
  count = isWeek ? 8 : 6,
): ForecastPoint[] {
  const { series: closed, periods: closedPeriods } = preprocessForecastSeries(
    series,
    periods,
    isWeek,
    now,
  );
  if (closed.length < 3 || count <= 0) return [];
  const minPrefix = isWeek ? 8 : 6;
  const start = Math.max(minPrefix, closed.length - count);
  const out: ForecastPoint[] = [];
  for (let i = start; i < closed.length; i++) {
    const prevLbl = closedPeriods[i - 1];
    const target = closedPeriods[i];
    if (!prevLbl || !target) continue;
    const steps = stepsUntil(prevLbl, target, isWeek);
    // 缺月时按实际间隔取对应期，避免 9 月的下一步被当成 10 月后把 11 月丢掉。间隔过大就不当作回看。
    if (steps == null || steps < 1 || steps > 3) continue;
    const panel = trendSeasonalForecast(
      closed.slice(0, i),
      closedPeriods.slice(0, i),
      steps,
      isWeek,
      now,
      inherited,
    );
    const point = panel.fc.find((item) => item.ym === target);
    if (!point) continue;
    out.push(point);
  }
  return out;
}

export function buildForecastChartRows(args: {
  periods: string[];
  series: number[];
  future: ForecastPoint[];
  backcast: ForecastPoint[];
}): Array<{ period: string; actual: number | null; forecast: number | null }> {
  const forecastByPeriod = new Map<string, number>();
  for (const point of args.backcast) forecastByPeriod.set(point.ym, point.val);
  for (const point of args.future) forecastByPeriod.set(point.ym, point.val);
  const seen = new Set(args.periods);
  const rows = args.periods.map((period, i) => ({
    period,
    actual: args.series[i] ?? 0,
    forecast: forecastByPeriod.get(period) ?? null,
  }));
  for (const point of args.future) {
    if (seen.has(point.ym)) continue;
    rows.push({ period: point.ym, actual: null, forecast: point.val });
  }
  return rows;
}

function applyOpenMonth(
  fc: ForecastPoint[],
  series: number[],
  periods: string[],
  openMonth: { asOf: string; daily: OpenMonthDay[] },
): OpenMonthProjection | null {
  const month = openMonth.asOf.slice(0, 7);
  const idx = periods.indexOf(month);
  if (idx < 0) return null;
  const projected = projectRemainingPromoDays({
    asOf: openMonth.asOf,
    actualToDate: series[idx] ?? 0,
    daily: openMonth.daily,
  });
  if (!projected) return null;
  const row = fc.find((p) => p.ym === month);
  if (!row) return null;
  row.val = projected.total;
  if (projected.cyberMondayExtra > 0) {
    const december = `${month.slice(0, 4)}-12`;
    const dec = fc.find((p) => p.ym === december);
    if (dec) dec.val = Math.max(0, dec.val - projected.cyberMondayExtra);
  }
  return projected;
}

function levelBasis(
  f: Pick<TrendSeasonalForecastResult, 'path' | 'b' | 'anchor' | 'last' | 'avgWindow'>,
): string {
  if (f.path === 'naive') return `最新期 ${Math.round(f.last)} 件`;
  if (f.path === 'avg') return `近 ${f.avgWindow ?? 6} 期均值 ${Math.round(f.anchor)} 件`;
  return `趋势外推（斜率 ${signed(f.b)} 件/期，锚定 ${Math.round(f.anchor)} 件）`;
}

export function trendSeasonalRowBasis(
  f: Pick<
    TrendSeasonalForecastResult,
    | 'path'
    | 'b'
    | 'sIdx'
    | 'anchor'
    | 'last'
    | 'avgWindow'
    | 'seasonalitySource'
    | 'seasonalityWeight'
  >,
  ym: string,
  isWeek: boolean,
): string {
  const level = levelBasis(f);
  if (isWeek || f.seasonalitySource === 'none') return level;
  const mm = +(ym.split('-')[1] ?? 1);
  const factor = factorAt(f.sIdx, mm).toFixed(2);
  if (f.seasonalitySource === 'inherited') {
    const shrink = f.seasonalityWeight < 0.999 ? '（本序列历史不足，已向 1 收缩）' : '';
    return `${level} × 全量季节因子 ${factor}${shrink}`;
  }
  return `${level} × 季节因子 ${factor}`;
}

export function trendSeasonalPanelTag(
  isWeek: boolean,
  path: DashboardForecastPath = 'seasonal',
  seasonalitySource: TrendSeasonalForecastResult['seasonalitySource'] = 'own',
): string {
  if (isWeek) return '近8周锚定 + 衰减趋势';
  const clip = dashboardSeasonalityClipLabel();
  if (seasonalitySource === 'inherited') return `本序列水平 × 全量季节（${clip}）`;
  if (path === 'avg') return '近6期均值';
  if (path === 'naive') return '最新期外推';
  if (path === 'trend') return '趋势外推';
  return `趋势外推 + 限幅季节（${clip}）`;
}

export type FitConfidence = '较高' | '中等' | '偏低';

export function fitConfidenceFromR2(r2: number): FitConfidence {
  if (r2 >= 0.55) return '较高';
  if (r2 >= 0.35) return '中等';
  return '偏低';
}

/** Matrix/panel shared label for the unified dashboard forecast path. */
export function trendSeasonalModelLabel(
  isWeek: boolean,
  r2: number,
  path: DashboardForecastPath = 'seasonal',
): string {
  if (path === 'avg') return '移动平均（粗估）';
  if (path === 'naive') return '朴素法（粗估）';
  const base = isWeek ? '锚定+衰减趋势' : path === 'seasonal' ? '趋势+限幅季节' : '趋势外推';
  const conf = fitConfidenceFromR2(r2);
  return conf === '较高' ? base : `${base}（可信度${conf}）`;
}

/** Hover/tooltip rationale for unified dashboard forecast rows. */
export function trendSeasonalModelReason(
  f: Pick<
    TrendSeasonalForecastResult,
    | 'path'
    | 'a'
    | 'b'
    | 'r2'
    | 'sIdx'
    | 'peakM'
    | 'troughM'
    | 'last'
    | 'anchor'
    | 'avgWindow'
    | 'seasonalitySource'
    | 'seasonalityWeight'
  >,
  isWeek: boolean,
  periodCount: number,
): string {
  const conf = fitConfidenceFromR2(f.r2);
  if (f.seasonalitySource === 'inherited') {
    const shrink =
      f.seasonalityWeight < 0.999 ? '本序列历史不足，全量季节因子已向 1 收缩；' : '季节形状采用全量因子；';
    const level =
      f.path === 'trend'
        ? `斜率 ${signed(f.b)} 件/期，锚定 ${fmtPieces(f.anchor)} 件`
        : `近 ${f.avgWindow ?? 6} 期均值 ${fmtPieces(f.anchor)} 件`;
    return (
      `本序列水平 × 全量季节（与底部预估同口径）：${level}；${shrink}` +
      `R²=${f.r2.toFixed(2)}（可信度${conf}）。看板粗估，非系统发布预测。`
    );
  }
  if (f.path === 'avg') {
    return (
      `移动平均粗估（与底部预估同口径）：趋势弱或历史不足 ${DASHBOARD_MIN_MONTHS_FOR_SEASONAL} 月，` +
      `取近 ${f.avgWindow ?? 6} 期均值 ${fmtPieces(f.anchor)} 件平稳外推；R²=${f.r2.toFixed(2)}（可信度${conf}）。看板粗估，非系统发布预测。`
    );
  }
  if (f.path === 'naive') {
    return (
      `朴素法粗估（与底部预估同口径）：数据无明显趋势(R²=${f.r2.toFixed(2)}，可信度${conf})，` +
      `以最新期 ${fmtPieces(f.last)} 件外推。看板粗估，非系统发布预测。`
    );
  }

  const tw = f.b > 0 ? '整体上升' : f.b < 0 ? '整体下降' : '基本平稳';
  if (isWeek) {
    return (
      `近8周锚定 + 衰减趋势（与底部预估同口径）：锚定 ${fmtPieces(f.anchor)} 件，斜率 ${signed(f.b)} 件/期，` +
      `R²=${f.r2.toFixed(2)}（可信度${conf}），趋势${tw}；基于 ${periodCount} 周历史。看板粗估，非系统发布预测。`
    );
  }
  const peakF = f.sIdx[f.peakM] ?? 1;
  const troughF = f.sIdx[f.troughM] ?? 1;
  const seasonalNote =
    f.path === 'seasonal'
      ? `季节因子限幅 [${DASHBOARD_SEASONALITY_CLIP_MIN}, ${DASHBOARD_SEASONALITY_CLIP_MAX}]，` +
        `峰值 ${MONTH_NAME[f.peakM - 1]}(因子${peakF.toFixed(2)})、谷值 ${MONTH_NAME[f.troughM - 1]}(因子${troughF.toFixed(2)})；`
      : '未检测到足够季节强度，仅应用衰减趋势；';
  return (
    `趋势外推 + 限幅季节（与底部预估同口径）：斜率 ${signed(f.b)} 件/期（R²=${f.r2.toFixed(2)}，可信度${conf}，趋势${tw}），` +
    `近 ${isWeek ? 8 : 6} 期锚定 ${fmtPieces(f.anchor)} 件作下限参考；${seasonalNote}` +
    `基于 ${periodCount} 月历史（已去前导零${isWeek ? '' : '、不含当月实际'}，训练截至上月末）。看板粗估，非系统发布预测。`
  );
}

/** Human-readable rationale for the auto-chosen lightweight model. */
export function modelReason(m: ChosenModel): string {
  const { type, fit, params, last } = m;
  const tw = fit.b > 0 ? '整体上升' : fit.b < 0 ? '整体下降' : '基本平稳';
  if (type === 'trend') {
    return `线性趋势模型：最小二乘斜率 ${signed(fit.b)} 件/期，拟合优度 R²=${fit.r2.toFixed(2)}，趋势${tw}；按 y = a + b·t 外推未来期。`;
  }
  if (type === 'seasonal') {
    const peakM = params.peakM ?? 1;
    const troughM = params.troughM ?? 1;
    const peakF = params.sIdx?.[peakM] ?? 1;
    const troughF = params.sIdx?.[troughM] ?? 1;
    return (
      `趋势+季节(乘法)模型：斜率 ${signed(fit.b)} 件/期(R²=${fit.r2.toFixed(2)})，叠加月度季节因子——峰值 ${MONTH_NAME[peakM - 1]}(因子${peakF.toFixed(2)})、` +
      `谷值 ${MONTH_NAME[troughM - 1]}(因子${troughF.toFixed(2)})；按 (a+b·t)×季节因子 外推。`
    );
  }
  if (type === 'avg') {
    return `移动平均模型：趋势弱/波动大(R²=${fit.r2.toFixed(2)})，取最近 ${params.W ?? 0} 期均值 ${fmtPieces(params.base ?? 0)} 件作平稳外推，不假设增长。`;
  }
  return `朴素法(最新值外推)：数据无明显趋势(R²=${fit.r2.toFixed(2)})，以最新期 ${fmtPieces(last)} 件直接外推未来期。`;
}

/** 相邻预测期最大环比绝对值（%），用于稳定性校验 */
export function maxForecastMomPct(fc: ForecastPoint[], lastActual: number): number | null {
  if (fc.length === 0) return null;
  let prev = lastActual;
  let maxAbs = 0;
  for (const p of fc) {
    if (prev > 0) {
      maxAbs = Math.max(maxAbs, Math.abs(((p.val - prev) / prev) * 100));
    }
    prev = p.val;
  }
  return maxAbs;
}
