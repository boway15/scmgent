/**
 * AllCategory V4.2 四因子可反算预测模型（附录 F 方案实现）：
 * 系统预测日均 = 基准日均 × 季节系数 × 趋势系数 × 风控系数（最后过一道单品护栏，无后台跨行暗改）
 */
import { roundDaily } from './forecast-baseline.js';
import {
  resolveT99SystemFloorDaily,
  resolveT99SystemFloorDiscount,
  type T99FloorMode,
} from './forecast-demand.js';
import { horizonBandFromIndex, type ForecastHorizonBand } from './forecast-horizon-band.js';
import type { DemandReconstructAudit } from './forecast-demand-unconstrain.js';
import { loadForecastCalibrationConfig } from './forecast-profile-config.js';
import { resolveAllowPeakFull } from './forecast-seasonal-dampen.js';
import {
  anchorSeasonalIndexForTier,
  applyPeerPlatformNearFloor,
  applyV41SecondaryChannelRunRateCap,
  buildAllCatV41HorizonFactors,
  computeAllCatV41BaseDaily,
  computeForwardSeasonalDaily,
  computePeakYoyRatio,
  computeWalkForwardMetrics,
  isAllCatV41Forecastable,
  isAllCatV41RecentSalesAbsent,
  resolveAllCatProductCategory,
  resolveAllCatV41Tier,
  resolveWalkForwardMetricsTarget,
  tierConservativeFactor,
  V41_GROWTH_RECENT_RATIO_MIN,
  V41_T3_MICRO_D6_MAX,
  type AllCatV41ForecastResult,
  type AllCatV41Metrics,
  type AllCatV41Tier,
} from './forecast-allcat-v41.js';
import {
  CATEGORY_TREND_CLIP_MAX,
  CATEGORY_TREND_CLIP_MIN,
  type CategoryTrendLevel,
} from './forecast-category-trend.js';

export const ALLCAT_V42_MODEL = 'allcat_v42_four_factor';
export const ALLCAT_V42_TIER_SYSTEM = 'AllCategory-FourFactor-V42';

export const V42_SEASON_MIN = 0.6;
export const V42_SEASON_MAX = 1.8;
export const V42_SEASON_SHRINK_K = 20000;

export const V42_SKU_TREND_WEIGHT_MAIN = 0.8;
export const V42_CATEGORY_TREND_WEIGHT_MAIN = 0.2;

export const V42_FAR_HORIZON_DISCOUNT = [1.0, 1.0, 0.97, 0.95, 0.92, 0.9] as const;

export type AllCatV42Factors = {
  model: typeof ALLCAT_V42_MODEL;
  baseDaily: number;
  seasonFactor: number;
  categorySeasonRatio: number;
  skuSeasonRatio: number | null;
  categorySeasonWeight: number;
  trendFactor: number;
  skuTrendFactor: number;
  categoryTrendFactor: number;
  categoryTrendLevel: CategoryTrendLevel;
  riskFactor: number;
  conservativeFactor: number;
  farHorizonDiscount: number;
  rawDaily: number;
  floorDaily: number;
  ceilingDaily: number;
  guardApplied: 'none' | 'floor' | 'ceiling' | 'secondary_cap' | 'peer_floor' | 'ghost_zero' | 't99_floor';
  finalDaily: number;
  /** T4B 且近 6 个月有销月数 < 6 时，近 3/6 月日均改用的在售天数。 */
  listedDays3?: number;
  listedDays6?: number;
};

function nonNegative(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function clip(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(max, Math.max(min, value));
}

function monthStartUtc(year: number, month: number): Date {
  return new Date(Date.UTC(year, month - 1, 1));
}

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

const T4B_LISTED_DAY = 30.333;
const T4B_LISTED_MIN_DAYS = 30;

/**
 * 卖不满 6 个月的 T4B：近 3/6 月日均的分母取 min(首销至截止日天数, 有销月数×30.3)，
 * 限制在 30–91 / 30–182。权重仍是 0.45 / 0.40。卖满 6 个月返回 null。
 */
export function resolveT4bListedDaysLevel(input: {
  q3: number;
  q6: number;
  active3: number;
  active6: number;
  spanDays: number;
}): { d3: number; d6: number; baseDaily: number; effDays3: number; effDays6: number } | null {
  if (!(input.active6 > 0) || input.active6 >= 6) return null;
  const span = Number.isFinite(input.spanDays) && input.spanDays > 0 ? input.spanDays : 182;
  const months3 = Math.min(3, Math.max(1, input.active3 || 1));
  const months6 = Math.min(6, Math.max(1, input.active6));
  const effDays3 = clip(Math.min(span, months3 * T4B_LISTED_DAY), T4B_LISTED_MIN_DAYS, 91);
  const effDays6 = clip(Math.min(span, months6 * T4B_LISTED_DAY), T4B_LISTED_MIN_DAYS, 182);
  const d3 = input.q3 / effDays3;
  const d6 = input.q6 / effDays6;
  return { d3, d6, baseDaily: 0.45 * d3 + 0.4 * d6, effDays3, effDays6 };
}

function spanDaysToCap(firstSaleDate: string | null | undefined, capDate: Date): number {
  const text = firstSaleDate?.slice(0, 10);
  if (!text) return 182;
  const first = Date.parse(`${text}T00:00:00Z`);
  const cap = Date.UTC(capDate.getUTCFullYear(), capDate.getUTCMonth(), capDate.getUTCDate());
  if (!Number.isFinite(first) || first > cap) return 182;
  return Math.max(1, Math.round((cap - first) / 86_400_000) + 1);
}

function countActiveMonthsBefore(
  monthlyRows: Array<{ saleYear: number; month: number; qtySold: number }>,
  targetYear: number,
  targetMonth: number,
  monthCount: number,
): number {
  const qty = new Map<string, number>();
  for (const row of monthlyRows) {
    const key = monthKey(row.saleYear, row.month);
    qty.set(key, (qty.get(key) ?? 0) + row.qtySold);
  }
  let count = 0;
  for (let i = 1; i <= monthCount; i += 1) {
    const d = monthStartUtc(targetYear, targetMonth - i);
    const sold = qty.get(monthKey(d.getUTCFullYear(), d.getUTCMonth() + 1)) ?? 0;
    if (sold > 0) count += 1;
  }
  return count;
}

function p10Multiplier(tier: AllCatV41Tier): number {
  switch (tier) {
    case 'T1':
      return 0.82;
    case 'T2':
      return 0.78;
    case 'T3':
    case 'T3P':
      return 0.7;
    default:
      return 0.6;
  }
}

function p90Multiplier(tier: AllCatV41Tier): number {
  switch (tier) {
    case 'T1':
      return 1.18;
    case 'T2':
      return 1.25;
    case 'T3':
    case 'T3P':
      return 1.35;
    default:
      return 1.5;
  }
}

function tierConfidence(tier: AllCatV41Tier): 'high' | 'medium' | 'low' {
  if (tier === 'T1') return 'high';
  if (tier === 'T2' || tier === 'T3' || tier === 'T3P') return 'medium';
  return 'low';
}

/**
 * V4.2 单品趋势映射：
 * - 0.85–1.35 保持 1.00 不动；下跌最低 0.40
 * - T1/T2 主力层：当近期 30 天与近 3 月同向走强（rollingRatio >= 1.0）时上涨上限放宽至 1.25；否则保守封顶 1.12
 * - T3/T3P/T4 中尾层：上涨上限 1.15
 */
export function mapV42SkuTrendFactor(input: {
  ratio: number;
  tier: AllCatV41Tier;
  recentMomentumConfirmed: boolean;
}): number {
  const t = Number.isFinite(input.ratio) ? input.ratio : 1;
  if (t < 0.45) return 0.4;
  if (t < 0.65) return 0.62;
  if (t < 0.85) return 0.85;
  if (t <= 1.35) return 1.0;

  const isCore = input.tier === 'T1' || input.tier === 'T2';
  if (isCore) {
    if (input.recentMomentumConfirmed) {
      if (t > 2.1) return 1.25;
      if (t > 1.7) return 1.18;
      return 1.1;
    }
    return t > 2.0 ? 1.12 : 1.06;
  }
  return t > 2.0 ? 1.15 : 1.08;
}

export function resolveV42TrendFactors(input: {
  tier: AllCatV41Tier;
  metrics: AllCatV41Metrics;
  recent30DailyAvg?: number | null;
  recent90DailyAvg?: number | null;
  categoryTrendFactor?: number | null;
  categoryTrendLevel?: CategoryTrendLevel;
}): {
  trendFactor: number;
  skuTrendFactor: number;
  categoryTrendFactor: number;
  categoryTrendLevel: CategoryTrendLevel;
  growthSignal: boolean;
  rollingRatio: number;
} {
  const recent30 = nonNegative(input.recent30DailyAvg);
  const recent90 = nonNegative(input.recent90DailyAvg);
  const rollingRatio = recent90 > 0 ? recent30 / recent90 : 1;
  const recentMomentumConfirmed = recent90 > 0 ? rollingRatio >= 1.0 : true;

  const coreTier = input.tier === 'T1' || input.tier === 'T2';
  const midTier = input.tier === 'T3';
  const tailTier = input.tier === 'T4A' || input.tier === 'T4B';
  const calendarSoft = input.metrics.trendRatio < 0.85;
  const growthBlocked =
    tailTier ||
    (coreTier && calendarSoft) ||
    (midTier && calendarSoft && input.metrics.cv6 > 0.85);
  const growthSignal = rollingRatio >= V41_GROWTH_RECENT_RATIO_MIN && !growthBlocked;

  const skuTrendFactor = growthSignal
    ? Math.max(
        1.0,
        mapV42SkuTrendFactor({
          ratio: rollingRatio,
          tier: input.tier,
          recentMomentumConfirmed: true,
        }),
      )
    : mapV42SkuTrendFactor({
        ratio: input.metrics.trendRatio,
        tier: input.tier,
        recentMomentumConfirmed,
      });

  const rawCat = input.categoryTrendFactor ?? 1;
  const categoryTrendFactor = round4(
    clip(
      Number.isFinite(rawCat) && rawCat > 0 ? rawCat : 1,
      CATEGORY_TREND_CLIP_MIN,
      CATEGORY_TREND_CLIP_MAX,
    ),
  );
  const categoryTrendLevel: CategoryTrendLevel = input.categoryTrendLevel ?? 'flat';

  let trendFactor: number;
  if (tailTier) {
    // 附录 F.3：T4 / 短历史品单品近 3 月噪音大，优先采用类目趋势（0.80–1.20）
    trendFactor = categoryTrendFactor;
  } else {
    trendFactor = round4(
      V42_SKU_TREND_WEIGHT_MAIN * skuTrendFactor +
        V42_CATEGORY_TREND_WEIGHT_MAIN * categoryTrendFactor,
    );
  }

  return {
    trendFactor,
    skuTrendFactor,
    categoryTrendFactor,
    categoryTrendLevel,
    growthSignal,
    rollingRatio: roundDaily(rollingRatio),
  };
}

export function resolveV42SeasonFactor(input: {
  tier: AllCatV41Tier;
  metrics: AllCatV41Metrics;
  baseDaily: number;
  seasonalDaily?: number;
  forecastMonth: number;
  endYear: number;
  endMonth: number;
  seasonalIndex?: {
    byMonth: Record<number, number>;
    sampleQty: number;
    k?: number;
  } | null;
}): {
  seasonFactor: number;
  categorySeasonRatio: number;
  skuSeasonRatio: number | null;
  categorySeasonWeight: number;
} {
  let categorySeasonRatio = 1;
  let sampleQty = 0;
  let shrinkK = V42_SEASON_SHRINK_K;

  if (input.seasonalIndex) {
    const siAnchorRaw = anchorSeasonalIndexForTier(
      input.tier,
      input.metrics,
      input.seasonalIndex.byMonth,
      input.endYear,
      input.endMonth,
    );
    const siAnchor = siAnchorRaw > 0 ? siAnchorRaw : 1;
    const siTarget = input.seasonalIndex.byMonth[input.forecastMonth] ?? 1;
    categorySeasonRatio = siTarget > 0 ? clip(siTarget / siAnchor, V42_SEASON_MIN, V42_SEASON_MAX) : 1;
    sampleQty = Math.max(0, input.seasonalIndex.sampleQty || 0);
    if (input.seasonalIndex.k && input.seasonalIndex.k > 0) {
      shrinkK = input.seasonalIndex.k;
    }
  }

  const hasFullSkuSeason =
    input.metrics.active12 >= 12 &&
    input.seasonalDaily != null &&
    input.seasonalDaily > 0 &&
    input.baseDaily > 0;

  if (hasFullSkuSeason) {
    const skuSeasonRatio = clip(
      input.seasonalDaily! / input.baseDaily,
      V42_SEASON_MIN,
      V42_SEASON_MAX,
    );
    const categorySeasonWeight = sampleQty > 0 ? sampleQty / (sampleQty + shrinkK) : 0;
    const blended =
      categorySeasonWeight * categorySeasonRatio + (1 - categorySeasonWeight) * skuSeasonRatio;
    return {
      seasonFactor: round4(clip(blended, V42_SEASON_MIN, V42_SEASON_MAX)),
      categorySeasonRatio: round4(categorySeasonRatio),
      skuSeasonRatio: round4(skuSeasonRatio),
      categorySeasonWeight: round4(categorySeasonWeight),
    };
  }

  return {
    seasonFactor: round4(clip(categorySeasonRatio, V42_SEASON_MIN, V42_SEASON_MAX)),
    categorySeasonRatio: round4(categorySeasonRatio),
    skuSeasonRatio: null,
    categorySeasonWeight: input.seasonalIndex ? 1 : 0,
  };
}

export function resolveV42ConservativeFactor(
  tier: AllCatV41Tier,
  productCategory: string,
  horizonIndex: number,
): number {
  switch (tier) {
    case 'T1':
      // V4.2 已独立显式纳入类目趋势与远月折价，T1 取消 V4.1 的 0.84 双重折减，统一 0.92
      return 0.92;
    case 'T4A':
      // V4.2 远月折减由 farHorizonDiscount 统一负责，T4A 统一 0.85（不再近 0.72 / 远 0.66 双重打折）
      return 0.85;
    default:
      return tierConservativeFactor(tier, productCategory, horizonIndex);
  }
}

export function resolveV42FarHorizonDiscount(input: {
  horizonIndex: number;
  forecastMonth: number;
  allowPeakFull: boolean;
}): number {
  if ((input.forecastMonth === 11 || input.forecastMonth === 12) && input.allowPeakFull) {
    return 1.0;
  }
  const k = Math.max(0, Math.floor(input.horizonIndex));
  if (k >= V42_FAR_HORIZON_DISCOUNT.length) {
    return V42_FAR_HORIZON_DISCOUNT[V42_FAR_HORIZON_DISCOUNT.length - 1]!;
  }
  return V42_FAR_HORIZON_DISCOUNT[k]!;
}

function v42GuardBounds(input: {
  tier: AllCatV41Tier;
  d6: number;
  d3: number;
  seasonFactor: number;
  recent30DailyAvg?: number | null;
  recent90DailyAvg?: number | null;
}): { floor: number; ceiling: number } {
  const s = Math.max(V42_SEASON_MIN, input.seasonFactor);
  let floorBase = 0;
  let ceilingBase = 0;

  switch (input.tier) {
    case 'T1':
      floorBase = input.d6 * 0.55;
      ceilingBase = Math.max(input.d6 * 1.15, input.d3 * 1.12);
      break;
    case 'T2':
      floorBase = input.d6 * 0.5;
      ceilingBase = Math.max(input.d6 * 1.18, input.d3 * 1.15);
      break;
    case 'T3':
      floorBase = input.d6 * 0.4;
      ceilingBase = Math.max(input.d6 * 1.15, input.d3 * 1.1);
      break;
    case 'T3P':
      floorBase = input.d6 * 0.35;
      ceilingBase = Math.max(input.d6 * 1.1, input.d3 * 1.05);
      break;
    case 'T4A': {
      floorBase = 0;
      ceilingBase = Math.max(input.d6 * 1.02, input.d3 * 1.01);
      const recent90 = nonNegative(input.recent90DailyAvg);
      if (recent90 > 0) ceilingBase = Math.min(ceilingBase, recent90);
      break;
    }
    case 'T4B': {
      floorBase = 0;
      ceilingBase = Math.max(input.d6 * 1.02, input.d3 * 1.0);
      const recent90 = nonNegative(input.recent90DailyAvg);
      const recent30 = nonNegative(input.recent30DailyAvg);
      const recentAnchor = Math.max(recent90, recent30 * 0.85);
      if (recentAnchor > 0) ceilingBase = Math.min(ceilingBase, recentAnchor);
      break;
    }
    default:
      return { floor: 0, ceiling: 0 };
  }

  const floor = roundDaily(floorBase * s);
  const ceiling = roundDaily(Math.max(floor, ceilingBase * s));
  return { floor, ceiling };
}

export function computeAllCatV42ForecastForMonth(input: {
  productCategory: string;
  platform: string;
  forecastYear: number;
  forecastMonth: number;
  horizonIndex: number;
  monthlyRows: Array<{ saleYear: number; month: number; qtySold: number }>;
  recent30DailyAvg?: number | null;
  recent90DailyAvg?: number | null;
  peerPlatformRecentDaily?: number | null;
  historyCapEnd?: Date;
  /** 该区域首销日。卖不满 6 个月的 T4B 用它计算在售天数；缺省按 182 天。 */
  firstSaleDate?: string | null;
  demandReconstruct?: DemandReconstructAudit;
  seasonalIndex?: {
    byMonth: Record<number, number>;
    sampleQty: number;
    level: string;
    k?: number;
  } | null;
  categoryTrend?: {
    factor: number;
    rawRatio: number;
    level: CategoryTrendLevel;
    sampleQty: number;
  } | null;
}): AllCatV41ForecastResult {
  const tierMetrics = computeWalkForwardMetrics(
    input.monthlyRows,
    input.forecastYear,
    input.forecastMonth,
    input.historyCapEnd,
  );
  const productCategory = resolveAllCatProductCategory(input.productCategory);
  const platform = input.platform.trim().toUpperCase() || 'UNKNOWN';
  const tier = resolveAllCatV41Tier({
    productCategory,
    platform,
    recent30DailyAvg: input.recent30DailyAvg,
    ...tierMetrics,
  });

  const effectiveTarget = resolveWalkForwardMetricsTarget(
    input.forecastYear,
    input.forecastMonth,
    input.historyCapEnd,
  );
  const targetMonth = monthStartUtc(effectiveTarget.year, effectiveTarget.month);
  const capDate = input.historyCapEnd ?? new Date(targetMonth.getTime() - 86400000);
  const historyCutoff = capDate.toISOString().slice(0, 10);
  const endYear = capDate.getUTCFullYear();
  const endMonth = capDate.getUTCMonth() + 1;

  const calendarBaseDaily = roundDaily(computeAllCatV41BaseDaily(tier, tierMetrics));
  const listedLevel =
    tier === 'T4B'
      ? resolveT4bListedDaysLevel({
          q3: tierMetrics.q3,
          q6: tierMetrics.q6,
          active3: countActiveMonthsBefore(input.monthlyRows, effectiveTarget.year, effectiveTarget.month, 3),
          active6: tierMetrics.active6,
          spanDays: spanDaysToCap(input.firstSaleDate, capDate),
        })
      : null;
  const baseDaily = listedLevel ? roundDaily(listedLevel.baseDaily) : calendarBaseDaily;
  const seasonalDaily = input.historyCapEnd
    ? computeForwardSeasonalDaily({
        monthlyRows: input.monthlyRows,
        historyCapEnd: input.historyCapEnd,
        horizonIndex: input.horizonIndex,
        forecastYear: input.forecastYear,
        forecastMonth: input.forecastMonth,
      })
    : undefined;

  const peakYoyRatio = computePeakYoyRatio({
    monthlyRows: input.monthlyRows,
    recent90DailyAvg: input.recent90DailyAvg,
    endYear,
    endMonth,
  });
  const allowPeakFull = resolveAllowPeakFull({
    peakYoyRatio,
    threshold: loadForecastCalibrationConfig().seasonalIndex?.peakYoyDampThreshold,
  });

  const season = resolveV42SeasonFactor({
    tier,
    metrics: tierMetrics,
    baseDaily: calendarBaseDaily,
    seasonalDaily,
    forecastMonth: input.forecastMonth,
    endYear,
    endMonth,
    seasonalIndex: input.seasonalIndex,
  });

  const trend = resolveV42TrendFactors({
    tier,
    metrics: tierMetrics,
    recent30DailyAvg: input.recent30DailyAvg,
    recent90DailyAvg: input.recent90DailyAvg,
    categoryTrendFactor: input.categoryTrend?.factor,
    categoryTrendLevel: input.categoryTrend?.level,
  });

  const conservativeFactor = resolveV42ConservativeFactor(tier, productCategory, input.horizonIndex);
  const farHorizonDiscount = resolveV42FarHorizonDiscount({
    horizonIndex: input.horizonIndex,
    forecastMonth: input.forecastMonth,
    allowPeakFull,
  });
  const riskFactor = round4(conservativeFactor * farHorizonDiscount);

  let forecastDaily = 0;
  let rawDaily = 0;
  let floorDaily = 0;
  let ceilingDaily = 0;
  let guardApplied: AllCatV42Factors['guardApplied'] = 'none';
  let t99FloorMode: T99FloorMode | undefined;
  let t99FloorDaily: number | undefined;
  let ghostGated = false;
  let peerPlatformFloor: number | null = null;
  let secondaryChannelCap: number | null = null;

  if (tier === 'T99') {
    const floor = resolveT99SystemFloorDaily({
      recent30DailyAvg: input.recent30DailyAvg,
      recent90DailyAvg: input.recent90DailyAvg,
      d3DailyAvg: tierMetrics.d3,
      horizonIndex: input.horizonIndex,
    });
    forecastDaily = floor.daily;
    t99FloorMode = floor.mode;
    t99FloorDaily = floor.daily;
    guardApplied = 't99_floor';
  } else if (
    ((tier === 'T4A' || tier === 'T4B') &&
      isAllCatV41RecentSalesAbsent({
        recent30DailyAvg: input.recent30DailyAvg,
        recent90DailyAvg: input.recent90DailyAvg,
        metrics: tierMetrics,
        tier,
      })) ||
    ((tier === 'T3' || tier === 'T3P') &&
      tierMetrics.d6 < V41_T3_MICRO_D6_MAX &&
      isAllCatV41RecentSalesAbsent({
        recent30DailyAvg: input.recent30DailyAvg,
        recent90DailyAvg: input.recent90DailyAvg,
        metrics: tierMetrics,
        tier: 'T4A',
      }))
  ) {
    forecastDaily = 0;
    ghostGated = true;
    guardApplied = 'ghost_zero';
  } else {
    rawDaily = roundDaily(baseDaily * season.seasonFactor * trend.trendFactor * riskFactor);
    const bounds = v42GuardBounds({
      tier,
      d6: listedLevel?.d6 ?? tierMetrics.d6,
      d3: listedLevel?.d3 ?? tierMetrics.d3,
      seasonFactor: season.seasonFactor,
      recent30DailyAvg: input.recent30DailyAvg,
      recent90DailyAvg: input.recent90DailyAvg,
    });
    floorDaily = bounds.floor;
    ceilingDaily = bounds.ceiling;

    forecastDaily = rawDaily;
    if (forecastDaily < floorDaily) {
      forecastDaily = floorDaily;
      guardApplied = 'floor';
    } else if (forecastDaily > ceilingDaily) {
      forecastDaily = ceilingDaily;
      guardApplied = 'ceiling';
    }

    const afterSec1 = applyV41SecondaryChannelRunRateCap({
      forecastDaily,
      platform,
      recent30DailyAvg: input.recent30DailyAvg,
    });
    if (afterSec1 + 1e-9 < forecastDaily) {
      forecastDaily = afterSec1;
      secondaryChannelCap = afterSec1;
      guardApplied = 'secondary_cap';
    }

    const peer = applyPeerPlatformNearFloor({
      forecastDaily,
      horizonIndex: input.horizonIndex,
      peerPlatformRecentDaily: nonNegative(input.peerPlatformRecentDaily) * season.seasonFactor,
      platform,
      recent30DailyAvg: input.recent30DailyAvg,
    });
    if (peer.peerPlatformFloor != null && peer.forecastDaily > forecastDaily + 1e-9) {
      forecastDaily = peer.forecastDaily;
      peerPlatformFloor = peer.peerPlatformFloor;
      guardApplied = 'peer_floor';
    }

    const afterSec2 = applyV41SecondaryChannelRunRateCap({
      forecastDaily,
      platform,
      recent30DailyAvg: input.recent30DailyAvg,
    });
    if (afterSec2 + 1e-9 < forecastDaily) {
      forecastDaily = afterSec2;
      secondaryChannelCap = afterSec2;
      guardApplied = 'secondary_cap';
    }
  }

  const horizonBand: ForecastHorizonBand = horizonBandFromIndex(input.horizonIndex);
  const horizonFactors = buildAllCatV41HorizonFactors({
    tier,
    productCategory,
    metrics: tierMetrics,
    historyCutoff,
  });
  Object.assign(horizonFactors, input.demandReconstruct ?? {});
  horizonFactors.tierSystem = ALLCAT_V42_TIER_SYSTEM;
  horizonFactors.model = ghostGated ? 'zero_sales_ghost_gate' : ALLCAT_V42_MODEL;
  if (input.recent30DailyAvg != null && input.recent30DailyAvg > 0) {
    horizonFactors.recent30DailyAvg = roundDaily(input.recent30DailyAvg);
  }
  if (input.recent90DailyAvg != null && input.recent90DailyAvg > 0) {
    horizonFactors.recent90DailyAvg = roundDaily(input.recent90DailyAvg);
  }
  if (peakYoyRatio != null) {
    horizonFactors.peakYoyRatio = peakYoyRatio;
  }
  if (input.peerPlatformRecentDaily != null && input.peerPlatformRecentDaily > 0) {
    horizonFactors.peerPlatformRecentDaily = roundDaily(input.peerPlatformRecentDaily);
  }
  horizonFactors.effectiveTrendDecay = trend.trendFactor;
  horizonFactors.monthFactor = farHorizonDiscount;
  horizonFactors.conservativeFactor = conservativeFactor;
  horizonFactors.growthSignal = trend.growthSignal;
  horizonFactors.rollingRatio = trend.rollingRatio;
  horizonFactors.tierCeiling = ceilingDaily;
  if (peerPlatformFloor != null) horizonFactors.peerPlatformFloor = peerPlatformFloor;
  if (secondaryChannelCap != null) horizonFactors.secondaryChannelCap = secondaryChannelCap;
  if (tier === 'T99') {
    horizonFactors.t99FloorDaily = t99FloorDaily;
    horizonFactors.t99FloorMode = t99FloorMode;
    horizonFactors.t99FloorDiscount = resolveT99SystemFloorDiscount({
      horizonIndex: input.horizonIndex,
    });
  }
  if (ghostGated) {
    horizonFactors.zeroSalesGhostGate = true;
  }
  if (input.historyCapEnd) {
    horizonFactors.forwardHistoryCap = true;
    horizonFactors.metricsTargetMonth = monthKey(effectiveTarget.year, effectiveTarget.month);
    horizonFactors.forecastTargetMonth = monthKey(input.forecastYear, input.forecastMonth);
    horizonFactors.anchorDaily = baseDaily;
    horizonFactors.seasonalDaily = seasonalDaily != null ? roundDaily(seasonalDaily) : undefined;
    horizonFactors.levelDaily = roundDaily(baseDaily * season.seasonFactor);
  }

  const v42: AllCatV42Factors = {
    model: ALLCAT_V42_MODEL,
    baseDaily,
    seasonFactor: season.seasonFactor,
    categorySeasonRatio: season.categorySeasonRatio,
    skuSeasonRatio: season.skuSeasonRatio,
    categorySeasonWeight: season.categorySeasonWeight,
    trendFactor: trend.trendFactor,
    skuTrendFactor: trend.skuTrendFactor,
    categoryTrendFactor: trend.categoryTrendFactor,
    categoryTrendLevel: trend.categoryTrendLevel,
    riskFactor,
    conservativeFactor,
    farHorizonDiscount,
    rawDaily,
    floorDaily,
    ceilingDaily,
    guardApplied,
    finalDaily: forecastDaily,
    ...(listedLevel
      ? { listedDays3: round4(listedLevel.effDays3), listedDays6: round4(listedLevel.effDays6) }
      : {}),
  };
  horizonFactors.v42 = v42;

  return {
    tier,
    productCategory,
    forecastable: isAllCatV41Forecastable(tier),
    baseDaily,
    forecastDaily,
    forecastDailyP10: roundDaily(forecastDaily * p10Multiplier(tier)),
    forecastDailyP90: roundDaily(forecastDaily * p90Multiplier(tier)),
    confidenceLevel: tierConfidence(tier),
    horizonBand,
    metrics: tierMetrics,
    horizonFactors,
  };
}
