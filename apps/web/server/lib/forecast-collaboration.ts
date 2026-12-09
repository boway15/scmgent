import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import {
  db,
  salesForecastMonthly,
  salesForecastReviewItems,
  salesForecastSeasonality,
  salesForecastSourceBatches,
  salesForecastVersions,
  forecastAccuracyMonthly,
  skus,
  warehouses,
} from '@scm/db';
import {
  allocateUniqueDraftVersionName,
  findOrCreateDraftVersionForImport,
  getOrCreateDraftVersion,
  getForecastVersionById,
  setForecastVersionPipelineStatus,
} from './forecast-version.js';
import {
  resolveProjectGroupFilters,
  skuMatchesAnyProjectGroupFilter,
} from './sku-category.js';
import { splitForecastSkuCodes } from './forecast-sku-query.js';
import { isAccessorySku } from './sku-encoding.js';
import {
  FORECAST_GLOBAL_STATION,
  isForecastGlobalStation,
  resolveBaselineGenerateStations,
  resolveForecastGenerationStation,
} from './forecast-station-scope.js';

export { resolveBaselineGenerateStations } from './forecast-station-scope.js';
import { rebuildSeasonalityFromSalesHistoryMonthly } from './forecast-seasonality-rebuild.js';
import {
  buildMonthlyForecastHorizon,
  classifySalesLifecycle,
  clipCombinedSeasonality,
  computeForecastDailyAvgForMonth,
  computeFloorForecast,
  computeBClassPointForecast,
  computeResidualInterval,
  computeYoyAnchorDailyAvg,
  blendRecent30WithMtd,
  computeMtdDailyAvg,
  DEFAULT_SALES_HISTORY_LOOKBACK_DAYS,
  effectiveRecentWindowEnd,
  isPartialCalendarMonth,
  resolveEffectiveLastYearDailyAvg,
  resolveConservativeCategoryFactor,
  roundDaily,
  SEASONALITY_MIN_MONTH_QTY,
  SEASONALITY_MIN_POSITIVE_MONTHS,
  SEASONALITY_TREND_RECENT_MONTHS,
  SEASONALITY_WINDOW_MONTHS,
  type HorizonFactorSnapshot,
  type SalesLifecycle,
} from './forecast-baseline.js';
import { horizonBandFromIndex } from './forecast-horizon-band.js';
import { FORECAST_HORIZON_MONTHS } from './forecast-limits.js';
import { resolveBaselineGenerationAsOf } from './forecast-start-month.js';
import {
  assembleForecastMonthlyInsertRow,
  buildForecastRegenTouchedKey,
  buildSystemOnlyForecastUpdate,
  buildZeroSystemForecastRowPatch,
  classifyRegenStaleRow,
  emptyForecastRegenSummary,
  hasManualCalibration,
  isLargeCalibrationGap,
  mergeForecastRegenSummary,
  resolvePreserveCalibrationsOnRegen,
  type ForecastRegenSummary,
} from './forecast-regen-preserve.js';
import {
  buildCategoryPoolKey,
  computePoolDailyFromSkus,
  groupLongTailSkusByPool,
  splitPoolForecastToSkus,
  type SkuPoolInput,
} from './forecast-aggregate-pool.js';
import {
  getForecastPhase,
  resolveSalesTierSegment,
  resolveT1SubSegment,
  shouldForecastSalesTier,
  type SalesTier,
  type T1SubSegment,
} from './forecast-sales-tier.js';
import {
  buildLast12MonthlyQty,
  resolveSkuProfileSnapshot,
} from './forecast-profile-snapshot.js';
import { loadForecastCalibrationConfig, resolveSeasonalIndexMode, type SeasonalIndexMode } from './forecast-profile-config.js';
import { buildSeasonalIndexContext, persistSeasonalIndexSnapshot } from './forecast-seasonal-index.js';
import {
  applyStationSiPortfolioReshape,
  shouldRunSiReshapeAfterGenerate,
} from './forecast-si-reshape.js';
import {
  applyShadowLandingPipeline,
  shouldRunShadowLandingAfterGenerate,
} from './forecast-shadow-landing.js';
import {
  resolveProfileSegment,
  type ProfileClass,
  type ProfileSegment,
} from './forecast-profile-class.js';
import {
  normalizeSalesPlatform,
  resolveT99SystemFloorDaily,
  stationForWarehouse,
} from './forecast-demand.js';
import {
  filterDailySalesMapByRegion,
  loadDailySalesBySkuIdsInRange,
  type DailySalesPoint,
} from './sales-history-query.js';
import {
  buildSalesRegionBuckets,
  deriveMonthlyQtyFromDaily,
  firstSaleDateFromRows,
} from './forecast-region-partition.js';
import { loadRegionMappingTables, type RegionMappingTables, type RuntimeRegion } from './region-mapping.js';
import type { MonthlyTrendRow } from './sales-report-parser.js';
import {
  emptyEligibilityStats,
  evaluateForecastEligibility,
  shouldUseCategoryReference,
  type EligibilityStats,
} from './forecast-eligibility.js';
import {
  type ForecastAlgoMode,
  isAllCatV41AlgoMode,
  isAllCatV42AlgoMode,
  isAllCatV50AlgoMode,
  isMonthlyAbcdAlgoMode,
  resolveForecastAlgoMode,
} from './forecast-algo-mode.js';
import {
  ALLCAT_V42_MODEL,
  computeAllCatV42ForecastForMonth,
} from './forecast-allcat-v42.js';
import {
  ALLCAT_V50_MODEL,
  applyAllCatV50ToForecast,
  buildAllCatV50Context,
  type AllCatV50Context,
} from './forecast-allcat-v50.js';
import { buildCategoryTrendContext } from './forecast-category-trend.js';
import {
  ALLCAT_V41_MODEL,
  buildT99ReviewMessage,
  computeAllCatV41ForecastForMonth,
  isAllCatV41Forecastable,
  isAllCatV41RecentSalesAbsent,
  resolveAllCatProductCategory,
} from './forecast-allcat-v41.js';
import { resolveFlexBiasShadowEnabled } from './forecast-flex-bias-shadow.js';
import {
  resolveBaselineForecastPlatforms,
  resolveForecastPlatformFilter,
} from './forecast-platform-scope.js';
import {
  buildMonthlyAbcdCPoolContext,
  computeMonthlyAbcdForecastDailyAvg,
  type MonthlyAbcdCPoolContext,
} from './forecast-monthly-abcd.js';
import { cleanMonthlyQtyForTraining } from './forecast-monthly-clean.js';
import {
  resolveRecentDemandWindows,
  unconstrainLast12MonthlyQty,
} from './forecast-demand-unconstrain.js';

export type { EligibilityStats };

export type ReviewIssueType =
  | 'high_value'
  | 'trend_shift'
  | 'stockout_suspected'
  | 'category_deviation'
  | 'low_accuracy'
  | 'missing_history'
  | 'platform_mix'
  | 'forecast_skipped'
  | 'precision_review';

export type ReviewItemDraft = {
  skuId: string;
  station: string;
  salesRegion?: string;
  platform: string;
  issueType: ReviewIssueType;
  severity: 'critical' | 'warning' | 'info';
  message: string;
  suggestedDailyAvg?: number;
};

export type ReviewItemIdentity = {
  versionId: string;
  skuId: string;
  station: string;
  salesRegion: string;
  platform: string;
  issueType: ReviewIssueType;
};

export type SeasonalityFactorDraft = {
  dimensionType: MonthlyTrendRow['dimensionType'];
  dimensionValue: string;
  month: number;
  seasonalityFactor: number;
  trendFactor: number;
};

export type SeasonalityLookup = Map<string, { seasonalityFactor: number; trendFactor: number }>;

function seasonalityMapKey(
  dimensionType: 'category' | 'project_group',
  dimensionValue: string,
  month: number,
): string {
  return `${dimensionType}::${dimensionValue.trim()}::${month}`;
}

export function buildSeasonalityDimensionCandidates(category: string | null | undefined): {
  category: string[];
  projectGroup: string[];
} {
  const raw = category?.trim();
  if (!raw) {
    return { category: [], projectGroup: [] };
  }

  const segments = raw.split(/[|\\/]/).map((part) => part.trim()).filter(Boolean);
  const leaf = segments[segments.length - 1] ?? raw;
  const projectGroup = segments.length >= 2 ? segments[1] : segments[0] ?? raw;

  return {
    category: Array.from(new Set([raw, leaf, ...segments])),
    projectGroup: Array.from(new Set([projectGroup, raw, ...segments])),
  };
}

export function resolveSeasonalityFactors(
  lookup: SeasonalityLookup,
  category: string | null | undefined,
  month: number,
): { seasonalityFactor: number; trendFactor: number; matched: boolean } {
  const candidates = buildSeasonalityDimensionCandidates(category);

  for (const dimensionValue of candidates.category) {
    const hit = lookup.get(seasonalityMapKey('category', dimensionValue, month));
    if (hit) return { ...hit, matched: true };
  }

  for (const dimensionValue of candidates.projectGroup) {
    const hit = lookup.get(seasonalityMapKey('project_group', dimensionValue, month));
    if (hit) return { ...hit, matched: true };
  }

  return { seasonalityFactor: 1, trendFactor: 1, matched: false };
}

export async function loadSeasonalityLookup(): Promise<SeasonalityLookup> {
  const rows = await db
    .select({
      dimensionType: salesForecastSeasonality.dimensionType,
      dimensionValue: salesForecastSeasonality.dimensionValue,
      month: salesForecastSeasonality.month,
      seasonalityFactor: salesForecastSeasonality.seasonalityFactor,
      trendFactor: salesForecastSeasonality.trendFactor,
    })
    .from(salesForecastSeasonality);

  const lookup: SeasonalityLookup = new Map();
  for (const row of rows) {
    lookup.set(seasonalityMapKey(row.dimensionType, row.dimensionValue, row.month), {
      seasonalityFactor: Number(row.seasonalityFactor) || 1,
      trendFactor: Number(row.trendFactor) || 1,
    });
  }
  return lookup;
}

export type SalesRowWithWarehouse = {
  saleDate: string;
  qtySold: number;
  warehouseCode: string | null;
};

export function buildReviewItemsForForecast(input: {
  skuId: string;
  skuCode?: string;
  station: string;
  salesRegion?: string;
  platform: string;
  lifecycle: SalesLifecycle;
  baselineDailyAvg?: number;
  suggestedDailyAvg: number;
  hasEnoughHistory: boolean;
  categoryTrendApplied: boolean;
  categoryTrendFactor?: number;
  seasonalityWasClipped?: boolean;
  profileClass?: ProfileClass;
  volumeTier?: 'core' | 'mid' | 'tail';
  maxHorizonMonthIndex?: number;
}): ReviewItemDraft[] {
  const skuLabel = input.skuCode ?? input.skuId;
  const base = {
    skuId: input.skuId,
    station: input.station,
    salesRegion: input.salesRegion ?? 'ALL',
    platform: input.platform,
    suggestedDailyAvg: input.suggestedDailyAvg,
  };
  const items: ReviewItemDraft[] = [];

  if (!input.hasEnoughHistory) {
    items.push({
      ...base,
      issueType: 'missing_history',
      severity: 'info',
      message: `${skuLabel} 历史销量数据不足，请复核低置信度基线预测。`,
    });
  }

  if (input.lifecycle === 'new') {
    items.push({
      ...base,
      issueType: 'missing_history',
      severity: 'warning',
      message: `${skuLabel} 为新品/上架不足 90 天，预测为低置信度，请人工确认或填写预期日均。`,
    });
  }

  if (input.lifecycle === 'growth' || input.lifecycle === 'decline') {
    items.push({
      ...base,
      issueType: 'trend_shift',
      severity: 'warning',
      message: `${skuLabel} 近期销量趋势发生异动，请确认是否有促销、断货或生命周期变化。`,
    });
  }

  if (input.lifecycle === 'stockout_suspected') {
    items.push({
      ...base,
      issueType: 'stockout_suspected',
      severity: 'warning',
      message: `${skuLabel} 可能存在断货抑制的需求，请复核建议日均销量。`,
    });
  }

  if (input.seasonalityWasClipped && input.categoryTrendFactor != null && input.categoryTrendFactor !== 1) {
    items.push({
      ...base,
      issueType: 'category_deviation',
      severity:
        input.lifecycle === 'growth' || input.lifecycle === 'decline' ? 'warning' : 'info',
      message: `${skuLabel} 品类趋势系数 ${input.categoryTrendFactor.toFixed(
        2,
      )} 已裁剪至合理区间，请结合品类需求复核预测。`,
    });
  } else if (
    input.categoryTrendApplied === false &&
    input.categoryTrendFactor != null &&
    input.categoryTrendFactor !== 1
  ) {
    items.push({
      ...base,
      issueType: 'category_deviation',
      severity: 'warning',
      message: `${skuLabel} 品类趋势系数 ${input.categoryTrendFactor.toFixed(
        2,
      )} 未自动应用，请结合品类需求复核预测。`,
    });
  }

  if (
    input.profileClass === 'A' &&
    input.volumeTier === 'core' &&
    (input.maxHorizonMonthIndex ?? 99) <= 2
  ) {
    items.push({
      ...base,
      issueType: 'precision_review',
      severity: 'critical',
      message: `${skuLabel} 为 A·常青款·主力，近 3 月预测需强制复核后方可发布。`,
    });
  }

  return items;
}

export function formatTrendMonthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** 最近 N 个自然月（含 end 当月），返回 YYYY-MM 升序 */
export function monthKeysEndingAt(year: number, month: number, count: number): string[] {
  const safeCount = Math.max(1, Math.floor(count));
  const keys: string[] = [];
  let y = year;
  let m = month;

  for (let index = 0; index < safeCount; index++) {
    keys.unshift(formatTrendMonthKey(y, m));
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
  }

  return keys;
}

/** 为日历月 1–12 选取季节系数锚点：当月用 asOf 年月（含未完结销量） */
export function resolveSeasonalityAnchor(
  refYear: number,
  refMonth: number,
  calendarMonth: number,
): { endYear: number; endMonth: number } {
  if (calendarMonth === refMonth) {
    return { endYear: refYear, endMonth: refMonth };
  }
  if (calendarMonth < refMonth) {
    return { endYear: refYear, endMonth: calendarMonth };
  }
  return { endYear: refYear - 1, endMonth: calendarMonth };
}

export type SeasonalityFactorAtAnchor = {
  seasonalityFactor: number;
  trendFactor: number;
  combinedFactor: number;
  wasClipped: boolean;
};

/** 以绝对月 (endYear,endMonth) 为锚点测算季节/趋势/综合系数（保守：6月季节窗 + 3v3趋势） */
export function computeSeasonalityFactorAtAnchor(
  qtyByMonth: Map<string, number>,
  endYear: number,
  endMonth: number,
): SeasonalityFactorAtAnchor {
  const recentKeys = monthKeysEndingAt(endYear, endMonth, SEASONALITY_WINDOW_MONTHS);
  const recentQtys = recentKeys.map((key) => qtyByMonth.get(key) ?? 0);
  const recentAvg = recentQtys.reduce((sum, qty) => sum + qty, 0) / recentKeys.length;

  const lastYearQtys = recentKeys
    .map((key) => {
      const [yearText, monthText] = key.split('-');
      const lastYearKey = `${Number(yearText) - 1}-${monthText}`;
      return qtyByMonth.get(lastYearKey) ?? 0;
    })
    .filter((qty) => qty > 0);

  const lastYearAvg =
    lastYearQtys.length > 0
      ? lastYearQtys.reduce((a, b) => a + b, 0) / lastYearQtys.length
      : 0;

  const seasonalityFactor =
    lastYearQtys.length >= SEASONALITY_MIN_POSITIVE_MONTHS &&
    recentAvg >= SEASONALITY_MIN_MONTH_QTY / SEASONALITY_WINDOW_MONTHS &&
    lastYearAvg > 0 &&
    recentAvg > 0
      ? roundFactor(recentAvg / lastYearAvg)
      : 1;

  const recentTrendKeys = monthKeysEndingAt(endYear, endMonth, SEASONALITY_TREND_RECENT_MONTHS);
  const priorEndDate = new Date(Date.UTC(endYear, endMonth - 1 - SEASONALITY_TREND_RECENT_MONTHS, 1));
  const priorTrendKeys = monthKeysEndingAt(
    priorEndDate.getUTCFullYear(),
    priorEndDate.getUTCMonth() + 1,
    SEASONALITY_TREND_RECENT_MONTHS,
  );

  const recentTrendAvg =
    recentTrendKeys.reduce((sum, key) => sum + (qtyByMonth.get(key) ?? 0), 0) /
    recentTrendKeys.length;
  const priorTrendQtys = priorTrendKeys.map((key) => qtyByMonth.get(key) ?? 0);
  const priorPositive = priorTrendQtys.filter((qty) => qty > 0);
  const priorTrendAvg =
    priorPositive.length >= SEASONALITY_MIN_POSITIVE_MONTHS
      ? priorPositive.reduce((a, b) => a + b, 0) / priorPositive.length
      : 0;

  const trendFactor =
    priorTrendAvg >= SEASONALITY_MIN_MONTH_QTY / SEASONALITY_TREND_RECENT_MONTHS &&
    recentTrendAvg > 0 &&
    priorTrendAvg > 0
      ? roundFactor(recentTrendAvg / priorTrendAvg)
      : 1;

  const rawCombined = seasonalityFactor * trendFactor;
  const resolved = resolveConservativeCategoryFactor(rawCombined);

  return {
    seasonalityFactor,
    trendFactor,
    combinedFactor: resolved.factor,
    wasClipped: resolved.wasClipped,
  };
}

export function computeSeasonalityFactors(
  rows: MonthlyTrendRow[],
  asOf: Date = new Date(),
): SeasonalityFactorDraft[] {
  const refYear = asOf.getUTCFullYear();
  const refMonth = asOf.getUTCMonth() + 1;

  const grouped = new Map<string, MonthlyTrendRow[]>();
  for (const row of rows) {
    const key = `${row.dimensionType}::${row.dimensionValue}`;
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }

  const factors: SeasonalityFactorDraft[] = [];
  for (const groupRows of grouped.values()) {
    if (!groupRows.length) continue;

    const qtyByMonth = new Map<string, number>();
    for (const row of groupRows) {
      qtyByMonth.set(row.month, (qtyByMonth.get(row.month) ?? 0) + row.qtySold);
    }

    const { dimensionType, dimensionValue } = groupRows[0]!;

    for (let calendarMonth = 1; calendarMonth <= 12; calendarMonth++) {
      const { endYear, endMonth } = resolveSeasonalityAnchor(refYear, refMonth, calendarMonth);
      const atAnchor = computeSeasonalityFactorAtAnchor(qtyByMonth, endYear, endMonth);

      factors.push({
        dimensionType,
        dimensionValue,
        month: calendarMonth,
        seasonalityFactor: atAnchor.seasonalityFactor,
        trendFactor: atAnchor.trendFactor,
      });
    }
  }

  return factors;
}

export function filterSalesRowsByStation<T extends { warehouseCode: string | null }>(
  rows: T[],
  station: string,
  warehouseStationByCode: Map<string, string>,
): T[] {
  if (isForecastGlobalStation(station)) {
    return rows;
  }
  const targetStation = station.toUpperCase();
  return rows.filter((row) => {
    const warehouseCode = row.warehouseCode?.trim();
    if (!warehouseCode) {
      return true;
    }
    return warehouseStationByCode.get(warehouseCode) === targetStation;
  });
}

/** 按品类 leaf 取同品类 SKU recent90 中位数，作为新品/缺历史 SKU 的参考日均 */
export function computeCategoryReferenceBySku(
  skuRows: Array<{ id: string; category: string | null }>,
  recent90BySkuId: Map<string, number>,
): Map<string, number> {
  const valuesByCategory = new Map<string, number[]>();

  for (const sku of skuRows) {
    const recent90 = recent90BySkuId.get(sku.id) ?? 0;
    if (recent90 <= 0) continue;

    const candidates = buildSeasonalityDimensionCandidates(sku.category);
    const key = candidates.category[0] ?? candidates.projectGroup[0];
    if (!key) continue;

    const list = valuesByCategory.get(key) ?? [];
    list.push(recent90);
    valuesByCategory.set(key, list);
  }

  const medianByCategory = new Map<string, number>();
  for (const [key, values] of valuesByCategory) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
    medianByCategory.set(key, roundDaily(median));
  }

  const result = new Map<string, number>();
  for (const sku of skuRows) {
    const candidates = buildSeasonalityDimensionCandidates(sku.category);
    for (const key of [...candidates.category, ...candidates.projectGroup]) {
      const ref = medianByCategory.get(key);
      if (ref != null && ref > 0) {
        result.set(sku.id, ref);
        break;
      }
    }
  }

  return result;
}

export function buildReviewItemIdentity(
  versionId: string,
  item: Pick<ReviewItemDraft, 'skuId' | 'station' | 'salesRegion' | 'platform' | 'issueType'>,
): ReviewItemIdentity {
  return {
    versionId,
    skuId: item.skuId,
    station: item.station,
    salesRegion: item.salesRegion ?? 'ALL',
    platform: item.platform,
    issueType: item.issueType,
  };
}

export function buildReviewItemKey(input: ReviewItemIdentity): string {
  return [
    input.versionId,
    input.skuId,
    input.station,
    input.salesRegion,
    input.platform,
    input.issueType,
  ].join('::');
}

export function computeAgeDaysFromFirstSale(
  firstSaleDate: string | null | undefined,
  today: Date,
): number {
  if (!firstSaleDate) return 0;
  const diffMs = Date.parse(toDateOnly(today)) - Date.parse(String(firstSaleDate).slice(0, 10));
  if (!Number.isFinite(diffMs)) return 0;
  return Math.max(0, Math.floor(diffMs / 86_400_000));
}

export async function createForecastSourceBatch(input: {
  dailyFileName?: string;
  monthlyFileName?: string;
  dailyStartDate?: string | Date | null;
  dailyEndDate?: string | Date | null;
  monthlyStartMonth?: string;
  monthlyEndMonth?: string;
  skuCount: number;
  rowCount: number;
  createdBy?: string;
}) {
  const [row] = await db
    .insert(salesForecastSourceBatches)
    .values({
      batchNo: buildForecastSourceBatchNo(),
      dailyFileName: input.dailyFileName,
      monthlyFileName: input.monthlyFileName,
      dailyStartDate: formatDateOnly(input.dailyStartDate),
      dailyEndDate: formatDateOnly(input.dailyEndDate),
      monthlyStartMonth: input.monthlyStartMonth,
      monthlyEndMonth: input.monthlyEndMonth,
      skuCount: input.skuCount,
      rowCount: input.rowCount,
      status: 'parsed',
      createdBy: input.createdBy,
    })
    .returning();

  return row;
}

export async function upsertSeasonalityFactors(
  batchId: string,
  factors: SeasonalityFactorDraft[],
) {
  let upserted = 0;
  for (const factor of factors) {
    const [existing] = await db
      .select({ id: salesForecastSeasonality.id })
      .from(salesForecastSeasonality)
      .where(
        and(
          eq(salesForecastSeasonality.dimensionType, factor.dimensionType),
          eq(salesForecastSeasonality.dimensionValue, factor.dimensionValue),
          eq(salesForecastSeasonality.month, factor.month),
        ),
      )
      .limit(1);

    const values = {
      seasonalityFactor: String(factor.seasonalityFactor),
      trendFactor: String(factor.trendFactor),
      sourceBatchId: batchId,
      updatedAt: new Date(),
    };

    if (existing) {
      await db
        .update(salesForecastSeasonality)
        .set(values)
        .where(eq(salesForecastSeasonality.id, existing.id));
    } else {
      await db.insert(salesForecastSeasonality).values({
        dimensionType: factor.dimensionType,
        dimensionValue: factor.dimensionValue,
        month: factor.month,
        ...values,
      });
    }
    upserted++;
  }

  return { upserted };
}

async function purgeSkuForecastScopeForVersion(versionId: string, skuIds: string[]): Promise<void> {
  if (!skuIds.length) return;
  await db
    .delete(salesForecastReviewItems)
    .where(
      and(
        eq(salesForecastReviewItems.versionId, versionId),
        inArray(salesForecastReviewItems.skuId, skuIds),
      ),
    );
  await db
    .delete(salesForecastMonthly)
    .where(
      and(eq(salesForecastMonthly.versionId, versionId), inArray(salesForecastMonthly.skuId, skuIds)),
    );
}

/** 删除不在目标地平线内的预测月行（防止更换开始月后残留旧回测月） */
export async function purgeForecastMonthsOutsideHorizon(
  versionId: string,
  horizon: Array<{ forecastYear: number; month: number }>,
): Promise<number> {
  if (!horizon.length) return 0;
  const allowed = new Set(horizon.map((h) => `${h.forecastYear}-${h.month}`));
  const existing = await db
    .selectDistinct({
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
    })
    .from(salesForecastMonthly)
    .where(eq(salesForecastMonthly.versionId, versionId));

  const stale = existing.filter((row) => !allowed.has(`${row.forecastYear}-${row.month}`));
  if (!stale.length) return 0;

  let deleted = 0;
  for (const row of stale) {
    const removed = await db
      .delete(salesForecastMonthly)
      .where(
        and(
          eq(salesForecastMonthly.versionId, versionId),
          eq(salesForecastMonthly.forecastYear, row.forecastYear),
          eq(salesForecastMonthly.month, row.month),
        ),
      )
      .returning({ id: salesForecastMonthly.id });
    deleted += removed.length;
  }
  return deleted;
}

export async function purgeForecastVersionScope(
  versionId: string,
  scope?: { station?: string; platform?: string },
): Promise<{ forecastDeleted: number; accuracyDeleted: number; reviewDeleted: number }> {
  const station = scope?.station?.trim().toUpperCase();
  const platformFilter = resolveForecastPlatformFilter(scope?.platform);

  const forecastConditions = [eq(salesForecastMonthly.versionId, versionId)];
  if (station && !isForecastGlobalStation(station)) {
    forecastConditions.push(eq(salesForecastMonthly.station, station));
  }
  if (platformFilter?.length === 1) {
    forecastConditions.push(eq(salesForecastMonthly.platform, platformFilter[0]));
  } else if (platformFilter && platformFilter.length > 1) {
    forecastConditions.push(
      or(
        inArray(salesForecastMonthly.platform, platformFilter),
        eq(salesForecastMonthly.platform, 'ALL'),
      )!,
    );
  }

  const accuracyConditions = [eq(forecastAccuracyMonthly.versionId, versionId)];
  if (station && !isForecastGlobalStation(station)) {
    accuracyConditions.push(eq(forecastAccuracyMonthly.station, station));
  }
  if (platformFilter?.length === 1) {
    accuracyConditions.push(eq(forecastAccuracyMonthly.platform, platformFilter[0]));
  } else if (platformFilter && platformFilter.length > 1) {
    accuracyConditions.push(
      or(
        inArray(forecastAccuracyMonthly.platform, platformFilter),
        eq(forecastAccuracyMonthly.platform, 'ALL'),
      )!,
    );
  }

  const reviewDeleted = await db
    .delete(salesForecastReviewItems)
    .where(eq(salesForecastReviewItems.versionId, versionId))
    .returning({ id: salesForecastReviewItems.id });

  const forecastDeleted = await db
    .delete(salesForecastMonthly)
    .where(and(...forecastConditions))
    .returning({ id: salesForecastMonthly.id });

  const accuracyDeleted = await db
    .delete(forecastAccuracyMonthly)
    .where(and(...accuracyConditions))
    .returning({ id: forecastAccuracyMonthly.id });

  return {
    forecastDeleted: forecastDeleted.length,
    accuracyDeleted: accuracyDeleted.length,
    reviewDeleted: reviewDeleted.length,
  };
}

/** 全量基线生成时按平台/版本清空旧行；单 SKU 重算仅 purgeSkuScope，不得清空整版。 */
export function resolveBaselinePurgePlatformScope(input: {
  purgeSkuScope?: boolean;
  platformCount: number;
  platformIndex?: number;
}): 'all' | 'current' | undefined {
  if (input.purgeSkuScope) return undefined;
  if (input.platformCount === 1) return 'current';
  if (input.platformIndex === 0) return 'all';
  return undefined;
}

/**
 * 是否整版删除地平线外月份。
 * 单 SKU 重算（purgeSkuScope）禁止整版清理——否则会把其它 SKU 的历史/回测月一并删光。
 * 全量生成仅在开始月实际变更时清理旧回测月。
 */
export function shouldPurgeMonthsOutsideHorizon(input: {
  previousStartMonth: string | null | undefined;
  nextStartMonth: string;
  purgeSkuScope?: boolean;
}): boolean {
  if (input.purgeSkuScope) return false;
  const prev = input.previousStartMonth?.trim() || null;
  const next = input.nextStartMonth.trim();
  return prev !== next;
}

/** 单 SKU 写入已有草稿时：未显式传 startMonth 则沿用版本上的开始月，避免被默认成「当月」 */
export function resolveBaselineStartMonthForVersion(input: {
  requestedStartMonth?: string | null;
  versionStartMonth?: string | null;
  purgeSkuScope?: boolean;
}): string | undefined {
  const requested = input.requestedStartMonth?.trim();
  if (requested) return requested;
  if (input.purgeSkuScope) {
    const existing = input.versionStartMonth?.trim();
    return existing || undefined;
  }
  return undefined;
}

import { assertForecastWriteAllowed } from './forecast-reset.js';

export async function generateBaselineForecastVersion(input: {
  station?: string;
  platform?: string;
  projectGroup?: string;
  projectGroups?: string[];
  skuCode?: string;
  versionName?: string;
  monthCount?: number;
  today?: Date | string;
  startMonth?: string;
  createdBy?: string;
  /** legacy | monthly_abcd；默认读 FORECAST_ALGO_MODE */
  algoMode?: ForecastAlgoMode;
  /** 走步回测：不复用同名 draft，始终新建版本 */
  forceNewVersion?: boolean;
  /** 走步 --replace：在已有版本上继续生成 */
  existingVersionId?: string;
  /** 重算时保留 manual/adjustReason；正式草稿全量重算默认 true */
  preserveCalibrations?: boolean;
  /** 柔性窗偏差校正；默认读 forecast-calibration.json */
  flexBiasShadow?: boolean;
  /** 类目季节指数。默认 shadow，不改变预测值。 */
  seasonalIndexMode?: SeasonalIndexMode;
  /** 默认 true：生成时跳过配件 SKU */
  excludeAccessories?: boolean;
}) {
  assertForecastWriteAllowed();
  const result = await generateBaselineForecastVersionForStation({
    ...input,
    station: resolveForecastGenerationStation(input.station),
    useGlobalVersion: true,
    existingVersionId: input.existingVersionId,
    purgeSkuScope: Boolean(input.skuCode?.trim()),
    forceNewVersion: input.forceNewVersion,
  });
  return result;
}

async function generateBaselineForecastVersionForStation(input: {
  station: string;
  platform?: string;
  projectGroup?: string;
  projectGroups?: string[];
  skuCode?: string;
  versionName?: string;
  monthCount?: number;
  today?: Date | string;
  startMonth?: string;
  createdBy?: string;
  algoMode?: ForecastAlgoMode;
  existingVersionId?: string;
  preserveCalibrations?: boolean;
  useGlobalVersion?: boolean;
  purgeSkuScope?: boolean;
  forceNewVersion?: boolean;
  flexBiasShadow?: boolean;
  seasonalIndexMode?: SeasonalIndexMode;
  excludeAccessories?: boolean;
}) {
  const seasonalIndexMode = input.seasonalIndexMode ?? resolveSeasonalIndexMode();
  const effectiveAlgoMode = input.algoMode ?? resolveForecastAlgoMode();
  const isV42 = isAllCatV42AlgoMode(effectiveAlgoMode);
  const isV50 = isAllCatV50AlgoMode(effectiveAlgoMode);
  const v50ContextHolder: { value?: AllCatV50Context | null } = {};
  const platforms = resolveBaselineForecastPlatforms(input.platform);
  const finish = async (
    result: Awaited<ReturnType<typeof generateBaselineForStationPlatform>>,
  ) => {
    if (seasonalIndexMode !== 'off') {
      try {
        const asOf = input.today instanceof Date ? input.today : input.today ? new Date(input.today) : new Date();
        const cap = effectiveRecentWindowEnd(asOf);
        const context = await buildSeasonalIndexContext({ historyCapEnd: cap });
        await persistSeasonalIndexSnapshot(context);
      } catch (err) {
        console.warn(
          '[forecast] seasonal index snapshot skipped:',
          err instanceof Error ? err.message : err,
        );
      }
    }
    if (result.version?.id) {
      const asOf = input.today instanceof Date ? input.today : input.today ? new Date(input.today) : new Date();
      const historyCapEnd = effectiveRecentWindowEnd(asOf);
      const startMonth = result.version.startMonth ?? input.startMonth;
      // V4.2 / V5.0 模型单品自校准、可审计：不做后台影子落地或整盘比例重塑
      if (isV42 || isV50) {
        const ready = await setForecastVersionPipelineStatus(result.version.id, 'ready');
        if (ready) result.version = ready;
      } else if (shouldRunShadowLandingAfterGenerate(seasonalIndexMode)) {
        try {
          await setForecastVersionPipelineStatus(result.version.id, 'landing');
          await applyShadowLandingPipeline({
            versionId: result.version.id,
            startMonth,
            historyCapEnd,
          });
          const ready = await setForecastVersionPipelineStatus(result.version.id, 'ready');
          if (ready) result.version = ready;
        } catch (err) {
          console.warn(
            '[forecast] shadow landing pipeline skipped:',
            err instanceof Error ? err.message : err,
          );
          await setForecastVersionPipelineStatus(result.version.id, 'failed').catch(() => undefined);
        }
      } else if (shouldRunSiReshapeAfterGenerate(seasonalIndexMode)) {
        // mode=on：系统日均已含季节，仅做组合重塑
        try {
          await setForecastVersionPipelineStatus(result.version.id, 'landing');
          await applyStationSiPortfolioReshape({
            versionId: result.version.id,
            historyCapEnd,
            startMonth,
          });
          const ready = await setForecastVersionPipelineStatus(result.version.id, 'ready');
          if (ready) result.version = ready;
        } catch (err) {
          console.warn(
            '[forecast] SI portfolio reshape skipped:',
            err instanceof Error ? err.message : err,
          );
          await setForecastVersionPipelineStatus(result.version.id, 'failed').catch(() => undefined);
        }
      } else {
        const ready = await setForecastVersionPipelineStatus(result.version.id, 'ready');
        if (ready) result.version = ready;
      }
    }
    return result;
  };

  if (platforms.length === 1) {
    const regionBuckets = await resolveSalesRegionBuckets();
    return finish(await generateBaselineForPlatformRegions({
      ...input,
      seasonalIndexMode,
      v50ContextHolder,
      platform: platforms[0]!,
      regionBuckets,
      purgePlatformScope: resolveBaselinePurgePlatformScope({
        purgeSkuScope: input.purgeSkuScope,
        platformCount: 1,
      }),
    }));
  }

  let versionId = input.existingVersionId;
  let lastResult: Awaited<ReturnType<typeof generateBaselineForStationPlatform>> | undefined;
  let totalForecastRows = 0;
  let totalReviewRows = 0;
  let mergedRegenSummary: ForecastRegenSummary | undefined;
  const mergedEligibilityStats = emptyEligibilityStats();
  const regionBuckets = await resolveSalesRegionBuckets();

  for (let index = 0; index < platforms.length; index++) {
    const platform = platforms[index]!;
    const part = await generateBaselineForPlatformRegions({
      ...input,
      seasonalIndexMode,
      v50ContextHolder,
      platform,
      regionBuckets,
      existingVersionId: versionId ?? lastResult?.version.id,
      purgeSkuScope: Boolean(input.purgeSkuScope) && index === 0,
      purgePlatformScope: resolveBaselinePurgePlatformScope({
        purgeSkuScope: input.purgeSkuScope,
        platformCount: platforms.length,
        platformIndex: index,
      }),
    });
    versionId = part.version.id;
    lastResult = part;
    totalForecastRows += part.forecastRows;
    totalReviewRows += part.reviewRows;
    if (part.eligibilityStats) {
      mergedEligibilityStats.eligible += part.eligibilityStats.eligible;
      mergedEligibilityStats.skipped += part.eligibilityStats.skipped;
      for (const tier of ['core', 'mid', 'tail'] as const) {
        mergedEligibilityStats.byTier[tier] += part.eligibilityStats.byTier[tier];
      }
    }
    if (part.regenSummary) {
      mergedRegenSummary = mergedRegenSummary
        ? mergeForecastRegenSummary(mergedRegenSummary, part.regenSummary)
        : { ...part.regenSummary };
    }
  }

  if (!lastResult) {
    throw new Error('无法生成预测：未配置可用平台');
  }

  return finish({
    version: lastResult.version,
    forecastRows: totalForecastRows,
    reviewRows: totalReviewRows,
    eligibilityStats: mergedEligibilityStats,
    platformsGenerated: [...platforms],
    regenSummary: mergedRegenSummary,
  });
}

async function resolveSalesRegionBuckets() {
  try {
    const tables = await loadRegionMappingTables(db);
    return buildSalesRegionBuckets(tables);
  } catch (err) {
    // 映射表未就绪时退化为单一 UNMAPPED 桶（全部销量归 UNMAPPED），不阻断生成
    console.warn(
      '[forecast] region mapping tables unavailable, falling back to UNMAPPED bucket:',
      err instanceof Error ? err.message : err,
    );
    return [{ region: 'UNMAPPED' as const }];
  }
}

/**
 * 对一个 platform 跨销售区域生成叶子。purgePlatformScope 仅传给首个区域，
 * 由 purgeForecastVersionScope(station=ALL) 一次性清掉该 platform 旧行（含遗留 ALL 行）。
 */
async function generateBaselineForPlatformRegions(input: {
  station: string;
  platform: string;
  regionBuckets: ReturnType<typeof buildSalesRegionBuckets>;
  projectGroup?: string;
  projectGroups?: string[];
  skuCode?: string;
  versionName?: string;
  monthCount?: number;
  today?: Date | string;
  startMonth?: string;
  createdBy?: string;
  algoMode?: ForecastAlgoMode;
  existingVersionId?: string;
  useGlobalVersion?: boolean;
  purgeSkuScope?: boolean;
  purgePlatformScope?: 'all' | 'current';
  forceNewVersion?: boolean;
  flexBiasShadow?: boolean;
  seasonalIndexMode?: SeasonalIndexMode;
  excludeAccessories?: boolean;
  preserveCalibrations?: boolean;
  v50ContextHolder?: { value?: AllCatV50Context | null };
}) {
  let versionId = input.existingVersionId;
  let lastResult: Awaited<ReturnType<typeof generateBaselineForStationPlatform>> | undefined;
  let totalForecastRows = 0;
  let totalReviewRows = 0;
  let mergedRegenSummary: ForecastRegenSummary | undefined;
  const mergedEligibilityStats = emptyEligibilityStats();
  const generatedRegions: string[] = [];
  const regionMappingTables = await loadRegionMappingTables(db);
  let platformDailyUnfiltered: Map<string, DailySalesPoint[]> | undefined;
  let platformDailyAllUnfiltered: Map<string, DailySalesPoint[]> | undefined;

  for (let regionIndex = 0; regionIndex < input.regionBuckets.length; regionIndex++) {
    const bucket = input.regionBuckets[regionIndex]!;
    const part = await generateBaselineForStationPlatform({
      ...input,
      seasonalIndexMode: input.seasonalIndexMode,
      v50ContextHolder: input.v50ContextHolder,
      platform: input.platform,
      region: bucket.region,
      stationIn: bucket.stationIn,
      stationNotIn: bucket.stationNotIn,
      regionMappingTables,
      platformDailyUnfiltered,
      platformDailyAllUnfiltered,
      onPlatformDailyLoaded: (maps) => {
        platformDailyUnfiltered = maps.daily;
        platformDailyAllUnfiltered = maps.dailyAll;
      },
      existingVersionId: versionId ?? lastResult?.version.id,
      purgeSkuScope: Boolean(input.purgeSkuScope) && regionIndex === 0,
      purgePlatformScope: regionIndex === 0 ? input.purgePlatformScope : undefined,
    });
    versionId = part.version.id;
    lastResult = part;
    totalForecastRows += part.forecastRows;
    totalReviewRows += part.reviewRows;
    if (part.forecastRows > 0) generatedRegions.push(bucket.region);
    if (part.eligibilityStats) {
      mergedEligibilityStats.eligible += part.eligibilityStats.eligible;
      mergedEligibilityStats.skipped += part.eligibilityStats.skipped;
      for (const tier of ['core', 'mid', 'tail'] as const) {
        mergedEligibilityStats.byTier[tier] += part.eligibilityStats.byTier[tier];
      }
    }
    if (part.regenSummary) {
      mergedRegenSummary = mergedRegenSummary
        ? mergeForecastRegenSummary(mergedRegenSummary, part.regenSummary)
        : { ...part.regenSummary };
    }
  }

  // 本平台结束即可回收；下一平台会重新加载。区域之间仍复用这两份。
  platformDailyUnfiltered = undefined;
  platformDailyAllUnfiltered = undefined;

  if (!lastResult) {
    throw new Error('无法生成预测：未配置可用区域');
  }

  return {
    version: lastResult.version,
    forecastRows: totalForecastRows,
    reviewRows: totalReviewRows,
    eligibilityStats: mergedEligibilityStats,
    platformsGenerated: [input.platform],
    regionsGenerated: generatedRegions,
    regenSummary: mergedRegenSummary,
  };
}

async function generateBaselineForStationPlatform(input: {
  station: string;
  platform: string;
  projectGroup?: string;
  projectGroups?: string[];
  skuCode?: string;
  versionName?: string;
  monthCount?: number;
  today?: Date | string;
  startMonth?: string;
  createdBy?: string;
  algoMode?: ForecastAlgoMode;
  existingVersionId?: string;
  preserveCalibrations?: boolean;
  useGlobalVersion?: boolean;
  purgeSkuScope?: boolean;
  purgePlatformScope?: 'all' | 'current';
  forceNewVersion?: boolean;
  flexBiasShadow?: boolean;
  seasonalIndexMode?: SeasonalIndexMode;
  excludeAccessories?: boolean;
  /** 销售区域叶子；新基线写入 salesRegion=region, station='ALL' */
  region?: string;
  /** 仅包含这些站点（归一后精确匹配）；空表示不限 */
  stationIn?: string[];
  /** 排除这些站点（用于 UNMAPPED 桶） */
  stationNotIn?: string[];
  regionMappingTables?: RegionMappingTables;
  platformDailyUnfiltered?: Map<string, DailySalesPoint[]>;
  platformDailyAllUnfiltered?: Map<string, DailySalesPoint[]>;
  onPlatformDailyLoaded?: (maps: {
    daily: Map<string, DailySalesPoint[]>;
    dailyAll: Map<string, DailySalesPoint[]>;
  }) => void;
  v50ContextHolder?: { value?: AllCatV50Context | null };
}) {
  const station = resolveForecastGenerationStation(input.station);
  const platform = normalizeSalesPlatform(input.platform);
  const salesRegion = (input.region ?? 'ALL').toUpperCase();
  const projectGroupFilters = resolveProjectGroupFilters(input);
  const skuCodes = splitForecastSkuCodes(input.skuCode);
  let version = input.existingVersionId ? await getForecastVersionById(input.existingVersionId) : null;
  if (input.existingVersionId && !version) {
    throw new Error('Forecast version not found');
  }
  if (!version) {
    version = input.versionName
      ? await findOrCreateDraftVersionByName({
          versionName: input.versionName,
          station: input.useGlobalVersion ? undefined : station,
          createdBy: input.createdBy,
          reuseExisting: !input.forceNewVersion,
        })
      : input.forceNewVersion
        ? await getOrCreateDraftVersion({
            versionName: input.versionName,
            station: input.useGlobalVersion ? undefined : station,
            createdBy: input.createdBy,
          })
        : await findOrCreateDraftVersionForImport(input.useGlobalVersion ? undefined : station);
  }
  const excludeAccessories =
    input.excludeAccessories !== undefined
      ? input.excludeAccessories !== false
      : version.excludeAccessories !== false;
  const { startMonth, asOf: today } = resolveBaselineGenerationAsOf({
    startMonth: resolveBaselineStartMonthForVersion({
      requestedStartMonth: input.startMonth,
      versionStartMonth: version.startMonth,
      purgeSkuScope: input.purgeSkuScope,
    }),
    today: input.today,
  });
  const preserveCalibrations = resolvePreserveCalibrationsOnRegen({
    preserveCalibrations: input.preserveCalibrations,
    existingVersionId: input.existingVersionId ?? version.id,
    purgeSkuScope: input.purgeSkuScope,
    startMonth,
    now: today,
  });
  const regenTouchedKeys = preserveCalibrations ? new Set<string>() : undefined;
  const regenSummary = preserveCalibrations ? emptyForecastRegenSummary() : undefined;
  const algoMode = input.algoMode ?? resolveForecastAlgoMode();
  const useMonthlyAbcd = isMonthlyAbcdAlgoMode(algoMode);
  const useAllCatV41 = isAllCatV41AlgoMode(algoMode);
  const useAllCatV42 = isAllCatV42AlgoMode(algoMode);
  const useAllCatV50 = isAllCatV50AlgoMode(algoMode);
  const useAllCat = useAllCatV41 || useAllCatV42 || useAllCatV50;
  const flexBiasShadow = input.flexBiasShadow ?? resolveFlexBiasShadowEnabled();
  const calibration = loadForecastCalibrationConfig();
  const profileConfig = calibration.profile;
  const aCoreConfig = calibration.aCore;
  const horizon = buildMonthlyForecastHorizon(today, FORECAST_HORIZON_MONTHS);
  const warehouseStationByCode = await loadWarehouseStationMap();
  {
    const previousStartMonth = version.startMonth ?? null;
    const [updated] = await db
      .update(salesForecastVersions)
      .set({
        startMonth,
        excludeAccessories,
        pipelineStatus: 'generating',
        updatedAt: new Date(),
      })
      .where(eq(salesForecastVersions.id, version.id))
      .returning();
    if (updated) version = updated;
    // 全量生成且开始月变更时清掉版本内旧回测月；单 SKU 重算不得整版 purge
    if (
      shouldPurgeMonthsOutsideHorizon({
        previousStartMonth,
        nextStartMonth: startMonth,
        purgeSkuScope: input.purgeSkuScope,
      })
    ) {
      await purgeForecastMonthsOutsideHorizon(version.id, horizon);
    }
  }
  if (!useMonthlyAbcd && !useAllCat) {
    await rebuildSeasonalityFromSalesHistoryMonthly({ createdBy: input.createdBy, asOf: today }).catch((err) => {
      console.warn('[forecast] seasonality rebuild skipped:', err instanceof Error ? err.message : err);
    });
  }
  const seasonalityLookup =
    useMonthlyAbcd || useAllCat ? new Map() : await loadSeasonalityLookup();
  let skuRows = await db
    .select({
      id: skus.id,
      code: skus.code,
      category: skus.category,
      projectGroup: skus.projectGroup,
      productCategory: skus.productCategory,
      salesCountry: skus.salesCountry,
      forceForecast: skus.forceForecast,
      skuKind: skus.skuKind,
    })
    .from(skus)
    .where(eq(skus.isActive, true));

  if (projectGroupFilters.length) {
    skuRows = skuRows.filter((sku) =>
      skuMatchesAnyProjectGroupFilter(sku.projectGroup, projectGroupFilters),
    );
  }

  if (skuCodes.length) {
    const wanted = new Set(skuCodes);
    skuRows = skuRows.filter((sku) => wanted.has(sku.code.trim().toUpperCase()));
    const found = new Set(skuRows.map((sku) => sku.code.trim().toUpperCase()));
    const missing = skuCodes.filter((code) => !found.has(code));
    if (missing.length) {
      throw new Error(`SKU ${missing.join('、')} 不存在、未启用，或与所选项目组不匹配`);
    }
    if (
      excludeAccessories &&
      skuRows.every((sku) => isAccessorySku({ code: sku.code, skuKind: sku.skuKind }))
    ) {
      const label = skuCodes.length === 1 ? `SKU ${skuCodes[0]}` : '所选 SKU';
      throw new Error(
        `${label} 为配件（编码变化段含 P，或主数据标记为配件），不参与本次销售预测`,
      );
    }
  }

  if (excludeAccessories) {
    skuRows = skuRows.filter((sku) => !isAccessorySku({ code: sku.code, skuKind: sku.skuKind }));
  }

  if (!preserveCalibrations) {
    if (!input.purgeSkuScope) {
      if (input.purgePlatformScope === 'all') {
        await purgeForecastVersionScope(version.id, { station, platform: 'ALL' });
      } else if (input.purgePlatformScope === 'current') {
        await purgeForecastVersionScope(version.id, { station, platform });
      }
    }

    if (input.purgeSkuScope && skuRows.length > 0) {
      await purgeSkuForecastScopeForVersion(
        version.id,
        skuRows.map((sku) => sku.id),
      );
    }
  }

  let forecastRows = 0;
  let reviewRows = 0;
  const highValueCandidates: Array<{
    skuId: string;
    skuCode: string;
    recent90Total: number;
    suggestedDailyAvg: number;
  }> = [];

  const recentWindowEnd = effectiveRecentWindowEnd(today);
  // 全平台日销只覆盖 peer 近端：起点与 recent30Since 同一天，终点是本次 asOf。
  const recent30Since = addDays(recentWindowEnd, -29);
  const allChannelFrom = allChannelPeerLookbackFrom(recentWindowEnd);
  /**
   * 批量地平线冻结特征截止（上月末）。过去开始月回测同样需要：
   * 严格无泄漏靠 today/recentWindowEnd 截断历史；若省略 historyCapEnd，
   * 后续月会把未加载月份当 0 销，导致 forecastDaily≤0 被跳过。
   */
  const historyCapEnd = recentWindowEnd;
  const seasonalIndexMode = input.seasonalIndexMode ?? resolveSeasonalIndexMode();
  const seasonalContext = useAllCat && seasonalIndexMode !== 'off'
    ? await buildSeasonalIndexContext({ historyCapEnd })
    : null;
  const categoryTrendContext = useAllCatV42 || useAllCatV50
    ? await buildCategoryTrendContext({ historyCapEnd })
    : null;
  const lookbackFrom = toDateOnly(addDays(today, -DEFAULT_SALES_HISTORY_LOOKBACK_DAYS));
  const lookbackTo = toDateOnly(today);
  const skuIds = skuRows.map((sku) => sku.id);
  const stationFilter = {
    stationIn: input.stationIn,
    stationNotIn: input.stationNotIn,
  };
  const tables = input.regionMappingTables ?? (await loadRegionMappingTables(db));
  let v50Context: AllCatV50Context | null = null;
  if (useAllCatV50) {
    if (input.v50ContextHolder && input.v50ContextHolder.value !== undefined) {
      v50Context = input.v50ContextHolder.value;
    } else {
      try {
        v50Context = await buildAllCatV50Context({
          historyCapEnd,
          regionMappingTables: tables,
        });
      } catch (err) {
        console.warn(
          '[forecast-v50] buildAllCatV50Context failed; falling back to V4.2:',
          err instanceof Error ? err.message : err,
        );
        v50Context = null;
      }
      if (input.v50ContextHolder) {
        input.v50ContextHolder.value = v50Context;
      }
    }
  }
  const regionLeafMode = salesRegion !== 'ALL';

  let loadedDailyBySku: Map<string, DailySalesPoint[]>;
  let dailyAllBySku: Map<string, DailySalesPoint[]>;

  if (regionLeafMode) {
    const regionCode = salesRegion as RuntimeRegion;
    const loadFullDailyMaps = async () => {
      const daily = await loadDailySalesBySkuIdsInRange({
        skuIds,
        fromDate: lookbackFrom,
        toDate: lookbackTo,
        platform,
      });
      const dailyAll = useAllCat
        ? await loadDailySalesBySkuIdsInRange({
            skuIds,
            fromDate: allChannelFrom,
            toDate: lookbackTo,
            platform: 'ALL',
          })
        : new Map<string, DailySalesPoint[]>();
      input.onPlatformDailyLoaded?.({ daily, dailyAll });
      return { daily, dailyAll };
    };

    if (input.platformDailyUnfiltered) {
      loadedDailyBySku = filterDailySalesMapByRegion(
        input.platformDailyUnfiltered,
        regionCode,
        tables,
      );
      dailyAllBySku =
        useAllCat && input.platformDailyAllUnfiltered
          ? filterDailySalesMapByRegion(input.platformDailyAllUnfiltered, regionCode, tables)
          : new Map<string, DailySalesPoint[]>();
    } else {
      const { daily, dailyAll } = await loadFullDailyMaps();
      loadedDailyBySku = filterDailySalesMapByRegion(daily, regionCode, tables);
      dailyAllBySku = useAllCat
        ? filterDailySalesMapByRegion(dailyAll, regionCode, tables)
        : new Map<string, DailySalesPoint[]>();
    }
  } else {
    loadedDailyBySku = await loadDailySalesBySkuIdsInRange({
      skuIds,
      fromDate: lookbackFrom,
      toDate: lookbackTo,
      platform,
      ...stationFilter,
    });
    dailyAllBySku = useAllCat
      ? await loadDailySalesBySkuIdsInRange({
          skuIds,
          fromDate: allChannelFrom,
          toDate: lookbackTo,
          platform: 'ALL',
          ...stationFilter,
        })
      : new Map<string, DailySalesPoint[]>();
  }

  const firstSaleBySku = new Map<string, string | null>();

  // 区域桶：从日销按 (saleYear, month) 派生月序列（sales_history_monthly 缺 station 列）
  const monthlyBySku = new Map<string, Array<{ saleYear: number; month: number; qtySold: number }>>();
  for (const [skuId, dailyRows] of loadedDailyBySku) {
    const derived = deriveMonthlyQtyFromDaily(dailyRows);
    if (derived.length) monthlyBySku.set(skuId, derived);
  }
  for (const sku of skuRows) {
    const dailyRows = loadedDailyBySku.get(sku.id) ?? [];
    const firstSale = firstSaleDateFromRows(dailyRows);
    firstSaleBySku.set(sku.id, firstSale);
  }

  // 空区域早退：该 region×platform 在回看窗内无销量，跳过叶子生成
  if (loadedDailyBySku.size === 0 && !skuCodes.length) {
    console.info(
      `[forecast] no daily sales in ${lookbackFrom}..${lookbackTo} for ${platform} region=${salesRegion}; skipped`,
    );
    return {
      version,
      forecastRows: 0,
      reviewRows: 0,
      eligibilityStats: emptyEligibilityStats(),
      platformsGenerated: [platform],
    };
  }
  const dailyBySku = loadedDailyBySku;

  const recent90Since = addDays(recentWindowEnd, -89);
  const recent90BySkuId = new Map<string, number>();

  for (const sku of skuRows) {
    const rawSalesRows = filterSalesRowsByStation(
      dailyBySku.get(sku.id) ?? [],
      station,
      warehouseStationByCode,
    );
    recent90BySkuId.set(sku.id, roundDaily(sumQtySince(rawSalesRows, recent90Since) / 90));
  }

  const categoryRefBySku = computeCategoryReferenceBySku(skuRows, recent90BySkuId);

  const skuPoolSplitDaily = new Map<string, number>();
  let monthlyAbcdCPoolContext: MonthlyAbcdCPoolContext | undefined;
  const skuProfileCache = new Map<
    string,
    ReturnType<typeof resolveSkuProfileSnapshot>
  >();
  const salesTierBySku = new Map<string, SalesTier>();
  const t1SubBySku = new Map<string, T1SubSegment>();
  const cPoolInputs: SkuPoolInput[] = [];

  for (const sku of skuRows) {
    const monthlySalesRows = monthlyBySku.get(sku.id) ?? [];
    const rawMonthlyQty = buildLast12MonthlyQty(monthlySalesRows, recentWindowEnd);
    const recent90DailyAvg = recent90BySkuId.get(sku.id) ?? 0;
    const profile = resolveSkuProfileSnapshot({
      monthlyQty: rawMonthlyQty,
      asOf: recentWindowEnd,
      recent90DailyAvg,
      layer: 'sku',
      config: profileConfig,
    });
    skuProfileCache.set(sku.id, profile);
    const tierResolved = resolveSalesTierSegment(rawMonthlyQty);
    const salesTier = tierResolved.tier;
    salesTierBySku.set(sku.id, salesTier);
    if (salesTier === 'T1_anchor') {
      t1SubBySku.set(sku.id, resolveT1SubSegment(tierResolved.features));
    }
    if (profile.profileClass === 'C') {
      let cleanedForPool = rawMonthlyQty;
      if (useMonthlyAbcd) {
        const rawSalesRows = filterSalesRowsByStation(
          dailyBySku.get(sku.id) ?? [],
          station,
          warehouseStationByCode,
        );
        const firstSaleDate = firstSaleBySku.get(sku.id) ?? null;
        const calendar30 = roundDaily(sumQtySince(rawSalesRows, recent30Since) / 30);
        const salesDays90 = countSalesDaysSince(rawSalesRows, recent90Since);
        const lifecycleForPool = classifySalesLifecycle({
          ageDays: computeAgeDaysFromFirstSale(firstSaleDate, today),
          salesDayRatio90: salesDays90 / 90,
          recent30DailyAvg: calendar30,
          recent90DailyAvg,
          maxZeroRunDays: computeMaxZeroRunDays(rawSalesRows, recent90Since, recentWindowEnd),
        });
        cleanedForPool = unconstrainLast12MonthlyQty({
          monthlyQty: rawMonthlyQty,
          asOf: recentWindowEnd,
          dailySales: rawSalesRows,
          skuMayUnconstrain:
            recent90DailyAvg >= 1 &&
            lifecycleForPool !== 'new' &&
            lifecycleForPool !== 'intermittent',
          firstSaleDate,
        });
      }
      cPoolInputs.push({
        skuId: sku.id,
        skuCode: sku.code,
        category: sku.category,
        station,
        platform,
        monthlyQty: cleanedForPool,
        recent90DailyAvg: recent90BySkuId.get(sku.id) ?? 0,
      });
    }
  }

  if (useMonthlyAbcd) {
    monthlyAbcdCPoolContext = buildMonthlyAbcdCPoolContext(cPoolInputs);
  } else {
    for (const [, poolSkus] of groupLongTailSkusByPool(cPoolInputs)) {
      const sample = poolSkus[0];
      if (!sample) continue;
      const poolKey = buildCategoryPoolKey(sample.category, station, platform);
      const poolDaily = computePoolDailyFromSkus(poolSkus);
      const splits = splitPoolForecastToSkus({
        poolKey,
        station,
        platform,
        categoryPath: sample.category ?? '',
        poolDailyForecast: poolDaily,
        skuRows: poolSkus,
      });
      for (const split of splits) {
        skuPoolSplitDaily.set(split.skuId, split.forecastDailyAvg);
      }
    }
  }

  const forecastDrafts: ForecastMonthlyDraft[] = [];
  const reviewDrafts: ReviewItemDraft[] = [];
  const eligibilityStats = emptyEligibilityStats();
  const generationStartedAt = Date.now();

  for (const sku of skuRows) {
    const rawSalesRows = filterSalesRowsByStation(
      dailyBySku.get(sku.id) ?? [],
      station,
      warehouseStationByCode,
    );
    const monthlySalesRows = monthlyBySku.get(sku.id) ?? [];
    const firstSaleDate = firstSaleBySku.get(sku.id) ?? null;

    const platformLookbackQty = rawSalesRows.reduce((sum, row) => sum + row.qtySold, 0);
    if (platformLookbackQty <= 0 && !(sku.forceForecast ?? false)) {
      continue;
    }

    const calendar90 = roundDaily(sumQtySince(rawSalesRows, recent90Since) / 90);
    const calendar30 = roundDaily(sumQtySince(rawSalesRows, recent30Since) / 30);
    const salesDays90 = countSalesDaysSince(rawSalesRows, recent90Since);
    const salesDays365 = countSalesDaysSince(
      rawSalesRows,
      addDays(recentWindowEnd, -DEFAULT_SALES_HISTORY_LOOKBACK_DAYS),
    );
    const ageDays = computeAgeDaysFromFirstSale(firstSaleDate, today);
    const maxZeroRunDays = computeMaxZeroRunDays(rawSalesRows, recent90Since, recentWindowEnd);
    const lifecycle = classifySalesLifecycle({
      ageDays,
      salesDayRatio90: salesDays90 / 90,
      recent30DailyAvg: calendar30,
      recent90DailyAvg: calendar90,
      maxZeroRunDays,
    });
    const recentWindows = resolveRecentDemandWindows({
      sales: rawSalesRows,
      recent30Since,
      recent90Since,
      recentWindowEnd,
      lifecycle,
      firstSaleDate,
    });
    const recent90DailyAvg = recentWindows.recent90DailyAvg;
    const recent30DailyAvg = recentWindows.recent30DailyAvg;
    const demandReconstruct = recentWindows.demandReconstruct;
    const mtdStats = computeMtdDailyAvg(rawSalesRows, today);
    const nearTermCfg = calibration.nearTerm;
    const mtdBlendEligible =
      isPartialCalendarMonth(today) &&
      mtdStats.mtdDays >= (nearTermCfg?.mtdMinDays ?? 3) &&
      mtdStats.mtdDaily > 0;
    const allChannelRows = filterSalesRowsByStation(
      dailyAllBySku.get(sku.id) ?? [],
      station,
      warehouseStationByCode,
    );
    const allRecent30DailyAvg = roundDaily(sumQtySince(allChannelRows, recent30Since) / 30);
    const peerPlatformRecentDaily = roundDaily(Math.max(0, allRecent30DailyAvg - calendar30));

    const eligibility = evaluateForecastEligibility({
      recent30DailyAvg: calendar30,
      recent90DailyAvg: calendar90,
      salesDays365,
      forceForecast: sku.forceForecast ?? false,
    });
    if (!eligibility.eligible) {
      eligibilityStats.skipped += 1;
      reviewDrafts.push({
        skuId: sku.id,
        station,
        platform,
        salesRegion,
        issueType: 'forecast_skipped',
        severity: 'info',
        message: `${sku.code} 近 90 天无销量且历史不足，已跳过预测生成`,
        suggestedDailyAvg: 0,
      });
      continue;
    }
    eligibilityStats.eligible += 1;
    eligibilityStats.byTier[eligibility.tier] += 1;

    if (useAllCat) {
      const productCategory = resolveAllCatProductCategory(sku.productCategory ?? sku.category);
      const resolvedSeason = seasonalContext?.resolve({
        category: sku.category,
        projectGroup: sku.projectGroup,
        salesCountry: sku.salesCountry,
      });
      const seasonalIndex = resolvedSeason && seasonalIndexMode !== 'off'
        ? {
            mode: seasonalIndexMode,
            byMonth: resolvedSeason.byMonth,
            sampleQty: resolvedSeason.sampleQty,
            level: resolvedSeason.level,
            k: seasonalContext?.k,
            shadowHorizonDecay: calibration.seasonalIndex?.shadowHorizonDecay,
          }
        : undefined;
      const categoryTrend = useAllCatV42 || useAllCatV50
        ? categoryTrendContext?.resolve({
            category: sku.category,
            projectGroup: sku.projectGroup,
            salesCountry: sku.salesCountry,
          })
        : undefined;
      const activeForecastModel =
        useAllCatV50 && v50Context?.ready
          ? ALLCAT_V50_MODEL
          : useAllCatV42 || useAllCatV50
            ? ALLCAT_V42_MODEL
            : ALLCAT_V41_MODEL;
      const computeAllCatForMonth = (params: {
        forecastYear: number;
        forecastMonth: number;
        horizonIndex: number;
        recent30DailyAvg: number;
      }) => {
        const baseResult =
          useAllCatV42 || useAllCatV50
            ? computeAllCatV42ForecastForMonth({
                productCategory: sku.productCategory ?? sku.category,
                platform,
                forecastYear: params.forecastYear,
                forecastMonth: params.forecastMonth,
                horizonIndex: params.horizonIndex,
                monthlyRows: monthlySalesRows,
                recent30DailyAvg: params.recent30DailyAvg,
                recent90DailyAvg,
                peerPlatformRecentDaily,
                historyCapEnd,
                firstSaleDate,
                demandReconstruct,
                seasonalIndex: seasonalIndex
                  ? {
                      byMonth: seasonalIndex.byMonth,
                      sampleQty: seasonalIndex.sampleQty,
                      level: seasonalIndex.level,
                      k: seasonalIndex.k,
                    }
                  : null,
                categoryTrend,
              })
            : computeAllCatV41ForecastForMonth({
                productCategory: sku.productCategory ?? sku.category,
                platform,
                forecastYear: params.forecastYear,
                forecastMonth: params.forecastMonth,
                horizonIndex: params.horizonIndex,
                monthlyRows: monthlySalesRows,
                recent30DailyAvg: params.recent30DailyAvg,
                recent90DailyAvg,
                peerPlatformRecentDaily,
                historyCapEnd,
                demandReconstruct,
                flexBiasShadow,
                seasonalIndex,
              });
        if (!useAllCatV50 || !v50Context?.ready) return baseResult;
        return applyAllCatV50ToForecast({
          v50Context,
          v42Result: baseResult,
          skuId: sku.id,
          region: salesRegion,
          platform,
          forecastYear: params.forecastYear,
          forecastMonth: params.forecastMonth,
          horizonIndex: params.horizonIndex,
        });
      };
      const resolveRecent30ForHorizon = (horizonIndex: number) => {
        if (horizonIndex !== 0 || !mtdBlendEligible) {
          return {
            recent30: recent30DailyAvg,
            mtdBlend: null as null | {
              mtdDaily: number;
              mtdDays: number;
              weight: number;
              blended: number;
              priorRecent30: number;
            },
          };
        }
        const blend = blendRecent30WithMtd({
          recent30DailyAvg,
          mtdDaily: mtdStats.mtdDaily,
          mtdDays: mtdStats.mtdDays,
          mtdWeight: nearTermCfg?.mtdBlendWeight,
          minMtdDays: nearTermCfg?.mtdMinDays,
        });
        if (!blend.applied) {
          return { recent30: recent30DailyAvg, mtdBlend: null };
        }
        return {
          recent30: blend.blended,
          mtdBlend: {
            mtdDaily: mtdStats.mtdDaily,
            mtdDays: mtdStats.mtdDays,
            weight: blend.weight,
            blended: blend.blended,
            priorRecent30: recent30DailyAvg,
          },
        };
      };
      const anchorRecent = resolveRecent30ForHorizon(0);
      const anchorV41 = computeAllCatForMonth({
        forecastYear: horizon[0]?.forecastYear ?? today.getUTCFullYear(),
        forecastMonth: horizon[0]?.month ?? today.getUTCMonth() + 1,
        horizonIndex: 0,
        recent30DailyAvg: anchorRecent.recent30,
      });
      const anchorTier = anchorV41.tier;
      const anchorForecastable = isAllCatV41Forecastable(anchorTier);
      let wroteForecast = false;
      let v41GhostReviewPushed = false;

      if (
        (anchorTier === 'T4A' || anchorTier === 'T4B') &&
        !(sku.forceForecast ?? false) &&
        isAllCatV41RecentSalesAbsent({
          recent30DailyAvg: anchorRecent.recent30,
          recent90DailyAvg,
          metrics: anchorV41.metrics,
          tier: anchorTier === 'T4A' || anchorTier === 'T4B' ? anchorTier : undefined,
        })
      ) {
        eligibilityStats.skipped += 1;
        reviewDrafts.push({
          skuId: sku.id,
          station,
          platform,
          salesRegion,
          issueType: 'forecast_skipped',
          severity: 'info',
          message: `${sku.code} ${anchorTier} 近端弱销/走弱，已跳过保底预测（ghost 防控）`,
          suggestedDailyAvg: 0,
        });
        continue;
      }

      for (const [horizonIndex, horizonMonth] of horizon.entries()) {
        const recentForHorizon = resolveRecent30ForHorizon(horizonIndex);
        const v41 = computeAllCatForMonth({
          forecastYear: horizonMonth.forecastYear,
          forecastMonth: horizonMonth.month,
          horizonIndex,
          recent30DailyAvg: recentForHorizon.recent30,
        });
        if (recentForHorizon.mtdBlend) {
          v41.horizonFactors.mtdBlend = recentForHorizon.mtdBlend;
        }

        if (!anchorForecastable) {
          if (v41.forecastDaily > 0) wroteForecast = true;
          forecastDrafts.push({
            skuId: sku.id,
            station,
            salesRegion,
            platform,
            forecastYear: horizonMonth.forecastYear,
            month: horizonMonth.month,
            baselineDailyAvg: v41.baseDaily,
            forecastDailyAvg: v41.forecastDaily,
            lifecycle,
            confidenceLevel: v41.confidenceLevel,
            versionId: version.id,
            horizonFactors: v41.horizonFactors,
            forecastProfileClass: productCategory,
            profileSegment: anchorTier,
            horizonBand: v41.horizonBand,
            continuity12m: v41.metrics.active12 / 12,
            cv12m: v41.metrics.cv6,
            forecastDailyP10: v41.forecastDailyP10,
            forecastDailyP90: v41.forecastDailyP90,
            forecastModel: activeForecastModel,
          });
          continue;
        }
        if (v41.forecastDaily <= 0) {
          if (
            !v41GhostReviewPushed &&
            (anchorTier === 'T4A' || anchorTier === 'T4B') &&
            v41.horizonFactors.zeroSalesGhostGate === true &&
            !(sku.forceForecast ?? false)
          ) {
            v41GhostReviewPushed = true;
            reviewDrafts.push({
              skuId: sku.id,
              station,
              platform,
              salesRegion,
              issueType: 'forecast_skipped',
              severity: 'info',
              message: `${sku.code} ${anchorTier} 近端弱销/走弱，已跳过保底预测（ghost 防控）`,
              suggestedDailyAvg: 0,
            });
          }
          continue;
        }

        wroteForecast = true;
        forecastDrafts.push({
          skuId: sku.id,
          station,
          salesRegion,
          platform,
          forecastYear: horizonMonth.forecastYear,
          month: horizonMonth.month,
          baselineDailyAvg: v41.baseDaily,
          forecastDailyAvg: v41.forecastDaily,
          lifecycle,
          confidenceLevel: v41.confidenceLevel,
          versionId: version.id,
          horizonFactors: v41.horizonFactors,
          forecastProfileClass: productCategory,
          profileSegment: anchorTier,
          horizonBand: v41.horizonBand,
          continuity12m: v41.metrics.active12 / 12,
          cv12m: v41.metrics.cv6,
          forecastDailyP10: v41.forecastDailyP10,
          forecastDailyP90: v41.forecastDailyP90,
          forecastModel: activeForecastModel,
        });
      }

      if (!anchorForecastable) {
        const floor = resolveT99SystemFloorDaily({
          recent30DailyAvg,
          recent90DailyAvg,
          d3DailyAvg: anchorV41.metrics.d3,
          horizonIndex: 0,
        });
        reviewDrafts.push({
          skuId: sku.id,
          station,
          platform,
          salesRegion,
          issueType: 'forecast_skipped',
          severity: wroteForecast ? 'warning' : 'info',
          message: buildT99ReviewMessage({
            skuCode: sku.code,
            productCategory,
            platform,
            metrics: anchorV41.metrics,
            floorMode: floor.mode,
            floorDaily: floor.daily,
          }),
          suggestedDailyAvg: floor.daily,
        });
      }
      continue;
    }

    const rawCategoryRef = categoryRefBySku.get(sku.id);
    const categoryReferenceDailyAvg = shouldUseCategoryReference({
      lifecycle,
      recent30DailyAvg,
      recent90DailyAvg,
    })
      ? rawCategoryRef
      : undefined;
    const yoyAnchorDailyAvg = computeYoyAnchorDailyAvg(
      monthlySalesRows,
      recentWindowEnd.getUTCFullYear(),
      recentWindowEnd.getUTCMonth() + 1,
    );
    const rawMonthlyQtyLoop = buildLast12MonthlyQty(monthlySalesRows, recentWindowEnd);
    const monthlyQty = useMonthlyAbcd
      ? cleanMonthlyQtyForTraining(rawMonthlyQtyLoop, {
          categoryMeanQty:
            (categoryRefBySku.get(sku.id) ?? 0) > 0
              ? (categoryRefBySku.get(sku.id) ?? 0) * 30
              : undefined,
        }).cleaned
      : rawMonthlyQtyLoop;
    const profileInfo =
      skuProfileCache.get(sku.id) ??
      resolveSkuProfileSnapshot({
        monthlyQty,
        asOf: recentWindowEnd,
        recent90DailyAvg,
        layer: 'sku',
        config: profileConfig,
      });

    if (profileInfo.profileClass === 'D' && recent90DailyAvg <= 0 && recent30DailyAvg <= 0 && !(sku.forceForecast ?? false)) {
      eligibilityStats.skipped += 1;
      reviewDrafts.push({
        skuId: sku.id,
        station,
        platform,
        salesRegion,
        issueType: 'forecast_skipped',
        severity: 'info',
        message: `${sku.code} D 类问题款近 90 天无销量，已跳过保底预测（ghost 防控）`,
        suggestedDailyAvg: 0,
      });
      continue;
    }

    const salesTier = salesTierBySku.get(sku.id) ?? resolveSalesTierSegment(rawMonthlyQtyLoop).tier;
    if (!shouldForecastSalesTier(salesTier) && !(sku.forceForecast ?? false)) {
      eligibilityStats.skipped += 1;
      if (getForecastPhase() === 'attack') {
        reviewDrafts.push({
          skuId: sku.id,
          station,
          platform,
          salesRegion,
          issueType: 'forecast_skipped',
          severity: 'info',
          message: `${sku.code} 非 T1 主攻层（${salesTier}），主攻阶段跳过预测`,
          suggestedDailyAvg: 0,
        });
      }
      continue;
    }

    let categoryTrendApplied = true;
    let categoryTrendFactor: number | undefined;
    let seasonalityWasClipped = false;
    let forecastDailyAvgSum = 0;
    let baselineDailyAvgForReview = 0;
    let hasLastYearSameMonth = false;

    for (const [horizonIndex, horizonMonth] of horizon.entries()) {
      const lastYearSameMonthDailyAvg = resolveEffectiveLastYearDailyAvg({
        dailyRows: rawSalesRows,
        monthlyRows: monthlySalesRows,
        forecastYear: horizonMonth.forecastYear,
        month: horizonMonth.month,
      });
      if (lastYearSameMonthDailyAvg > 0) {
        hasLastYearSameMonth = true;
      }

      const seasonality = useMonthlyAbcd
        ? { seasonalityFactor: 1, trendFactor: 1 }
        : resolveSeasonalityFactors(
            seasonalityLookup,
            sku.category,
            horizonMonth.month,
          );
      const rawCombined = seasonality.seasonalityFactor * seasonality.trendFactor;
      const horizonBand = horizonBandFromIndex(horizonIndex);

      let forecastDailyP10: number | undefined;
      let forecastDailyP90: number | undefined;
      let monthly: ReturnType<typeof computeForecastDailyAvgForMonth>;
      let forecastModel: string | undefined;
      if (useMonthlyAbcd) {
        const poolKey = buildCategoryPoolKey(sku.category, station, platform);
        const abcd = computeMonthlyAbcdForecastDailyAvg({
          profileClass: salesTier === 'T1_anchor' ? 'A' : profileInfo.profileClass,
          salesTier:
            salesTier === 'T1_anchor' ||
            salesTier === 'T2_stable' ||
            salesTier === 'T3_seasonal'
              ? salesTier
              : undefined,
          t1SubSegment:
            salesTier === 'T1_anchor' ? t1SubBySku.get(sku.id) : undefined,
          monthlyQty,
          rawMonthlyQty: rawMonthlyQtyLoop,
          horizonIndex,
          forecastYear: horizonMonth.forecastYear,
          forecastMonth: horizonMonth.month,
          poolMonthlyQty:
            profileInfo.profileClass === 'C'
              ? monthlyAbcdCPoolContext?.poolMonthlyQtyByKey.get(poolKey)
              : undefined,
          poolShare:
            profileInfo.profileClass === 'C'
              ? monthlyAbcdCPoolContext?.poolShareBySkuId.get(sku.id)
              : undefined,
          recent30DailyAvg,
          recent90DailyAvg,
          lastYearSameMonthDailyAvg,
          yoyAnchorDailyAvg,
          lifecycle,
          profileSegment: salesTier === 'T1_anchor' ? 'A:core' : profileInfo.segment,
          volumeTier: salesTier === 'T1_anchor' ? 'core' : profileInfo.volumeTier,
          aCoreConfig,
          categoryP25DailyAvg: sku.forceForecast ? 0.05 : 0,
          cv12m: profileInfo.cv,
          seasonalityFactor: seasonality.seasonalityFactor,
          forceForecast: sku.forceForecast ?? false,
        });
        monthly = {
          baselineDailyAvg: abcd.baselineDailyAvg,
          forecastDailyAvg: abcd.forecastDailyAvg,
          categoryTrendApplied: true,
          combinedTrendFactor: 1,
          skuTrendFactor: 1,
          seasonalityWasClipped: false,
          horizonFactors: {
            nearLevel: abcd.forecastDailyAvg,
            structuralLevel: abcd.forecastDailyAvg,
            yoyMonthLevel: 0,
            yoyAnchorLevel: 0,
            growthFactor: 1,
            wNear: 1,
            wYoy: 0,
            horizonMonthIndex: horizonIndex,
            ...demandReconstruct,
          },
        };
        forecastModel = abcd.model;
        forecastDailyP10 = abcd.forecastDailyP10;
        forecastDailyP90 = abcd.forecastDailyP90;
      } else if (profileInfo.profileClass === 'D') {
        const floorDaily = computeFloorForecast({
          recent90DailyAvg,
          categoryP25: sku.forceForecast ? 0.05 : 0,
        });
        monthly = {
          baselineDailyAvg: floorDaily,
          forecastDailyAvg: floorDaily,
          categoryTrendApplied: true,
          combinedTrendFactor: 1,
          skuTrendFactor: 1,
          seasonalityWasClipped: false,
          horizonFactors: {
            nearLevel: floorDaily,
            structuralLevel: floorDaily,
            yoyMonthLevel: 0,
            yoyAnchorLevel: 0,
            growthFactor: 1,
            wNear: 1,
            wYoy: 0,
            horizonMonthIndex: horizonIndex,
            ...demandReconstruct,
          },
        };
      } else if (profileInfo.profileClass === 'C') {
        const poolBase = skuPoolSplitDaily.get(sku.id) ?? recent90DailyAvg;
        const clipped = clipCombinedSeasonality(rawCombined);
        const forecastDailyAvg = roundDaily(poolBase * clipped.factor);
        monthly = {
          baselineDailyAvg: roundDaily(poolBase),
          forecastDailyAvg,
          categoryTrendApplied: rawCombined !== 1,
          combinedTrendFactor: clipped.factor,
          skuTrendFactor: 1,
          seasonalityWasClipped: clipped.wasClipped,
          horizonFactors: {
            nearLevel: poolBase,
            structuralLevel: poolBase,
            yoyMonthLevel: 0,
            yoyAnchorLevel: 0,
            growthFactor: 1,
            wNear: 1,
            wYoy: 0,
            horizonMonthIndex: horizonIndex,
            ...demandReconstruct,
          },
        };
      } else if (profileInfo.profileClass === 'B') {
        const bPoint = computeBClassPointForecast({
          recent90DailyAvg,
          monthlyRows: monthlySalesRows,
          calendarMonth: horizonMonth.month,
          seasonalityFactor: seasonality.seasonalityFactor,
        });
        monthly = computeForecastDailyAvgForMonth({
          recent30DailyAvg,
          recent90DailyAvg,
          lastYearSameMonthDailyAvg,
          categoryReferenceDailyAvg,
          lifecycle,
          horizonMonthIndex: horizonIndex,
          calendarMonth: horizonMonth.month,
          monthlyRows: monthlySalesRows,
          yoyAnchorDailyAvg,
          refYear: recentWindowEnd.getUTCFullYear(),
          refMonth: recentWindowEnd.getUTCMonth() + 1,
          seasonalityFactor: seasonality.seasonalityFactor,
          trendFactor: seasonality.trendFactor,
          profileClass: profileInfo.profileClass,
          volumeTier: profileInfo.volumeTier,
          aCoreConfig,
          demandReconstruct,
        });
        monthly = {
          ...monthly,
          forecastDailyAvg: bPoint,
          baselineDailyAvg: roundDaily(recent90DailyAvg || bPoint),
        };
      } else {
        monthly = computeForecastDailyAvgForMonth({
          recent30DailyAvg,
          recent90DailyAvg,
          lastYearSameMonthDailyAvg,
          categoryReferenceDailyAvg,
          lifecycle,
          horizonMonthIndex: horizonIndex,
          calendarMonth: horizonMonth.month,
          monthlyRows: monthlySalesRows,
          yoyAnchorDailyAvg,
          refYear: recentWindowEnd.getUTCFullYear(),
          refMonth: recentWindowEnd.getUTCMonth() + 1,
          seasonalityFactor: seasonality.seasonalityFactor,
          trendFactor: seasonality.trendFactor,
          profileClass: profileInfo.profileClass,
          volumeTier: profileInfo.volumeTier,
          aCoreConfig,
          demandReconstruct,
        });
      }

      if (!useMonthlyAbcd) {
        if (profileInfo.profileClass === 'B') {
          const band = computeResidualInterval({
            forecastDailyAvg: monthly.forecastDailyAvg,
            cv12m: profileInfo.cv,
            profileSegment: profileInfo.segment,
            calendarMonth: horizonMonth.month,
          });
          forecastDailyP10 = band.p10;
          forecastDailyP90 = band.p90;
          forecastModel = 'residual_band';
        } else if (profileInfo.profileClass === 'C') {
          forecastModel = 'aggregate_split';
        } else if (profileInfo.profileClass === 'D') {
          forecastModel = 'floor_only';
        } else if (profileInfo.profileClass === 'A') {
          forecastModel = 'near_anchor';
        }
      }

      if (!monthly.categoryTrendApplied && rawCombined !== 1) {
        categoryTrendApplied = false;
        categoryTrendFactor ??= rawCombined;
      }
      if (monthly.seasonalityWasClipped) {
        seasonalityWasClipped = true;
        categoryTrendFactor ??= rawCombined;
      }

      if (baselineDailyAvgForReview === 0) {
        baselineDailyAvgForReview = monthly.baselineDailyAvg;
      }
      forecastDailyAvgSum += monthly.forecastDailyAvg;

      const confidenceLevel =
        recent90DailyAvg > 0 && hasLastYearSameMonth && !monthly.seasonalityWasClipped
          ? 'high'
          : recent90DailyAvg > 0
            ? 'medium'
            : 'low';

      forecastDrafts.push({
        skuId: sku.id,
        station,
        salesRegion,
        platform,
        forecastYear: horizonMonth.forecastYear,
        month: horizonMonth.month,
        baselineDailyAvg: monthly.baselineDailyAvg,
        forecastDailyAvg: monthly.forecastDailyAvg,
        lifecycle,
        confidenceLevel,
        versionId: version.id,
        horizonFactors: monthly.horizonFactors,
        forecastProfileClass: profileInfo.profileClass,
        profileSegment: profileInfo.segment,
        horizonBand,
        continuity12m: profileInfo.continuity,
        cv12m: profileInfo.cv,
        forecastDailyP10,
        forecastDailyP90,
        forecastModel,
      });
    }

    const suggestedDailyAvg =
      horizon.length > 0 ? roundDaily(forecastDailyAvgSum / horizon.length) : 0;

    reviewDrafts.push(
      ...buildReviewItemsForForecast({
        skuId: sku.id,
        skuCode: sku.code,
        station,
        salesRegion,
        platform,
        lifecycle,
        baselineDailyAvg: baselineDailyAvgForReview,
        suggestedDailyAvg,
        hasEnoughHistory:
          recent90DailyAvg > 0 && salesDays90 >= 7 && salesDays365 >= 30,
        categoryTrendApplied,
        categoryTrendFactor,
        seasonalityWasClipped,
        profileClass: profileInfo.profileClass,
        volumeTier: profileInfo.volumeTier,
        maxHorizonMonthIndex: horizon.length - 1,
      }),
    );

    if (calendar90 > 0) {
      highValueCandidates.push({
        skuId: sku.id,
        skuCode: sku.code,
        recent90Total: calendar90 * 90,
        suggestedDailyAvg:
          horizon.length > 0 ? roundDaily(forecastDailyAvgSum / horizon.length) : recent90DailyAvg,
      });
    }
  }

  await flushForecastMonthlyRows(forecastDrafts, {
    touchedKeys: regenTouchedKeys,
    regenSummary,
  });
  forecastRows = forecastDrafts.length;

  if (preserveCalibrations && regenTouchedKeys && regenSummary) {
    const stalePart = await applyRegenStaleForecastCleanup({
      versionId: version.id,
      platform,
      salesRegion,
      touchedKeys: regenTouchedKeys,
      skuIds: input.purgeSkuScope && skuIds.length ? skuIds : undefined,
    });
    regenSummary.keptCalibratedStale += stalePart.keptCalibratedStale;
    regenSummary.deletedStale += stalePart.deletedStale;
    regenSummary.largeCalibrationGapSamples += stalePart.largeCalibrationGapSamples;
  }

  for (const item of reviewDrafts) {
    await upsertReviewItem(version.id, item);
    reviewRows++;
  }

  const generationMs = Date.now() - generationStartedAt;
  if (skuRows.length > 0) {
    console.info(
      `[forecast] baseline generated ${forecastRows} rows for ${skuRows.length} skus in ${generationMs}ms`,
    );
  }

  const highValueThreshold = Math.max(50, Math.ceil(highValueCandidates.length * 0.05));
  const topHighValue = [...highValueCandidates]
    .sort((a, b) => b.recent90Total - a.recent90Total)
    .slice(0, highValueThreshold);

  for (const candidate of topHighValue) {
    await upsertReviewItem(version.id, {
      skuId: candidate.skuId,
      station,
      salesRegion,
      platform,
      issueType: 'high_value',
      severity: 'critical',
      message: `${candidate.skuCode} 为高销量 SKU（近 90 天约 ${Math.round(candidate.recent90Total)} 件），建议复核系统预测日均 ${candidate.suggestedDailyAvg.toFixed(2)}（生命周期基线 × SKU 趋势 × 品类系数，非简单 90 天均值）。`,
      suggestedDailyAvg: candidate.suggestedDailyAvg,
    });
    reviewRows++;
  }

  return {
    version,
    forecastRows,
    reviewRows,
    eligibilityStats,
    platformsGenerated: [platform],
    regenSummary,
  };
}

export async function prepareWalkForwardVersion(input: {
  versionName: string;
  station?: string;
  platform?: string;
  createdBy?: string;
  replaceVersion: boolean;
}): Promise<string | undefined> {
  if (!input.replaceVersion) return undefined;
  const station = input.station?.trim().toUpperCase();
  const platform = input.platform?.trim() ? normalizeSalesPlatform(input.platform) : undefined;
  const version = await findOrCreateDraftVersionByName({
    versionName: input.versionName,
    station,
    createdBy: input.createdBy,
    reuseExisting: true,
  });
  await purgeForecastVersionScope(version.id, {
    station,
    platform: platform === 'ALL' || !platform ? 'ALL' : platform,
  });
  return version.id;
}

async function findOrCreateDraftVersionByName(input: {
  versionName: string;
  station?: string;
  createdBy?: string;
  reuseExisting?: boolean;
}) {
  const station = input.station?.trim().toUpperCase();
  const displayName = input.versionName.trim();
  if (input.reuseExisting !== false) {
    const stationClause = station
      ? eq(salesForecastVersions.station, station)
      : isNull(salesForecastVersions.station);
    // 新数据按 version_name 复用；历史数据曾把展示名写入 version_no，一并兼容
    const [existing] = await db
      .select()
      .from(salesForecastVersions)
      .where(
        and(
          or(
            eq(salesForecastVersions.versionName, displayName),
            eq(salesForecastVersions.versionNo, displayName),
          ),
          stationClause,
          eq(salesForecastVersions.status, 'draft'),
        ),
      )
      .limit(1);

    if (existing) return existing;
  }

  const versionName = await allocateUniqueDraftVersionName(displayName, station);
  // version_no 必须是短码（varchar 50）；长展示名只写入 version_name
  return getOrCreateDraftVersion({
    versionName,
    station,
    createdBy: input.createdBy,
  });
}

function roundFactor(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(value * 10_000) / 10_000;
}

function buildForecastSourceBatchNo(now = new Date()): string {
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  return `FS-${stamp}`;
}

function formatDateOnly(value?: string | Date | null): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function toDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function loadWarehouseStationMap(): Promise<Map<string, string>> {
  const rows = await db
    .select({
      code: warehouses.code,
      regionGroup: warehouses.regionGroup,
      countryCode: warehouses.countryCode,
    })
    .from(warehouses)
    .where(eq(warehouses.isActive, true));

  return new Map(
    rows.map((row) => [
      row.code,
      stationForWarehouse(row.regionGroup, row.countryCode).toUpperCase(),
    ]),
  );
}

/**
 * 全平台日销只服务 peer 近端抬底。起点与 sumQtySince(recentWindowEnd 往前 29 天) 相同。
 * 未完成月时 recentWindowEnd 是上月末，因此会带上上月末再往前的那一段，而不是自然日「今天往前 30 天」。
 */
export function allChannelPeerLookbackFrom(recentWindowEnd: Date): string {
  return toDateOnly(addDays(recentWindowEnd, -29));
}

function sumQtySince(rows: Array<{ saleDate: string; qtySold: number }>, since: Date): number {
  const sinceKey = toDateOnly(since);
  return rows.reduce((sum, row) => {
    return String(row.saleDate).slice(0, 10) >= sinceKey ? sum + Number(row.qtySold) : sum;
  }, 0);
}

function countSalesDaysSince(rows: Array<{ saleDate: string; qtySold: number }>, since: Date): number {
  const sinceKey = toDateOnly(since);
  const days = new Set<string>();
  for (const row of rows) {
    const saleDate = String(row.saleDate).slice(0, 10);
    if (saleDate >= sinceKey && Number(row.qtySold) > 0) {
      days.add(saleDate);
    }
  }
  return days.size;
}

function computeMaxZeroRunDays(
  rows: Array<{ saleDate: string; qtySold: number }>,
  start: Date,
  end: Date,
): number {
  const qtyByDate = new Map(rows.map((row) => [String(row.saleDate).slice(0, 10), Number(row.qtySold)]));
  let maxRun = 0;
  let currentRun = 0;
  for (let cursor = new Date(start); cursor <= end; cursor = addDays(cursor, 1)) {
    const qty = qtyByDate.get(toDateOnly(cursor)) ?? 0;
    if (qty <= 0) {
      currentRun++;
      maxRun = Math.max(maxRun, currentRun);
    } else {
      currentRun = 0;
    }
  }
  return maxRun;
}

function warehouseCodesForStation(
  station: string,
  warehouseStationByCode: Map<string, string>,
): string[] {
  const targetStation = station.toUpperCase();
  return [...warehouseStationByCode.entries()]
    .filter(([, code]) => code === targetStation)
    .map(([warehouseCode]) => warehouseCode);
}

const FORECAST_FLUSH_SIZE = 500;

async function applyRegenStaleForecastCleanup(input: {
  versionId: string;
  platform: string;
  salesRegion: string;
  touchedKeys: Set<string>;
  skuIds?: string[];
}): Promise<Pick<ForecastRegenSummary, 'keptCalibratedStale' | 'deletedStale' | 'largeCalibrationGapSamples'>> {
  const conditions = [
    eq(salesForecastMonthly.versionId, input.versionId),
    eq(salesForecastMonthly.platform, input.platform),
    eq(salesForecastMonthly.salesRegion, input.salesRegion),
  ];
  if (input.skuIds?.length) {
    conditions.push(inArray(salesForecastMonthly.skuId, input.skuIds));
  }

  const rows = await db
    .select({
      id: salesForecastMonthly.id,
      skuId: salesForecastMonthly.skuId,
      salesRegion: salesForecastMonthly.salesRegion,
      platform: salesForecastMonthly.platform,
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
    })
    .from(salesForecastMonthly)
    .where(and(...conditions));

  let keptCalibratedStale = 0;
  let deletedStale = 0;
  let largeCalibrationGapSamples = 0;

  for (const row of rows) {
    const key = buildForecastRegenTouchedKey({
      skuId: row.skuId,
      salesRegion: row.salesRegion,
      platform: row.platform,
      forecastYear: row.forecastYear,
      month: row.month,
    });
    if (input.touchedKeys.has(key)) continue;

    const hasManual = hasManualCalibration(row.manualDailyAvg);
    const action = classifyRegenStaleRow({ hasManual });
    if (action === 'delete') {
      await db.delete(salesForecastMonthly).where(eq(salesForecastMonthly.id, row.id));
      deletedStale++;
      continue;
    }

    await db
      .update(salesForecastMonthly)
      .set(buildZeroSystemForecastRowPatch())
      .where(eq(salesForecastMonthly.id, row.id));
    keptCalibratedStale++;
    const manual = Number(row.manualDailyAvg);
    if (isLargeCalibrationGap(0, manual)) {
      largeCalibrationGapSamples++;
    }
  }

  return { keptCalibratedStale, deletedStale, largeCalibrationGapSamples };
}

type ForecastMonthlyDraft = {
  skuId: string;
  station: string;
  salesRegion: string;
  platform: string;
  forecastYear: number;
  month: number;
  baselineDailyAvg: number;
  forecastDailyAvg: number;
  lifecycle: SalesLifecycle;
  confidenceLevel: 'high' | 'medium' | 'low';
  versionId: string;
  horizonFactors?: HorizonFactorSnapshot;
  forecastProfileClass?: ProfileClass;
  profileSegment?: ProfileSegment;
  horizonBand?: string;
  continuity12m?: number;
  cv12m?: number;
  forecastDailyP10?: number;
  forecastDailyP90?: number;
  forecastModel?: string;
};

type ForecastMonthlyUpsertContext = {
  touchedKeys?: Set<string>;
  regenSummary?: ForecastRegenSummary;
};

async function flushForecastMonthlyRows(rows: ForecastMonthlyDraft[], context?: ForecastMonthlyUpsertContext) {
  for (let offset = 0; offset < rows.length; offset += FORECAST_FLUSH_SIZE) {
    const chunk = rows.slice(offset, offset + FORECAST_FLUSH_SIZE);
    if (!chunk.length) continue;

    for (const row of chunk) {
      await upsertForecastMonthlyRow(row, context);
    }
  }
}

async function upsertReviewItem(versionId: string, item: ReviewItemDraft) {
  assertForecastWriteAllowed();
  const identity = buildReviewItemIdentity(versionId, item);
  const [existing] = await db
    .select({ id: salesForecastReviewItems.id })
    .from(salesForecastReviewItems)
    .where(
      and(
        eq(salesForecastReviewItems.versionId, identity.versionId),
        eq(salesForecastReviewItems.skuId, identity.skuId),
        eq(salesForecastReviewItems.salesRegion, identity.salesRegion),
        eq(salesForecastReviewItems.platform, identity.platform),
        eq(salesForecastReviewItems.issueType, identity.issueType),
      ),
    )
    .limit(1);

  const values = {
    severity: item.severity,
    message: item.message,
    suggestedDailyAvg:
      item.suggestedDailyAvg != null ? String(item.suggestedDailyAvg) : undefined,
  };

  if (existing) {
    await db
      .update(salesForecastReviewItems)
      .set(values)
      .where(eq(salesForecastReviewItems.id, existing.id));
    return;
  }

  await db.insert(salesForecastReviewItems).values({
    versionId: identity.versionId,
    skuId: identity.skuId,
    station: identity.station,
    salesRegion: identity.salesRegion,
    platform: identity.platform,
    issueType: identity.issueType,
    ...values,
  });
}

async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft, context?: ForecastMonthlyUpsertContext) {
  assertForecastWriteAllowed();
  const [existing] = await db
    .select({
      id: salesForecastMonthly.id,
      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
    })
    .from(salesForecastMonthly)
    .where(
      and(
        eq(salesForecastMonthly.skuId, input.skuId),
        eq(salesForecastMonthly.salesRegion, input.salesRegion),
        eq(salesForecastMonthly.platform, input.platform),
        eq(salesForecastMonthly.forecastYear, input.forecastYear),
        eq(salesForecastMonthly.month, input.month),
        eq(salesForecastMonthly.versionId, input.versionId),
      ),
    )
    .limit(1);

  // 系统列清单见 forecast-regen-preserve SYSTEM_FORECAST_UPDATE_KEYS；不得写入 manual/adjustReason。
  const values = buildSystemOnlyForecastUpdate({
    forecastDailyAvg: String(roundDaily(input.forecastDailyAvg)),
    baselineDailyAvg: String(roundDaily(input.baselineDailyAvg)),
    lifecycle: input.lifecycle,
    confidenceLevel: input.confidenceLevel,
    horizonFactors: input.horizonFactors ?? null,
    forecastProfileClass: input.forecastProfileClass ?? null,
    profileSegment: input.profileSegment ?? null,
    horizonBand: input.horizonBand ?? null,
    continuity12m:
      input.continuity12m != null ? String(input.continuity12m) : null,
    cv12m: input.cv12m != null ? String(input.cv12m) : null,
    forecastDailyP10:
      input.forecastDailyP10 != null ? String(roundDaily(input.forecastDailyP10)) : null,
    forecastDailyP90:
      input.forecastDailyP90 != null ? String(roundDaily(input.forecastDailyP90)) : null,
    forecastModel: input.forecastModel ?? null,
    source: 'import' as const,
    updatedAt: new Date(),
  });

  if (context?.touchedKeys) {
    context.touchedKeys.add(
      buildForecastRegenTouchedKey({
        skuId: input.skuId,
        salesRegion: input.salesRegion,
        platform: input.platform,
        forecastYear: input.forecastYear,
        month: input.month,
      }),
    );
  }

  if (existing) {
    await db.update(salesForecastMonthly).set(values).where(eq(salesForecastMonthly.id, existing.id));
    if (context?.regenSummary) {
      context.regenSummary.updated++;
      const manual = existing.manualDailyAvg != null ? Number(existing.manualDailyAvg) : NaN;
      if (Number.isFinite(manual) && isLargeCalibrationGap(roundDaily(input.forecastDailyAvg), manual)) {
        context.regenSummary.largeCalibrationGapSamples++;
      }
    }
    return;
  }

  await db.insert(salesForecastMonthly).values(
    assembleForecastMonthlyInsertRow(
      {
        skuId: input.skuId,
        station: input.station,
        salesRegion: input.salesRegion,
        platform: input.platform,
        forecastYear: input.forecastYear,
        month: input.month,
        versionId: input.versionId,
      },
      values,
    ),
  );
  if (context?.regenSummary) {
    context.regenSummary.inserted++;
  }
}
