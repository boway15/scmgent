import { and, asc, eq, ilike, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { db, salesForecastMonthly, skus } from '@scm/db';
import {
  buildMonthlyForecastHorizon,
  clipCombinedSeasonality,
  parseHorizonFactors,
  type HorizonFactorSnapshot,
} from './forecast-baseline.js';
import {
  ALLCAT_V41_MODEL,
  aggregateAllCatV41HorizonFactorsForDisplay,
  parseAllCatV41HorizonFactors,
  type AllCatV41HorizonDisplay,
} from './forecast-allcat-v41.js';
import { formatForecastMonth, mapForecastDailyFields, normalizeSalesPlatform, aggregateForecastRows, sumEffectiveForecastDailyAcrossPlatforms } from './forecast-demand.js';
import { resolveForecastChannelQuery } from './forecast-channel-view.js';
import { parseForecastSkuQuery } from './forecast-sku-query.js';
import { FORECAST_V41_PLATFORM_CODES } from './forecast-platform-scope.js';
import {
  FORECAST_GLOBAL_STATION,
  normalizeForecastStation,
} from './forecast-station-scope.js';
import { loadSeasonalityLookup, resolveSeasonalityFactors } from './forecast-collaboration.js';
import { getForecastVersionById } from './forecast-version.js';
import { resolveProjectGroupFilters } from './sku-category.js';
import { loadMonthlySalesBySkuIds } from './sales-history-query.js';
import {
  applyClosedMonthActual,
  applyCurrentMonthActual,
  loadClosedMonthActualByIdentity,
  loadCurrentMonthActualByIdentity,
} from './forecast-detail-actual-daily.js';
import {
  paginateForecastDetailWindow,
  sliceHorizonItemsForDetailPage,
} from './forecast-horizon-detail-pagination.js';
import { MAX_FORECAST_MONTH_COUNT } from './forecast-limits.js';
import { resolveForecastStartMonthAsOf } from './forecast-start-month.js';
import { parseProductScope, productScopeSql, type ProductScope } from './planning-accessory-filter.js';
import { skuProjectGroupCondition, type ProjectGroupScope } from './data-scope.js';

const ALLCAT_V41_PROFILE_SEGMENTS = new Set(['T1', 'T2', 'T3', 'T3P', 'T4A', 'T4B', 'T99']);

function pushSkuProjectGroupScope(conditions: SQL[], scope?: ProjectGroupScope) {
  const cond = scope ? skuProjectGroupCondition(scope) : undefined;
  if (cond) conditions.push(cond);
}

/** 单个词沿用模糊匹配；多个词按编码精确匹配，避免互相包含。 */
function skuCodeFilterSql(skuCode?: string): SQL | undefined {
  const query = parseForecastSkuQuery(skuCode);
  if (query.kind === 'fuzzy') return ilike(skus.code, `%${query.token}%`);
  if (query.kind === 'exact') return inArray(sql`upper(${skus.code})`, query.codes);
  return undefined;
}

function pushSkuCodeFilter(conditions: SQL[], skuCode?: string) {
  const cond = skuCodeFilterSql(skuCode);
  if (cond) conditions.push(cond);
}

/** 列表展示排序：T1 → T99；未知/空分层靠后 */
export const ALLCAT_V41_TIER_SORT_ORDER = ['T1', 'T2', 'T3', 'T3P', 'T4A', 'T4B', 'T99'] as const;

/** AI 辅助标记，不是商品分层；展示与筛选时应忽略 */
export function isPersistedProfileSegment(segment: string | null | undefined): boolean {
  const normalized = segment?.trim().toUpperCase();
  return Boolean(normalized && normalized !== 'AI');
}

function forecastProjectGroupFilterSql(projectGroups?: string[]) {
  const filters = resolveProjectGroupFilters({ projectGroups });
  if (!filters.length) return undefined;
  return inArray(skus.projectGroup, filters);
}

/** 商品分层列表排序权重（越小越靠前） */
export function profileSegmentSortRank(segment?: string | null): number {
  const normalized = segment?.trim().toUpperCase() ?? '';
  const idx = (ALLCAT_V41_TIER_SORT_ORDER as readonly string[]).indexOf(normalized);
  return idx >= 0 ? idx + 1 : ALLCAT_V41_TIER_SORT_ORDER.length + 1;
}

/** SQL：分层排序权重，与 profileSegmentSortRank 对齐 */
export function profileSegmentSortRankSql(segmentExpr: ReturnType<typeof sql>): ReturnType<typeof sql> {
  return sql`
    CASE UPPER(COALESCE(${segmentExpr}, ''))
      WHEN 'T1' THEN 1
      WHEN 'T2' THEN 2
      WHEN 'T3' THEN 3
      WHEN 'T3P' THEN 4
      WHEN 'T4A' THEN 5
      WHEN 'T4B' THEN 6
      WHEN 'T99' THEN 7
      ELSE 8
    END
  `;
}

/** 列表筛选生效的分层（待校准 ≡ T99） */
export function resolveHorizonProfileSegmentFilter(input: {
  profileSegment?: string;
  pendingCalibration?: boolean;
}): string | null {
  if (input.pendingCalibration) return 'T99';
  const segment = input.profileSegment?.trim().toUpperCase();
  if (segment && ALLCAT_V41_PROFILE_SEGMENTS.has(segment)) return segment;
  return null;
}

type ForecastMonthRef = { forecastYear: number; month: number };

type TierPickableRow = ForecastMonthRef & {
  platform: string;
  profileSegment: string | null;
};

/** 预测版本内首月（触发时分层锚点） */
export function findFirstForecastMonth(rows: ForecastMonthRef[]): ForecastMonthRef | null {
  if (!rows.length) return null;
  const found = rows.reduce<ForecastMonthRef>(
    (min, row) =>
      row.forecastYear < min.forecastYear ||
      (row.forecastYear === min.forecastYear && row.month < min.month)
        ? row
        : min,
    rows[0]!,
  );
  return { forecastYear: found.forecastYear, month: found.month };
}

function isSameForecastMonth(a: ForecastMonthRef, b: ForecastMonthRef): boolean {
  return a.forecastYear === b.forecastYear && a.month === b.month;
}

/** 与 PRIMARY_TIER_PICK_ORDER_SQL 一致：非 T99 优先 → AMAZON 优先 → platform 字典序 */
export function comparePrimaryTierPickOrder(a: TierPickableRow, b: TierPickableRow): number {
  const rank = (row: TierPickableRow): [number, number, string] => {
    const segment = row.profileSegment?.trim().toUpperCase() ?? '';
    const nonT99Rank = isPersistedProfileSegment(segment) && segment !== 'T99' ? 0 : 1;
    const amazonRank = normalizeSalesPlatform(row.platform) === 'AMAZON' ? 0 : 1;
    return [nonT99Rank, amazonRank, normalizeSalesPlatform(row.platform)];
  };
  const [a0, a1, a2] = rank(a);
  const [b0, b1, b2] = rank(b);
  if (a0 !== b0) return a0 - b0;
  if (a1 !== b1) return a1 - b1;
  return a2.localeCompare(b2);
}

export function pickPrimaryTierRow<T extends TierPickableRow>(rows: T[]): T | null {
  if (!rows.length) return null;
  return [...rows].sort(comparePrimaryTierPickOrder)[0]!;
}

/** 与 pickPrimaryTierRow 一致：仅非空且非 T99 优先，其次 AMAZON */
const PRIMARY_TIER_PICK_ORDER_SQL = sql`
  CASE
    WHEN profile_segment IS NOT NULL AND profile_segment NOT IN ('T99', 'AI') THEN 0
    ELSE 1
  END,
  CASE WHEN platform = 'AMAZON' THEN 0 ELSE 1 END
`;

/** 全渠道锚点分层：首月 + 主渠道优先（与 resolveAnchorProfileSegment 一致） */
function buildAggregatedAnchorSegmentSql(input: {
  versionId: string;
  stationFilter: string;
  skuIdExpr: ReturnType<typeof sql>;
}) {
  return sql`(
    SELECT sfm_anchor.profile_segment
    FROM ${salesForecastMonthly} sfm_anchor
    WHERE sfm_anchor.version_id = ${input.versionId}
      AND sfm_anchor.sku_id = ${input.skuIdExpr}
      AND sfm_anchor.station = ${input.stationFilter}
      AND sfm_anchor.platform IN (${v41PlatformCodesSql})
      AND (sfm_anchor.forecast_year, sfm_anchor.month) = (
        SELECT sfm_min.forecast_year, sfm_min.month
        FROM ${salesForecastMonthly} sfm_min
        WHERE sfm_min.version_id = ${input.versionId}
          AND sfm_min.sku_id = ${input.skuIdExpr}
          AND sfm_min.station = ${input.stationFilter}
          AND sfm_min.platform IN (${v41PlatformCodesSql})
        ORDER BY sfm_min.forecast_year ASC, sfm_min.month ASC
        LIMIT 1
      )
    ORDER BY
      CASE
        WHEN sfm_anchor.profile_segment IS NOT NULL
          AND sfm_anchor.profile_segment NOT IN ('T99', 'AI') THEN 0
        ELSE 1
      END ASC,
      CASE WHEN sfm_anchor.platform = 'AMAZON' THEN 0 ELSE 1 END ASC,
      sfm_anchor.platform ASC
    LIMIT 1
  )`;
}

/** 分渠道锚点分层：按该行渠道的首月 profile_segment */
function buildPlatformAnchorSegmentSql(input: {
  versionId: string;
  stationFilter: string;
  platformExpr: ReturnType<typeof sql>;
  skuIdExpr: ReturnType<typeof sql>;
}) {
  return sql`(
    SELECT sfm_anchor.profile_segment
    FROM ${salesForecastMonthly} sfm_anchor
    WHERE sfm_anchor.version_id = ${input.versionId}
      AND sfm_anchor.sku_id = ${input.skuIdExpr}
      AND sfm_anchor.station = ${input.stationFilter}
      AND sfm_anchor.platform = ${input.platformExpr}
    ORDER BY sfm_anchor.forecast_year ASC, sfm_anchor.month ASC
    LIMIT 1
  )`;
}

const earlierThanSfmSql = sql`(
  earlier.forecast_year < sfm.forecast_year
  OR (earlier.forecast_year = sfm.forecast_year AND earlier.month < sfm.month)
)`;

const v41PlatformCodesSql = sql.join(
  FORECAST_V41_PLATFORM_CODES.map((code) => sql`${code}`),
  sql`, `,
);

/**
 * 全渠道汇总：按触发月锚点分层筛 SKU（单次查询，避免关联子查询拖垮连接池）。
 * 无分层筛选时返回 null；有筛选但无匹配时返回 []。
 */
async function loadAnchorTierFilteredSkuIds(input: {
  versionId: string;
  stationFilter: string;
  profileSegment?: string;
  pendingCalibration?: boolean;
}): Promise<string[] | null> {
  const segment = input.pendingCalibration
    ? 'T99'
    : input.profileSegment?.trim().toUpperCase();
  if (!segment || !ALLCAT_V41_PROFILE_SEGMENTS.has(segment)) return null;

  const pendingClause = input.pendingCalibration
    ? sql`AND NOT EXISTS (
        SELECT 1 FROM ${salesForecastMonthly} cal
        WHERE cal.version_id = ${input.versionId}
          AND cal.sku_id = picked.sku_id
          AND cal.station = ${input.stationFilter}
          AND cal.manual_daily_avg IS NOT NULL
      )`
    : sql``;

  const result = await db.execute<{ sku_id: string }>(sql`
    SELECT picked.sku_id
    FROM (
      SELECT DISTINCT ON (sfm.sku_id)
        sfm.sku_id,
        sfm.profile_segment
      FROM ${salesForecastMonthly} sfm
      WHERE sfm.version_id = ${input.versionId}
        AND sfm.station = ${input.stationFilter}
        AND sfm.platform IN (${v41PlatformCodesSql})
        AND NOT EXISTS (
          SELECT 1 FROM ${salesForecastMonthly} earlier
          WHERE earlier.version_id = sfm.version_id
            AND earlier.sku_id = sfm.sku_id
            AND earlier.station = sfm.station
            AND earlier.platform = sfm.platform
            AND ${earlierThanSfmSql}
        )
      ORDER BY sfm.sku_id, ${PRIMARY_TIER_PICK_ORDER_SQL}
    ) picked
    WHERE UPPER(picked.profile_segment) = ${segment}
    ${pendingClause}
  `);

  return Array.from(result as Iterable<{ sku_id: string }>).map((row) => row.sku_id);
}

/** 触发时分层：首月 + 主渠道优先（非 T99 优先 AMAZON） */
export function resolveAnchorProfileSegment(rows: TierPickableRow[]): string | null {
  const firstMonth = findFirstForecastMonth(rows);
  if (!firstMonth) return null;
  const anchorRows = rows.filter((row) => isSameForecastMonth(row, firstMonth));
  return pickPrimaryTierRow(anchorRows)?.profileSegment ?? null;
}

function appendHorizonPlatformTierFilter(
  conditions: Parameters<typeof and>,
  input: {
    versionId: string;
    profileSegment?: string;
    pendingCalibration?: boolean;
  },
) {
  const segment = input.pendingCalibration
    ? 'T99'
    : input.profileSegment?.trim().toUpperCase();
  if (!segment || !ALLCAT_V41_PROFILE_SEGMENTS.has(segment)) return;

  const earlierThanAnchor = sql`(
    earlier.forecast_year < anchor.forecast_year
    OR (earlier.forecast_year = anchor.forecast_year AND earlier.month < anchor.month)
  )`;

  conditions.push(
    sql`EXISTS (
      SELECT 1 FROM ${salesForecastMonthly} anchor
      WHERE anchor.version_id = ${input.versionId}
        AND anchor.sku_id = ${salesForecastMonthly.skuId}
        AND anchor.station = ${salesForecastMonthly.station}
        AND anchor.platform = ${salesForecastMonthly.platform}
        AND UPPER(anchor.profile_segment) = ${segment}
        AND NOT EXISTS (
          SELECT 1 FROM ${salesForecastMonthly} earlier
          WHERE earlier.version_id = anchor.version_id
            AND earlier.sku_id = anchor.sku_id
            AND earlier.station = anchor.station
            AND earlier.platform = anchor.platform
            AND ${earlierThanAnchor}
        )
    )`,
  );

  if (input.pendingCalibration) {
    conditions.push(
      sql`NOT EXISTS (
        SELECT 1 FROM sales_forecast_monthly cal
        WHERE cal.version_id = ${input.versionId}
          AND cal.sku_id = ${salesForecastMonthly.skuId}
          AND cal.station = ${salesForecastMonthly.station}
          AND cal.platform = ${salesForecastMonthly.platform}
          AND cal.manual_daily_avg IS NOT NULL
      )`,
    );
  }
}

export type ForecastHorizonMonth = {
  forecastYear: number;
  month: number;
  monthLabel: string;
};

/** 合计视角悬停：各渠道系统/校准/生效日均（不落库） */
export type ForecastPlatformDailyBreakdown = {
  platform: string;
  forecastDailyAvg: number;
  manualDailyAvg: number | null;
  effectiveDailyAvg: number;
};

/** 合区域视角悬停：各销售区域系统/校准/生效日均（同月多区域叶子加总） */
export type ForecastRegionDailyBreakdown = {
  salesRegion: string;
  forecastDailyAvg: number;
  manualDailyAvg: number | null;
  effectiveDailyAvg: number;
};

export type ForecastHorizonCell = {
  id: string;
  forecastYear: number;
  month: number;
  monthLabel: string;
  /** 系统算法预测日均（重新生成会更新）；等同 P50 点估 */
  forecastDailyAvg: number;
  /** 运营校准日均；有值时下游与矩阵展示优先使用 */
  manualDailyAvg: number | null;
  /** 生效日均 = manualDailyAvg ?? forecastDailyAvg */
  effectiveDailyAvg: number;
  /** 分位区间：P10 / P50(=系统日均) / P90；补货默认用 P50 */
  forecastDailyP10?: number | null;
  forecastDailyP50?: number | null;
  forecastDailyP90?: number | null;
  adjustReason: string | null;
  baselineDailyAvg: number | null;
  lifecycle: string | null;
  confidenceLevel: string | null;
  skuTrendFactor: number | null;
  seasonalityFactor: number;
  trendFactor: number;
  categoryCombinedFactor: number;
  categoryTrendWasClipped: boolean;
  categoryTrendMatched: boolean;
  horizonFactors: HorizonFactorSnapshot | null;
  /** V4.1 KPI 分层因子（与 legacy horizonFactors 互斥） */
  allCatV41Factors: AllCatV41HorizonDisplay | null;
  forecastModel: string | null;
  /** Dify AI 辅助预测写入的逐月分析说明 */
  aiAssistRationale?: string | null;
  /** AI 辅助模式：auto | human */
  aiAssistMode?: 'auto' | 'human' | null;
  /** 多平台合计时各渠道生效明细（矩阵/抽屉悬停） */
  platformBreakdown?: ForecastPlatformDailyBreakdown[];
  /** 合区域时各销售区域生效明细（矩阵/抽屉悬停） */
  regionBreakdown?: ForecastRegionDailyBreakdown[];
};

export type ForecastHistoryCell = {
  forecastYear: number;
  month: number;
  monthLabel: string;
  qtySold: number;
  actualDailyAvg: number;
};

export type ForecastHorizonRow = {
  skuId: string;
  skuCode: string;
  skuName: string;
  category: string | null;
  station: string;
  platform: string;
  /** 销售区域。ALL 表示全区域加总或迁移前全站口径 */
  salesRegion: string;
  lifecycle: string | null;
  forecastProfileClass: string | null;
  profileSegment: string | null;
  months: ForecastHorizonCell[];
  historyMonths: ForecastHistoryCell[];
  /** 本月实际日均。仅明细请求计算；其它视图为 null */
  currentMonthActualDailyAvg: number | null;
  /** 已过绝对月的实际日均。键为 YYYY-MM。仅明细请求计算 */
  closedMonthActualDailyAvg: Record<string, number | null>;
};

export type ForecastHorizonResult = {
  horizon: ForecastHorizonMonth[];
  historyHorizon: ForecastHorizonMonth[];
  items: ForecastHorizonRow[];
  total: number;
  page: number;
  pageSize: number;
  excludeAccessories: boolean;
  accessoryEmptyReason: 'excluded_at_generation' | null;
  version: {
    id: string;
    versionName: string;
    status: string;
    station: string | null;
  } | null;
};

function horizonAccessoryMeta(
  version: { excludeAccessories?: boolean | null } | null | undefined,
  productScope: ProductScope,
  total: number,
): Pick<ForecastHorizonResult, 'excludeAccessories' | 'accessoryEmptyReason'> {
  const excludeAccessories = version?.excludeAccessories !== false;
  return {
    excludeAccessories,
    accessoryEmptyReason:
      productScope === 'accessory' && excludeAccessories && total === 0
        ? 'excluded_at_generation'
        : null,
  };
}

type ForecastIdentity = {
  skuId: string;
  skuCode: string;
  skuName: string;
  category: string | null;
  station: string;
  platform: string;
  salesRegion?: string;
};

type ForecastRegionScope = {
  /** 指定区域时只读这些区域叶子；空表示不按区域缩小 */
  filterRegions: string[];
  /** 版本已有区域叶子时，加总排除遗留 sales_region=ALL，避免和分区域行双计 */
  hideLegacyAll: boolean;
};

function normalizeRegionCodes(regions?: string[]): string[] {
  return [
    ...new Set(
      (regions ?? [])
        .map((code) => code.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
}

async function resolveForecastRegionScope(
  versionId: string,
  salesRegions?: string[],
): Promise<ForecastRegionScope> {
  const filterRegions = normalizeRegionCodes(salesRegions);
  if (filterRegions.length) return { filterRegions, hideLegacyAll: false };
  const sample = await db
    .select({ id: salesForecastMonthly.id })
    .from(salesForecastMonthly)
    .where(
      and(
        eq(salesForecastMonthly.versionId, versionId),
        ne(salesForecastMonthly.salesRegion, 'ALL'),
      ),
    )
    .limit(1);
  return { filterRegions: [], hideLegacyAll: sample.length > 0 };
}

function regionScopeCondition(scope: ForecastRegionScope): SQL | undefined {
  if (scope.filterRegions.length === 1) {
    return eq(salesForecastMonthly.salesRegion, scope.filterRegions[0]!);
  }
  if (scope.filterRegions.length > 1) {
    return inArray(salesForecastMonthly.salesRegion, scope.filterRegions);
  }
  if (scope.hideLegacyAll) return ne(salesForecastMonthly.salesRegion, 'ALL');
  return undefined;
}

function pushRegionScope(conditions: SQL[], scope: ForecastRegionScope) {
  const condition = regionScopeCondition(scope);
  if (condition) conditions.push(condition);
}

function displayedSalesRegion(
  splitByRegion: boolean,
  identityRegion: string | null | undefined,
  scope: ForecastRegionScope,
): string {
  if (splitByRegion) return identityRegion || 'ALL';
  if (scope.filterRegions.length === 1) return scope.filterRegions[0]!;
  return 'ALL';
}

function horizonIdentityKey(input: {
  skuId: string;
  platform: string;
  salesRegion?: string | null;
  splitByRegion: boolean;
}): string {
  if (!input.splitByRegion) return `${input.skuId}::${input.platform}`;
  return `${input.skuId}::${input.platform}::${input.salesRegion || 'ALL'}`;
}

function numericOrNull(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function deriveSkuTrendFactor(input: {
  forecastDailyAvg: number;
  baselineDailyAvg: number | null;
  categoryCombinedFactor: number;
}): number | null {
  const baseline = input.baselineDailyAvg ?? 0;
  const category = input.categoryCombinedFactor || 1;
  const denominator = baseline * category;
  if (denominator <= 0) return null;
  return Math.round((input.forecastDailyAvg / denominator) * 10_000) / 10_000;
}

function buildCategoryFactors(
  lookup: Awaited<ReturnType<typeof loadSeasonalityLookup>>,
  category: string | null | undefined,
  calendarMonth: number,
) {
  const resolved = resolveSeasonalityFactors(lookup, category, calendarMonth);
  const rawCombined = resolved.seasonalityFactor * resolved.trendFactor;
  const clipped = clipCombinedSeasonality(rawCombined);
  return {
    seasonalityFactor: resolved.seasonalityFactor,
    trendFactor: resolved.trendFactor,
    categoryCombinedFactor: clipped.factor,
    categoryTrendWasClipped: clipped.wasClipped,
    categoryTrendMatched: resolved.matched,
  };
}

function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 历史绝对月标签（不含 asOf 当月，从上月回溯） */
export function buildHistoryMonthLabels(monthCount: number, asOf = new Date()): ForecastHorizonMonth[] {
  const safeCount = Math.max(0, Math.floor(monthCount));
  if (safeCount === 0) return [];

  const labels: ForecastHorizonMonth[] = [];
  let y = asOf.getUTCFullYear();
  let m = asOf.getUTCMonth() + 1;
  m -= 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }

  for (let index = 0; index < safeCount; index++) {
    labels.unshift({
      forecastYear: y,
      month: m,
      monthLabel: formatForecastMonth(y, m),
    });
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
  }

  return labels;
}

function buildHistoryCellsForSku(
  historyHorizon: ForecastHorizonMonth[],
  qtyByMonthLabel: Map<string, number>,
): ForecastHistoryCell[] {
  return historyHorizon.map((h) => {
    const qtySold = qtyByMonthLabel.get(h.monthLabel) ?? 0;
    const days = daysInCalendarMonth(h.forecastYear, h.month);
    const actualDailyAvg = days > 0 ? Math.round((qtySold / days) * 100) / 100 : 0;
    return {
      forecastYear: h.forecastYear,
      month: h.month,
      monthLabel: h.monthLabel,
      qtySold,
      actualDailyAvg,
    };
  });
}

async function loadHistoryQtyBySkuPlatform(input: {
  identities: ForecastIdentity[];
  historyHorizon: ForecastHorizonMonth[];
}): Promise<Map<string, Map<string, number>>> {
  const result = new Map<string, Map<string, number>>();
  if (!input.historyHorizon.length || !input.identities.length) return result;

  const first = input.historyHorizon[0]!;
  const skuIdsByPlatform = new Map<string, string[]>();

  for (const identity of input.identities) {
    const platform = normalizeSalesPlatform(identity.platform);
    const list = skuIdsByPlatform.get(platform) ?? [];
    if (!list.includes(identity.skuId)) list.push(identity.skuId);
    skuIdsByPlatform.set(platform, list);
  }

  for (const [platform, skuIds] of skuIdsByPlatform) {
    const monthlyBySku = await loadMonthlySalesBySkuIds({
      skuIds,
      platform,
      minYear: first.forecastYear,
      minMonth: first.month,
    });

    for (const [skuId, rows] of monthlyBySku) {
      const key = `${platform}::${skuId}`;
      const byMonth = result.get(key) ?? new Map<string, number>();
      for (const row of rows) {
        const label = formatForecastMonth(row.saleYear, row.month);
        byMonth.set(label, (byMonth.get(label) ?? 0) + row.qtySold);
      }
      result.set(key, byMonth);
    }
  }

  return result;
}

function buildHorizonLabels(rows: Array<{ forecastYear: number; month: number }>): ForecastHorizonMonth[] {
  const seen = new Set<string>();
  const labels: ForecastHorizonMonth[] = [];
  for (const row of rows) {
    const monthLabel = formatForecastMonth(row.forecastYear, row.month);
    if (seen.has(monthLabel)) continue;
    seen.add(monthLabel);
    labels.push({ forecastYear: row.forecastYear, month: row.month, monthLabel });
  }
  labels.sort((a, b) => a.monthLabel.localeCompare(b.monthLabel));
  return labels;
}

export function buildConfiguredHorizonLabels(monthCount: number, asOf = new Date()): ForecastHorizonMonth[] {
  return buildMonthlyForecastHorizon(asOf, monthCount).map((h) => ({
    forecastYear: h.forecastYear,
    month: h.month,
    monthLabel: formatForecastMonth(h.forecastYear, h.month),
  }));
}

function horizonMonthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * 已生成版本的预测月列：优先使用落库月份（生成后不再随当前日历滚动）。
 * 若版本有 startMonth，从该月起截取（避免回测旧月污染后仍显示 2 月起）。
 * monthCount 仅截取地平线前 N 个月；仅在尚无可用落库行时，才按 startMonth/asOf 生成占位列。
 */
export function resolveVersionDisplayHorizon(input: {
  dataHorizon: ForecastHorizonMonth[];
  monthCount?: number;
  asOf?: Date;
  startMonth?: string | null;
}): ForecastHorizonMonth[] {
  const { dataHorizon, monthCount, startMonth } = input;
  const startKey = startMonth?.trim() || '';
  let horizon = dataHorizon;

  if (startKey && horizon.length > 0) {
    const startIdx = horizon.findIndex(
      (h) => (h.monthLabel || horizonMonthKey(h.forecastYear, h.month)) === startKey,
    );
    if (startIdx >= 0) {
      horizon = horizon.slice(startIdx);
    } else if (monthCount != null) {
      return buildConfiguredHorizonLabels(monthCount, resolveForecastStartMonthAsOf(startKey));
    } else {
      return buildConfiguredHorizonLabels(
        Math.max(1, horizon.length),
        resolveForecastStartMonthAsOf(startKey),
      );
    }
  }

  if (horizon.length > 0) {
    if (monthCount == null) return horizon;
    return horizon.slice(0, monthCount);
  }
  if (monthCount != null) {
    const asOf = startKey
      ? resolveForecastStartMonthAsOf(startKey)
      : (input.asOf ?? new Date());
    return buildConfiguredHorizonLabels(monthCount, asOf);
  }
  return [];
}

async function loadVersionStoredHorizon(input: {
  versionId: string;
  station: string;
  platform?: string;
}): Promise<ForecastHorizonMonth[]> {
  const conditions = [
    eq(salesForecastMonthly.versionId, input.versionId),
    eq(salesForecastMonthly.station, input.station),
  ];
  if (input.platform && input.platform !== 'ALL') {
    conditions.push(eq(salesForecastMonthly.platform, input.platform));
  } else {
    conditions.push(inArray(salesForecastMonthly.platform, [...FORECAST_V41_PLATFORM_CODES]));
  }

  const monthLabelRows = await db
    .selectDistinct({
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
    })
    .from(salesForecastMonthly)
    .where(and(...conditions))
    .orderBy(asc(salesForecastMonthly.forecastYear), asc(salesForecastMonthly.month));

  return buildHorizonLabels(monthLabelRows);
}

async function resolveHorizonForVersionView(input: {
  dataHorizon: ForecastHorizonMonth[];
  versionId: string;
  station: string;
  platform?: string;
  monthCount?: number;
  asOf: Date;
  startMonth?: string | null;
}): Promise<ForecastHorizonMonth[]> {
  let dataHorizon = input.dataHorizon;
  if (!dataHorizon.length) {
    dataHorizon = await loadVersionStoredHorizon({
      versionId: input.versionId,
      station: input.station,
      platform: input.platform,
    });
  }
  return resolveVersionDisplayHorizon({
    dataHorizon,
    monthCount: input.monthCount,
    asOf: input.asOf,
    startMonth: input.startMonth,
  });
}

function exogenousReasonShort(reason: unknown): string {
  switch (reason) {
    case 'ad':
      return '投广告';
    case 'price_change':
      return '调价';
    case 'promo':
      return '促销';
    case 'listing_change':
      return '上架变更';
    default:
      return '外生';
  }
}

function formatExogenousTooltip(exogenous: unknown): string | null {
  if (!exogenous || typeof exogenous !== 'object') return null;
  const value = exogenous as Record<string, unknown>;
  const factors = Array.isArray(value.factors) ? value.factors : [];
  const parts: string[] = [];
  for (const item of factors) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const monthLabel = String(row.monthLabel ?? '').trim();
    if (!monthLabel) continue;
    const reason = exogenousReasonShort(row.reason);
    const intensity =
      row.intensity != null && row.intensity !== '' ? String(row.intensity) : '';
    parts.push(
      intensity ? `${monthLabel} ${reason} ${intensity}` : `${monthLabel} ${reason}`,
    );
  }
  const operatorNote =
    typeof value.operatorNote === 'string' && value.operatorNote.trim()
      ? value.operatorNote.trim()
      : '';
  if (operatorNote) parts.push(`说明：${operatorNote}`);
  return parts.length ? `人工外生：${parts.join('；')}` : null;
}

function parseAiAssistMeta(raw: unknown): {
  rationale: string | null;
  assistMode: 'auto' | 'human' | null;
  tooltip: string | null;
} {
  if (!raw || typeof raw !== 'object') {
    return { rationale: null, assistMode: null, tooltip: null };
  }
  const value = raw as Record<string, unknown>;
  if (value.source !== 'ai_assist') {
    return { rationale: null, assistMode: null, tooltip: null };
  }
  const rationale =
    typeof value.rationale === 'string' && value.rationale.trim()
      ? value.rationale.trim()
      : null;
  const assistMode = value.assistMode === 'human' ? 'human' : value.assistMode === 'auto' ? 'auto' : null;
  const exogenousPrefix = assistMode === 'human' ? formatExogenousTooltip(value.exogenous) : null;
  const tooltip = [exogenousPrefix, rationale].filter(Boolean).join('\n\n') || rationale;
  return { rationale, assistMode, tooltip };
}

function buildPlaceholderHorizonCell(
  h: ForecastHorizonMonth,
  category: string | null | undefined,
  lookup: Awaited<ReturnType<typeof loadSeasonalityLookup>>,
): ForecastHorizonCell {
  const categoryFactors = buildCategoryFactors(lookup, category, h.month);
  return {
    id: '',
    forecastYear: h.forecastYear,
    month: h.month,
    monthLabel: h.monthLabel,
    forecastDailyAvg: 0,
    manualDailyAvg: null,
    effectiveDailyAvg: 0,
    forecastDailyP10: null,
    forecastDailyP50: null,
    forecastDailyP90: null,
    adjustReason: null,
    baselineDailyAvg: null,
    lifecycle: null,
    confidenceLevel: null,
    skuTrendFactor: null,
    seasonalityFactor: categoryFactors.seasonalityFactor,
    trendFactor: categoryFactors.trendFactor,
    categoryCombinedFactor: categoryFactors.categoryCombinedFactor,
    categoryTrendWasClipped: categoryFactors.categoryTrendWasClipped,
    categoryTrendMatched: categoryFactors.categoryTrendMatched,
    horizonFactors: null,
    allCatV41Factors: null,
    forecastModel: null,
    aiAssistRationale: null,
    aiAssistMode: null,
  };
}

async function loadHistoryQtyAggregated(input: {
  skuIds: string[];
  historyHorizon: ForecastHorizonMonth[];
}): Promise<Map<string, Map<string, number>>> {
  const result = new Map<string, Map<string, number>>();
  if (!input.historyHorizon.length || !input.skuIds.length) return result;

  const first = input.historyHorizon[0]!;
  const monthlyBySku = await loadMonthlySalesBySkuIds({
    skuIds: input.skuIds,
    platform: 'ALL',
    minYear: first.forecastYear,
    minMonth: first.month,
  });

  for (const [skuId, rows] of monthlyBySku) {
    const byMonth = new Map<string, number>();
    for (const row of rows) {
      const label = formatForecastMonth(row.saleYear, row.month);
      byMonth.set(label, (byMonth.get(label) ?? 0) + row.qtySold);
    }
    result.set(`ALL::${skuId}`, byMonth);
  }

  return result;
}

type ForecastDetailRow = {
  id: string;
  skuId: string;
  station: string;
  salesRegion?: string | null;
  platform: string;
  forecastYear: number;
  month: number;
  forecastDailyAvg: string | number;
  manualDailyAvg: string | number | null;
  forecastDailyP10?: string | number | null;
  forecastDailyP90?: string | number | null;
  adjustReason: string | null;
  baselineDailyAvg: string | number | null;
  lifecycle: string | null;
  confidenceLevel: string | null;
  horizonFactors: unknown;
  forecastModel: string | null;
  forecastProfileClass: string | null;
  profileSegment: string | null;
  skuCode: string;
  skuName: string;
  category: string | null;
};

function sumNullableDaily(rows: ForecastDetailRow[], key: 'forecastDailyP10' | 'forecastDailyP90'): number | null {
  let sum = 0;
  let any = false;
  for (const row of rows) {
    const n = numericOrNull(row[key] ?? null);
    if (n == null || !(n > 0)) continue;
    any = true;
    sum += n;
  }
  return any ? Math.round(sum * 10_000) / 10_000 : null;
}

function pickPrimaryForecastDetailRow(rows: ForecastDetailRow[]): ForecastDetailRow | null {
  return pickPrimaryTierRow(rows);
}

function resolveAnchorForecastDetailRow(rows: ForecastDetailRow[]): ForecastDetailRow | null {
  const firstMonth = findFirstForecastMonth(rows);
  if (!firstMonth) return null;
  const anchorRows = rows.filter((row) => isSameForecastMonth(row, firstMonth));
  return pickPrimaryForecastDetailRow(anchorRows);
}

function buildRegionBreakdownFromRows(
  rows: ForecastDetailRow[],
): ForecastRegionDailyBreakdown[] | undefined {
  const byRegion = new Map<string, { forecast: number; manual: number; effective: number; hasManual: boolean }>();
  for (const row of rows) {
    const region = (row.salesRegion ?? 'ALL').trim().toUpperCase();
    if (!region || region === 'ALL') continue;
    const daily = mapForecastDailyFields({
      forecastDailyAvg: row.forecastDailyAvg,
      manualDailyAvg: row.manualDailyAvg,
    });
    const bucket = byRegion.get(region) ?? {
      forecast: 0,
      manual: 0,
      effective: 0,
      hasManual: false,
    };
    bucket.forecast += daily.forecastDailyAvg;
    bucket.effective += daily.effectiveDailyAvg;
    if (daily.manualDailyAvg != null) {
      bucket.hasManual = true;
      bucket.manual += daily.manualDailyAvg;
    }
    byRegion.set(region, bucket);
  }
  if (byRegion.size <= 1) return undefined;
  return [...byRegion.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([salesRegion, bucket]) => ({
      salesRegion,
      forecastDailyAvg: Math.round(bucket.forecast * 10_000) / 10_000,
      manualDailyAvg: bucket.hasManual
        ? Math.round(bucket.manual * 10_000) / 10_000
        : null,
      effectiveDailyAvg: Math.round(bucket.effective * 10_000) / 10_000,
    }));
}

function aggregateHorizonCellsForIdentity(input: {
  rows: ForecastDetailRow[];
  horizon: ForecastHorizonMonth[];
  category: string | null;
  seasonalityLookup: Awaited<ReturnType<typeof loadSeasonalityLookup>>;
}): ForecastHorizonCell[] {
  const byMonthLabel = new Map<string, ForecastDetailRow[]>();
  for (const row of input.rows) {
    const monthLabel = formatForecastMonth(row.forecastYear, row.month);
    const list = byMonthLabel.get(monthLabel) ?? [];
    list.push(row);
    byMonthLabel.set(monthLabel, list);
  }

  return input.horizon.map((h) => {
    const monthRows = byMonthLabel.get(h.monthLabel) ?? [];
    if (!monthRows.length) {
      return buildPlaceholderHorizonCell(h, input.category, input.seasonalityLookup);
    }

    const forecastMap = aggregateForecastRows(
      monthRows.map((row) => ({
        forecastYear: row.forecastYear,
        month: row.month,
        forecastDailyAvg: Number(row.forecastDailyAvg),
        platform: row.platform,
      })),
    );
    const forecastDailyAvg = forecastMap.get(h.monthLabel) ?? 0;

    let manualDailyAvg: number | null = null;
    let manualSum = 0;
    let hasManual = false;
    let baselineSum = 0;
    for (const row of monthRows) {
      const daily = mapForecastDailyFields({
        forecastDailyAvg: row.forecastDailyAvg,
        manualDailyAvg: row.manualDailyAvg,
      });
      if (daily.manualDailyAvg != null) {
        hasManual = true;
        manualSum += daily.manualDailyAvg;
      }
      baselineSum += numericOrNull(row.baselineDailyAvg) ?? 0;
    }
    if (hasManual) manualDailyAvg = Math.round(manualSum * 10_000) / 10_000;

    const effectiveDailyAvg = sumEffectiveForecastDailyAcrossPlatforms(monthRows);
    const primaryRow = pickPrimaryForecastDetailRow(monthRows) ?? monthRows[0]!;
    const orderedPlatformRows = [
      primaryRow,
      ...monthRows.filter((row) => row !== primaryRow),
    ];
    const parsedPlatformFactors = orderedPlatformRows.map((row) =>
      parseAllCatV41HorizonFactors(row.horizonFactors),
    );
    const aggregatedFactors = aggregateAllCatV41HorizonFactorsForDisplay(parsedPlatformFactors);
    const allCatV41Factors =
      aggregatedFactors && orderedPlatformRows.length > 1
        ? {
            ...aggregatedFactors,
            platformContributions: orderedPlatformRows.map((row, index) => {
              const factors = parsedPlatformFactors[index];
              const forecast = Number(row.forecastDailyAvg);
              return {
                platform: normalizeSalesPlatform(row.platform),
                forecastDailyAvg: Number.isFinite(forecast) ? forecast : 0,
                levelDaily: factors?.levelDaily,
                seasonalDaily: factors?.seasonalDaily,
                anchorDaily: factors?.anchorDaily,
                tier: factors?.tier ?? row.profileSegment ?? undefined,
              };
            }),
          }
        : aggregatedFactors;
    const categoryFactors = buildCategoryFactors(
      input.seasonalityLookup,
      input.category,
      h.month,
    );
    const baselineDailyAvg = baselineSum > 0 ? baselineSum : null;

    const platformBreakdown: ForecastPlatformDailyBreakdown[] | undefined =
      orderedPlatformRows.length > 1
        ? orderedPlatformRows.map((row) => {
            const daily = mapForecastDailyFields({
              forecastDailyAvg: row.forecastDailyAvg,
              manualDailyAvg: row.manualDailyAvg,
            });
            return {
              platform: normalizeSalesPlatform(row.platform),
              forecastDailyAvg: daily.forecastDailyAvg,
              manualDailyAvg: daily.manualDailyAvg,
              effectiveDailyAvg: daily.effectiveDailyAvg,
            };
          })
        : undefined;

    const regionBreakdown = buildRegionBreakdownFromRows(monthRows);

    const aiAssist = parseAiAssistMeta(primaryRow.horizonFactors);
    const forecastDailyP10 = sumNullableDaily(monthRows, 'forecastDailyP10');
    const forecastDailyP90 = sumNullableDaily(monthRows, 'forecastDailyP90');
    return {
      id: primaryRow.id,
      forecastYear: h.forecastYear,
      month: h.month,
      monthLabel: h.monthLabel,
      forecastDailyAvg,
      manualDailyAvg,
      effectiveDailyAvg,
      forecastDailyP10,
      forecastDailyP50: forecastDailyAvg,
      forecastDailyP90,
      platformBreakdown,
      regionBreakdown,
      adjustReason: primaryRow.adjustReason ?? null,
      baselineDailyAvg,
      lifecycle: primaryRow.lifecycle,
      confidenceLevel: primaryRow.confidenceLevel,
      skuTrendFactor: deriveSkuTrendFactor({
        forecastDailyAvg,
        baselineDailyAvg,
        categoryCombinedFactor: categoryFactors.categoryCombinedFactor,
      }),
      seasonalityFactor: categoryFactors.seasonalityFactor,
      trendFactor: categoryFactors.trendFactor,
      categoryCombinedFactor: categoryFactors.categoryCombinedFactor,
      categoryTrendWasClipped: categoryFactors.categoryTrendWasClipped,
      categoryTrendMatched: categoryFactors.categoryTrendMatched,
      horizonFactors: parseHorizonFactors(primaryRow.horizonFactors),
      allCatV41Factors,
      forecastModel: primaryRow.forecastModel ?? null,
      aiAssistRationale: aiAssist.tooltip,
      aiAssistMode: aiAssist.assistMode,
    };
  });
}

async function withCurrentMonthActual(
  items: ForecastHorizonRow[],
  asOf: Date,
  enabled: boolean | undefined,
): Promise<ForecastHorizonRow[]> {
  if (!enabled || items.length === 0) {
    return items.map((item) => ({
      ...item,
      currentMonthActualDailyAvg: null,
      closedMonthActualDailyAvg: {},
    }));
  }
  const identities = items.map((item) => ({
    skuId: item.skuId,
    platform: item.platform,
    salesRegion: item.salesRegion,
  }));
  const monthLabels = [...new Set(items.flatMap((item) => item.months.map((cell) => cell.monthLabel)))];
  const [currentValues, closedValues] = await Promise.all([
    loadCurrentMonthActualByIdentity({ identities, asOf }),
    loadClosedMonthActualByIdentity({ identities, monthLabels, asOf }),
  ]);
  return applyClosedMonthActual(applyCurrentMonthActual(items, currentValues), closedValues);
}

function resolveHorizonIdentityPage(input: {
  paginateBy: 'identity' | 'detail';
  page: number;
  pageSize: number;
  identityCount: number;
  monthCount: number;
}): {
  total: number;
  identityOffset: number;
  identityLimit: number;
  detailWindow: ReturnType<typeof paginateForecastDetailWindow> | null;
} {
  if (input.paginateBy === 'detail') {
    const detailWindow = paginateForecastDetailWindow({
      identityCount: input.identityCount,
      monthCount: input.monthCount,
      page: input.page,
      pageSize: input.pageSize,
    });
    return {
      total: detailWindow.total,
      identityOffset: detailWindow.identityOffset,
      identityLimit: detailWindow.identityLimit,
      detailWindow,
    };
  }
  const identityOffset = (input.page - 1) * input.pageSize;
  return {
    total: input.identityCount,
    identityOffset,
    identityLimit: input.pageSize,
    detailWindow: null,
  };
}

async function listForecastHorizonAggregated(input: {
  versionId: string;
  station?: string;
  skuId?: string;
  skuCode?: string;
  projectGroups?: string[];
  profileSegment?: string;
  pendingCalibration?: boolean;
  page: number;
  pageSize: number;
  monthCount?: number;
  historyMonthCount: number;
  asOf: Date;
  version: Awaited<ReturnType<typeof getForecastVersionById>>;
  productScope: ProductScope;
  projectGroupScope?: ProjectGroupScope;
  regionScope: ForecastRegionScope;
  splitByRegion: boolean;
  includeCurrentMonthActual?: boolean;
  paginateBy?: 'identity' | 'detail';
}): Promise<ForecastHorizonResult> {
  const stationFilter = normalizeForecastStation(input.station);
  const conditions = [
    eq(salesForecastMonthly.versionId, input.versionId),
    inArray(salesForecastMonthly.platform, [...FORECAST_V41_PLATFORM_CODES]),
    eq(salesForecastMonthly.station, stationFilter),
    productScopeSql(input.productScope),
  ];
  pushRegionScope(conditions, input.regionScope);
  pushSkuProjectGroupScope(conditions, input.projectGroupScope);
  if (input.skuId?.trim()) {
    conditions.push(eq(salesForecastMonthly.skuId, input.skuId.trim()));
  } else {
    pushSkuCodeFilter(conditions, input.skuCode);
  }
  const projectGroupCondition = forecastProjectGroupFilterSql(input.projectGroups);
  if (projectGroupCondition) conditions.push(projectGroupCondition);

  const tierSkuIds = await loadAnchorTierFilteredSkuIds({
    versionId: input.versionId,
    stationFilter,
    profileSegment: input.profileSegment,
    pendingCalibration: input.pendingCalibration,
  });
  if (tierSkuIds !== null) {
    if (!tierSkuIds.length) {
      const horizon = await resolveHorizonForVersionView({
        dataHorizon: [],
        versionId: input.versionId,
        station: stationFilter,
        monthCount: input.monthCount,
        asOf: input.asOf,
        startMonth: input.version?.startMonth,
      });
      const historyHorizon = buildHistoryMonthLabels(input.historyMonthCount, input.asOf);
      return {
        horizon,
        historyHorizon,
        items: [],
        total: 0,
        page: input.page,
        pageSize: input.pageSize,
        version: input.version
          ? {
              id: input.version.id,
              versionName: input.version.versionName,
              status: input.version.status,
              station: input.version.station,
            }
          : null,
        ...horizonAccessoryMeta(input.version, input.productScope, 0),
      };
    }
    conditions.push(inArray(salesForecastMonthly.skuId, tierSkuIds));
  }

  const where = and(...conditions);

  const [countRow, monthLabelRows, seasonalityLookup] = await Promise.all([
    db
      .select({
        count: input.splitByRegion
          ? sql<number>`count(distinct (${salesForecastMonthly.skuId}, ${salesForecastMonthly.salesRegion}))::int`
          : sql<number>`count(distinct ${salesForecastMonthly.skuId})::int`,
      })
      .from(salesForecastMonthly)
      .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
      .where(where),
    db
      .selectDistinct({
        forecastYear: salesForecastMonthly.forecastYear,
        month: salesForecastMonthly.month,
      })
      .from(salesForecastMonthly)
      .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
      .where(where)
      .orderBy(asc(salesForecastMonthly.forecastYear), asc(salesForecastMonthly.month)),
    loadSeasonalityLookup(),
  ]);

  const horizon = await resolveHorizonForVersionView({
    dataHorizon: buildHorizonLabels(monthLabelRows),
    versionId: input.versionId,
    station: stationFilter,
    monthCount: input.monthCount,
    asOf: input.asOf,
    startMonth: input.version?.startMonth,
  });
  const historyHorizon = buildHistoryMonthLabels(input.historyMonthCount, input.asOf);
  const identityCount = countRow[0]?.count ?? 0;
  const pageFetch = resolveHorizonIdentityPage({
    paginateBy: input.paginateBy === 'detail' ? 'detail' : 'identity',
    page: input.page,
    pageSize: input.pageSize,
    identityCount,
    monthCount: horizon.length,
  });

  if (pageFetch.identityLimit <= 0) {
    return {
      horizon,
      historyHorizon,
      items: [],
      total: pageFetch.total,
      page: input.page,
      pageSize: input.pageSize,
      version: input.version
        ? {
            id: input.version.id,
            versionName: input.version.versionName,
            status: input.version.status,
            station: input.version.station,
          }
        : null,
      ...horizonAccessoryMeta(input.version, input.productScope, identityCount),
    };
  }

  const identityResult = await db.execute<{
    skuId: string;
    skuCode: string;
    skuName: string;
    category: string | null;
    salesRegion: string | null;
  }>(sql`
    SELECT
      matched.sku_id AS "skuId",
      matched.sku_code AS "skuCode",
      matched.sku_name AS "skuName",
      matched.category AS "category",
      matched.sales_region AS "salesRegion"
    FROM (
      SELECT DISTINCT
        ${salesForecastMonthly.skuId} AS sku_id,
        ${skus.code} AS sku_code,
        ${skus.name} AS sku_name,
        ${skus.category} AS category,
        ${input.splitByRegion ? salesForecastMonthly.salesRegion : sql`'ALL'`} AS sales_region
      FROM ${salesForecastMonthly}
      INNER JOIN ${skus} ON ${eq(skus.id, salesForecastMonthly.skuId)}
      WHERE ${where}
    ) matched
    ORDER BY
      ${profileSegmentSortRankSql(
        buildAggregatedAnchorSegmentSql({
          versionId: input.versionId,
          stationFilter,
          skuIdExpr: sql`matched.sku_id`,
        }),
      )} ASC,
      matched.sku_code ASC,
      matched.sales_region ASC
    LIMIT ${pageFetch.identityLimit}
    OFFSET ${pageFetch.identityOffset}
  `);
  const identityRows = Array.from(identityResult);

  if (!identityRows.length) {
    return {
      horizon,
      historyHorizon,
      items: [],
      total: pageFetch.total,
      page: input.page,
      pageSize: input.pageSize,
      version: input.version
        ? {
            id: input.version.id,
            versionName: input.version.versionName,
            status: input.version.status,
            station: input.version.station,
          }
        : null,
      ...horizonAccessoryMeta(input.version, input.productScope, identityCount),
    };
  }

  const skuIds = Array.from(new Set(identityRows.map((row) => row.skuId)));
  const identityKeySet = new Set(
    identityRows.map((row) =>
      horizonIdentityKey({
        skuId: row.skuId,
        platform: 'ALL',
        salesRegion: row.salesRegion,
        splitByRegion: input.splitByRegion,
      }),
    ),
  );

  const detailRows = await db
    .select({
      id: salesForecastMonthly.id,
      skuId: salesForecastMonthly.skuId,
      station: salesForecastMonthly.station,
      salesRegion: salesForecastMonthly.salesRegion,
      platform: salesForecastMonthly.platform,
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
      forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
      forecastDailyP10: salesForecastMonthly.forecastDailyP10,
      forecastDailyP90: salesForecastMonthly.forecastDailyP90,
      adjustReason: salesForecastMonthly.adjustReason,
      baselineDailyAvg: salesForecastMonthly.baselineDailyAvg,
      lifecycle: salesForecastMonthly.lifecycle,
      confidenceLevel: salesForecastMonthly.confidenceLevel,
      horizonFactors: salesForecastMonthly.horizonFactors,
      forecastModel: salesForecastMonthly.forecastModel,
      forecastProfileClass: salesForecastMonthly.forecastProfileClass,
      profileSegment: salesForecastMonthly.profileSegment,
      skuCode: skus.code,
      skuName: skus.name,
      category: skus.category,
    })
    .from(salesForecastMonthly)
    .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    .where(
      and(
        eq(salesForecastMonthly.versionId, input.versionId),
        eq(salesForecastMonthly.station, stationFilter),
        inArray(salesForecastMonthly.skuId, skuIds),
        inArray(salesForecastMonthly.platform, [...FORECAST_V41_PLATFORM_CODES]),
        regionScopeCondition(input.regionScope),
      ),
    )
    .orderBy(asc(skus.code), asc(salesForecastMonthly.forecastYear), asc(salesForecastMonthly.month));

  const filteredDetailRows = detailRows.filter((row) =>
    identityKeySet.has(
      horizonIdentityKey({
        skuId: row.skuId,
        platform: 'ALL',
        salesRegion: row.salesRegion,
        splitByRegion: input.splitByRegion,
      }),
    ),
  );

  const historyQtyBySku = historyHorizon.length
    ? await loadHistoryQtyAggregated({ skuIds, historyHorizon })
    : new Map<string, Map<string, number>>();

  const rowsByIdentity = new Map<string, ForecastDetailRow[]>();
  const profileByIdentity = new Map<
    string,
    { forecastProfileClass: string | null; profileSegment: string | null }
  >();

  for (const row of filteredDetailRows) {
    const key = horizonIdentityKey({
      skuId: row.skuId,
      platform: 'ALL',
      salesRegion: row.salesRegion,
      splitByRegion: input.splitByRegion,
    });
    const list = rowsByIdentity.get(key) ?? [];
    list.push(row);
    rowsByIdentity.set(key, list);
  }

  for (const [key, skuRows] of rowsByIdentity) {
    const primary = resolveAnchorForecastDetailRow(skuRows);
    if (primary && (primary.profileSegment || primary.forecastProfileClass)) {
      profileByIdentity.set(key, {
        forecastProfileClass: primary.forecastProfileClass ?? null,
        profileSegment: primary.profileSegment ?? null,
      });
    }
  }

  const items: ForecastHorizonRow[] = identityRows.map((identity) => {
    const key = horizonIdentityKey({
      skuId: identity.skuId,
      platform: 'ALL',
      salesRegion: identity.salesRegion,
      splitByRegion: input.splitByRegion,
    });
    const platformRows = rowsByIdentity.get(key) ?? [];
    const months = aggregateHorizonCellsForIdentity({
      rows: platformRows,
      horizon,
      category: identity.category,
      seasonalityLookup,
    });
    const lifecycle = months.find((cell) => cell.lifecycle)?.lifecycle ?? null;
    const qtyByMonth = historyQtyBySku.get(`ALL::${identity.skuId}`) ?? new Map<string, number>();
    const historyMonths = buildHistoryCellsForSku(historyHorizon, qtyByMonth);
    const profile = profileByIdentity.get(key);

    return {
      skuId: identity.skuId,
      skuCode: identity.skuCode,
      skuName: identity.skuName,
      category: identity.category,
      station: FORECAST_GLOBAL_STATION,
      platform: 'ALL',
      salesRegion: displayedSalesRegion(input.splitByRegion, identity.salesRegion, input.regionScope),
      lifecycle,
      forecastProfileClass: profile?.forecastProfileClass ?? null,
      profileSegment: profile?.profileSegment ?? null,
      months,
      historyMonths,
      currentMonthActualDailyAvg: null,
      closedMonthActualDailyAvg: {},
    };
  });

  const slicedItems = pageFetch.detailWindow
    ? sliceHorizonItemsForDetailPage(items, pageFetch.detailWindow)
    : items;
  const itemsWithActual = await withCurrentMonthActual(
    slicedItems,
    input.asOf,
    input.includeCurrentMonthActual,
  );

  return {
    horizon,
    historyHorizon,
    items: itemsWithActual,
    total: pageFetch.total,
    page: input.page,
    pageSize: input.pageSize,
    version: input.version
      ? {
          id: input.version.id,
          versionName: input.version.versionName,
          status: input.version.status,
          station: input.version.station,
        }
      : null,
    ...horizonAccessoryMeta(input.version, input.productScope, identityCount),
  };
}

export async function listForecastHorizon(input: {
  versionId?: string;
  station?: string;
  platform?: string;
  /** 分渠道视角下要列出的渠道；空表示全部渠道各一行 */
  platforms?: string[];
  /** merged：全渠道合计一行；by_channel：每渠道一行。缺省时按 platform 兼容旧查询 */
  channelView?: string;
  skuId?: string;
  skuCode?: string;
  projectGroup?: string;
  projectGroups?: string[];
  profileSegment?: string;
  pendingCalibration?: boolean;
  page?: number;
  pageSize?: number;
  monthCount?: number;
  historyMonthCount?: number;
  asOf?: Date;
  productScope?: ProductScope;
  projectGroupScope?: ProjectGroupScope;
  salesRegion?: string;
  /** 与平台多选相同：分区域时列出这些区域；空表示全部区域 */
  salesRegions?: string[];
  /** 分区域：每个销售区域一行；否则把区域叶子加总成一行 */
  splitByRegion?: boolean;
  includeCurrentMonthActual?: boolean;
  /** identity：按 SKU×平台×区域计页（导出）；detail：按明细月行计页（页面长表） */
  paginateBy?: 'identity' | 'detail';
}): Promise<ForecastHorizonResult> {
  const productScope = parseProductScope(input.productScope);
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
  const paginateBy = input.paginateBy === 'detail' ? 'detail' : 'identity';
  const asOf = input.asOf ?? new Date();
  const monthCount =
    input.monthCount != null && Number.isFinite(input.monthCount)
      ? Math.min(MAX_FORECAST_MONTH_COUNT, Math.max(1, Math.floor(input.monthCount)))
      : undefined;
  const historyMonthCount =
    input.historyMonthCount != null && Number.isFinite(input.historyMonthCount)
      ? Math.min(36, Math.max(0, Math.floor(input.historyMonthCount)))
      : 0;

  const explicitVersionId = input.versionId?.trim() || undefined;
  if (
    !explicitVersionId ||
    (input.projectGroupScope?.mode === 'restricted' &&
      input.projectGroupScope.groups.length === 0)
  ) {
    return {
      horizon: [],
      historyHorizon: [],
      items: [],
      total: 0,
      page,
      pageSize,
      version: null,
      excludeAccessories: true,
      accessoryEmptyReason: null,
    };
  }
  const versionId = explicitVersionId;
  const version = await getForecastVersionById(versionId);
  const stationFilter = normalizeForecastStation(input.station);
  const regionScope = await resolveForecastRegionScope(versionId, [
    ...(input.salesRegions ?? []),
    ...(input.salesRegion ? [input.salesRegion] : []),
  ]);
  const splitByRegion = input.splitByRegion === true;

  const projectGroupFilters = resolveProjectGroupFilters({
    projectGroup: input.projectGroup,
    projectGroups: input.projectGroups,
  });
  const channelQuery = resolveForecastChannelQuery({
    channelView: input.channelView,
    platform: input.platform,
    platforms: input.platforms,
  });
  if (channelQuery.channelView === 'merged') {
    return listForecastHorizonAggregated({
      versionId,
      station: stationFilter,
      skuId: input.skuId,
      skuCode: input.skuCode,
      projectGroups: projectGroupFilters,
      profileSegment: input.profileSegment,
      pendingCalibration: input.pendingCalibration,
      page,
      pageSize,
      monthCount,
      historyMonthCount,
      asOf,
      version,
      productScope,
      projectGroupScope: input.projectGroupScope,
      regionScope,
      splitByRegion,
      includeCurrentMonthActual: input.includeCurrentMonthActual,
      paginateBy,
    });
  }

  const platforms = channelQuery.platforms;
  if (!platforms.length) {
    return {
      horizon: [],
      historyHorizon: buildHistoryMonthLabels(historyMonthCount, asOf),
      items: [],
      total: 0,
      page,
      pageSize,
      version: version
        ? {
            id: version.id,
            versionName: version.versionName,
            status: version.status,
            station: version.station,
          }
        : null,
      ...horizonAccessoryMeta(version, productScope, 0),
    };
  }

  const conditions = [
    eq(salesForecastMonthly.versionId, versionId),
    eq(salesForecastMonthly.station, stationFilter),
    inArray(salesForecastMonthly.platform, platforms),
    productScopeSql(productScope),
  ];
  pushRegionScope(conditions, regionScope);
  pushSkuProjectGroupScope(conditions, input.projectGroupScope);
  if (input.skuId?.trim()) {
    conditions.push(eq(salesForecastMonthly.skuId, input.skuId.trim()));
  } else {
    pushSkuCodeFilter(conditions, input.skuCode);
  }
  const projectGroupCondition = forecastProjectGroupFilterSql(projectGroupFilters);
  if (projectGroupCondition) conditions.push(projectGroupCondition);
  if (versionId) {
    appendHorizonPlatformTierFilter(conditions, {
      versionId,
      profileSegment: input.profileSegment,
      pendingCalibration: input.pendingCalibration,
    });
  }

  const where = and(...conditions);

  const [countRow, monthLabelRows, seasonalityLookup] = await Promise.all([
    db
      .select({
        count: splitByRegion
          ? sql<number>`count(distinct (${salesForecastMonthly.skuId}, ${salesForecastMonthly.platform}, ${salesForecastMonthly.salesRegion}))::int`
          : sql<number>`count(distinct (${salesForecastMonthly.skuId}, ${salesForecastMonthly.platform}))::int`,
      })
      .from(salesForecastMonthly)
      .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
      .where(where),
    db
      .selectDistinct({
        forecastYear: salesForecastMonthly.forecastYear,
        month: salesForecastMonthly.month,
      })
      .from(salesForecastMonthly)
      .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
      .where(where)
      .orderBy(asc(salesForecastMonthly.forecastYear), asc(salesForecastMonthly.month)),
    loadSeasonalityLookup(),
  ]);

  const horizon = await resolveHorizonForVersionView({
    dataHorizon: buildHorizonLabels(monthLabelRows),
    versionId,
    station: stationFilter,
    platform: platforms.length === 1 ? platforms[0] : undefined,
    monthCount,
    asOf,
    startMonth: version?.startMonth,
  });
  const historyHorizon = buildHistoryMonthLabels(historyMonthCount, asOf);
  const identityCount = countRow[0]?.count ?? 0;
  const pageFetch = resolveHorizonIdentityPage({
    paginateBy,
    page,
    pageSize,
    identityCount,
    monthCount: horizon.length,
  });

  if (pageFetch.identityLimit <= 0) {
    return {
      horizon,
      historyHorizon,
      items: [],
      total: pageFetch.total,
      page,
      pageSize,
      version: version
        ? {
            id: version.id,
            versionName: version.versionName,
            status: version.status,
            station: version.station,
          }
        : null,
      ...horizonAccessoryMeta(version, productScope, identityCount),
    };
  }

  const identityResult = await db.execute<{
    skuId: string;
    skuCode: string;
    skuName: string;
    category: string | null;
    platform: string;
    salesRegion: string | null;
  }>(sql`
    SELECT
      matched.sku_id AS "skuId",
      matched.sku_code AS "skuCode",
      matched.sku_name AS "skuName",
      matched.category AS "category",
      matched.platform AS "platform",
      matched.sales_region AS "salesRegion"
    FROM (
      SELECT DISTINCT
        ${salesForecastMonthly.skuId} AS sku_id,
        ${skus.code} AS sku_code,
        ${skus.name} AS sku_name,
        ${skus.category} AS category,
        ${salesForecastMonthly.platform} AS platform,
        ${splitByRegion ? salesForecastMonthly.salesRegion : sql`'ALL'`} AS sales_region
      FROM ${salesForecastMonthly}
      INNER JOIN ${skus} ON ${eq(skus.id, salesForecastMonthly.skuId)}
      WHERE ${where}
    ) matched
    ORDER BY
      ${profileSegmentSortRankSql(
        buildPlatformAnchorSegmentSql({
          versionId,
          stationFilter,
          platformExpr: sql`matched.platform`,
          skuIdExpr: sql`matched.sku_id`,
        }),
      )} ASC,
      matched.sku_code ASC,
      matched.sales_region ASC,
      matched.platform ASC
    LIMIT ${pageFetch.identityLimit}
    OFFSET ${pageFetch.identityOffset}
  `);
  const identityRows = Array.from(identityResult);

  if (!identityRows.length) {
    return {
      horizon,
      historyHorizon,
      items: [],
      total: pageFetch.total,
      page,
      pageSize,
      version: version
        ? {
            id: version.id,
            versionName: version.versionName,
            status: version.status,
            station: version.station,
          }
        : null,
      ...horizonAccessoryMeta(version, productScope, identityCount),
    };
  }

  const rowKeyOf = (skuId: string, platform: string, salesRegion?: string | null) =>
    horizonIdentityKey({ skuId, platform, salesRegion, splitByRegion });

  const identityKeySet = new Set(
    identityRows.map((row) => rowKeyOf(row.skuId, row.platform, row.salesRegion)),
  );
  const skuIds = Array.from(new Set(identityRows.map((row) => row.skuId)));

  const detailRows = await db
    .select({
      id: salesForecastMonthly.id,
      skuId: salesForecastMonthly.skuId,
      station: salesForecastMonthly.station,
      salesRegion: salesForecastMonthly.salesRegion,
      platform: salesForecastMonthly.platform,
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
      forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
      forecastDailyP10: salesForecastMonthly.forecastDailyP10,
      forecastDailyP90: salesForecastMonthly.forecastDailyP90,
      adjustReason: salesForecastMonthly.adjustReason,
      baselineDailyAvg: salesForecastMonthly.baselineDailyAvg,
      lifecycle: salesForecastMonthly.lifecycle,
      confidenceLevel: salesForecastMonthly.confidenceLevel,
      horizonFactors: salesForecastMonthly.horizonFactors,
      forecastModel: salesForecastMonthly.forecastModel,
      forecastProfileClass: salesForecastMonthly.forecastProfileClass,
      profileSegment: salesForecastMonthly.profileSegment,
      skuCode: skus.code,
      skuName: skus.name,
      category: skus.category,
    })
    .from(salesForecastMonthly)
    .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    .where(
      and(
        eq(salesForecastMonthly.versionId, versionId),
        eq(salesForecastMonthly.station, stationFilter),
        inArray(salesForecastMonthly.skuId, skuIds),
        inArray(salesForecastMonthly.platform, platforms),
        regionScopeCondition(regionScope),
      ),
    )
    .orderBy(asc(skus.code), asc(salesForecastMonthly.forecastYear), asc(salesForecastMonthly.month));

  const [filteredDetailRows, historyQtyBySkuPlatform] = await Promise.all([
    Promise.resolve(
      detailRows.filter((row) =>
        identityKeySet.has(rowKeyOf(row.skuId, row.platform, row.salesRegion)),
      ),
    ),
    historyHorizon.length
      ? loadHistoryQtyBySkuPlatform({ identities: identityRows, historyHorizon })
      : Promise.resolve(new Map<string, Map<string, number>>()),
  ]);

  const profileByIdentity = new Map<
    string,
    { forecastProfileClass: string | null; profileSegment: string | null }
  >();
  const detailRowsByIdentity = new Map<string, ForecastDetailRow[]>();

  for (const row of filteredDetailRows) {
    const key = rowKeyOf(row.skuId, row.platform, row.salesRegion);
    const list = detailRowsByIdentity.get(key) ?? [];
    list.push(row);
    detailRowsByIdentity.set(key, list);
  }

  for (const [key, identityRowsForKey] of detailRowsByIdentity) {
    const primary = resolveAnchorForecastDetailRow(identityRowsForKey);
    if (primary && (primary.profileSegment || primary.forecastProfileClass)) {
      profileByIdentity.set(key, {
        forecastProfileClass: primary.forecastProfileClass ?? null,
        profileSegment: primary.profileSegment ?? null,
      });
    }
  }

  const items: ForecastHorizonRow[] = identityRows.map((identity) => {
    const key = rowKeyOf(identity.skuId, identity.platform, identity.salesRegion);
    const orderedMonths = aggregateHorizonCellsForIdentity({
      rows: detailRowsByIdentity.get(key) ?? [],
      horizon,
      category: identity.category,
      seasonalityLookup,
    });
    const lifecycle = orderedMonths.find((cell) => cell.lifecycle)?.lifecycle ?? null;

    const historyKey = `${normalizeSalesPlatform(identity.platform)}::${identity.skuId}`;
    const qtyByMonth = historyQtyBySkuPlatform.get(historyKey) ?? new Map<string, number>();
    const historyMonths = buildHistoryCellsForSku(historyHorizon, qtyByMonth);

    const profile = profileByIdentity.get(key);
    return {
      skuId: identity.skuId,
      skuCode: identity.skuCode,
      skuName: identity.skuName,
      category: identity.category,
      station: FORECAST_GLOBAL_STATION,
      platform: identity.platform,
      salesRegion: displayedSalesRegion(splitByRegion, identity.salesRegion, regionScope),
      lifecycle,
      forecastProfileClass: profile?.forecastProfileClass ?? null,
      profileSegment: profile?.profileSegment ?? null,
      months: orderedMonths,
      historyMonths,
      currentMonthActualDailyAvg: null,
      closedMonthActualDailyAvg: {},
    };
  });

  const slicedItems = pageFetch.detailWindow
    ? sliceHorizonItemsForDetailPage(items, pageFetch.detailWindow)
    : items;
  const itemsWithActual = await withCurrentMonthActual(
    slicedItems,
    asOf,
    input.includeCurrentMonthActual,
  );

  return {
    horizon,
    historyHorizon,
    items: itemsWithActual,
    total: pageFetch.total,
    page,
    pageSize,
    version: version
      ? {
          id: version.id,
          versionName: version.versionName,
          status: version.status,
          station: version.station,
        }
      : null,
    ...horizonAccessoryMeta(version, productScope, identityCount),
  };
}
