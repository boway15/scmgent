import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { db, salesHistoryMonthly, skus } from '@scm/db';
import { monthOf, resolveSkuSeasonStation } from './forecast-seasonal-index.js';

export const CATEGORY_TREND_CLIP_MIN = 0.8;
export const CATEGORY_TREND_CLIP_MAX = 1.2;
export const CATEGORY_TREND_SHRINK_K = 5000;
export const CATEGORY_TREND_WINDOW_MONTHS = 3;

export type CategoryTrendLevel = 'category' | 'project_group' | 'station' | 'flat';

export type CategoryTrendSalePoint = {
  skuId: string;
  year: number;
  month: number;
  qty: number;
  category: string;
  projectGroup: string;
  station: string;
};

export type CategoryTrendSeries = {
  level: Exclude<CategoryTrendLevel, 'flat'>;
  station: string;
  dimensionValue: string;
  rawRatio: number;
  sampleQty: number;
};

export type ResolvedCategoryTrend = {
  factor: number;
  rawRatio: number;
  level: CategoryTrendLevel;
  sampleQty: number;
  dimensionValue: string;
  station: string;
};

export type CategoryTrendContext = {
  historyCapEnd: string;
  asOfMonth: string;
  k: number;
  clipMin: number;
  clipMax: number;
  series: CategoryTrendSeries[];
  resolve(input: {
    category?: string | null;
    projectGroup?: string | null;
    salesCountry?: string | null;
    station?: string | null;
  }): ResolvedCategoryTrend;
};

const contextCache = new Map<string, Promise<CategoryTrendContext>>();

export function clearCategoryTrendContextCache(): void {
  contextCache.clear();
}

function monthIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = monthIndex(year, month) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

function roundFactor(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function clipTrend(value: number, clipMin: number, clipMax: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(clipMax, Math.max(clipMin, value));
}

function seriesKey(level: string, station: string, dimensionValue: string): string {
  return `${level}::${station}::${dimensionValue}`;
}

/**
 * 同口径同比类目趋势（严格独立于季节性）：
 * 比较 [cap-2 .. cap] 3 个完整月与去年同期 [cap-14 .. cap-12] 3 个完整月，
 * 仅纳入在去年同期窗口内已有动销的 SKU（like-for-like），防止新品上架虚增类目趋势。
 */
export function computeLikeForLikeCategoryTrend(
  points: Array<Pick<CategoryTrendSalePoint, 'skuId' | 'year' | 'month' | 'qty'>>,
  capYear: number,
  capMonth: number,
  windowMonths = CATEGORY_TREND_WINDOW_MONTHS,
): { rawRatio: number; sampleQty: number } | null {
  const capIdx = monthIndex(capYear, capMonth);
  const recentStart = capIdx - (windowMonths - 1);
  const priorEnd = capIdx - 12;
  const priorStart = priorEnd - (windowMonths - 1);

  const recentBySku = new Map<string, number>();
  const priorBySku = new Map<string, number>();

  for (const point of points) {
    const qty = Number(point.qty) || 0;
    if (qty <= 0) continue;
    const idx = monthIndex(point.year, point.month);
    if (idx >= recentStart && idx <= capIdx) {
      recentBySku.set(point.skuId, (recentBySku.get(point.skuId) ?? 0) + qty);
    } else if (idx >= priorStart && idx <= priorEnd) {
      priorBySku.set(point.skuId, (priorBySku.get(point.skuId) ?? 0) + qty);
    }
  }

  let recentTotal = 0;
  let priorTotal = 0;
  for (const [skuId, priorQty] of priorBySku.entries()) {
    if (priorQty <= 0) continue;
    const recentQty = recentBySku.get(skuId) ?? 0;
    if (recentQty <= 0) continue;
    recentTotal += recentQty;
    priorTotal += priorQty;
  }

  if (priorTotal <= 0 || recentTotal <= 0) return null;
  return {
    rawRatio: roundFactor(recentTotal / priorTotal),
    sampleQty: Math.round(priorTotal),
  };
}

export function buildCategoryTrendSeries(input: {
  points: CategoryTrendSalePoint[];
  capYear: number;
  capMonth: number;
  windowMonths?: number;
}): CategoryTrendSeries[] {
  const groups = new Map<
    string,
    {
      meta: Omit<CategoryTrendSeries, 'rawRatio' | 'sampleQty'>;
      points: CategoryTrendSalePoint[];
    }
  >();

  const push = (
    level: Exclude<CategoryTrendLevel, 'flat'>,
    station: string,
    dimensionValue: string,
    point: CategoryTrendSalePoint,
  ) => {
    const key = seriesKey(level, station, dimensionValue);
    const group = groups.get(key) ?? {
      meta: { level, station, dimensionValue },
      points: [],
    };
    group.points.push(point);
    groups.set(key, group);
  };

  for (const point of input.points) {
    const station = point.station || 'ALL';
    const projectGroup = point.projectGroup.trim() || '(未分组)';
    const category = point.category.trim() || '(未分类)';
    push('station', station, station, point);
    push('project_group', station, projectGroup, point);
    push('category', station, `${projectGroup}||${category}`, point);
  }

  const series: CategoryTrendSeries[] = [];
  for (const group of groups.values()) {
    const computed = computeLikeForLikeCategoryTrend(
      group.points,
      input.capYear,
      input.capMonth,
      input.windowMonths,
    );
    if (!computed) continue;
    series.push({ ...group.meta, ...computed });
  }
  return series;
}

function shrinkTrend(
  childRatio: number | null,
  childSampleQty: number,
  parentFactor: number,
  k: number,
  clipMin: number,
  clipMax: number,
): number {
  if (childRatio == null || !(childSampleQty > 0)) return parentFactor;
  const weight = childSampleQty / (childSampleQty + Math.max(1, k));
  const clippedChild = clipTrend(childRatio, clipMin, clipMax);
  return roundFactor(clipTrend(weight * clippedChild + (1 - weight) * parentFactor, clipMin, clipMax));
}

export function createCategoryTrendContext(input: {
  historyCapEnd: Date;
  series: CategoryTrendSeries[];
  k?: number;
  clipMin?: number;
  clipMax?: number;
}): CategoryTrendContext {
  const k = input.k ?? CATEGORY_TREND_SHRINK_K;
  const clipMin = input.clipMin ?? CATEGORY_TREND_CLIP_MIN;
  const clipMax = input.clipMax ?? CATEGORY_TREND_CLIP_MAX;
  const cap = monthOf(input.historyCapEnd);
  const lookup = new Map(
    input.series.map((row) => [seriesKey(row.level, row.station, row.dimensionValue), row]),
  );

  return {
    historyCapEnd: input.historyCapEnd.toISOString().slice(0, 10),
    asOfMonth: `${cap.year}-${String(cap.month).padStart(2, '0')}`,
    k,
    clipMin,
    clipMax,
    series: input.series,
    resolve(sku) {
      const station = resolveSkuSeasonStation(sku);
      const projectGroup = sku.projectGroup?.trim() || '(未分组)';
      const category = sku.category?.trim() || '(未分类)';

      const stationRaw = lookup.get(seriesKey('station', station, station));
      const stationFactor = shrinkTrend(
        stationRaw?.rawRatio ?? null,
        stationRaw?.sampleQty ?? 0,
        1,
        k,
        clipMin,
        clipMax,
      );

      const projectRaw = lookup.get(seriesKey('project_group', station, projectGroup));
      const projectFactor = shrinkTrend(
        projectRaw?.rawRatio ?? null,
        projectRaw?.sampleQty ?? 0,
        stationFactor,
        k,
        clipMin,
        clipMax,
      );

      const categoryRaw = lookup.get(
        seriesKey('category', station, `${projectGroup}||${category}`),
      );
      const categoryFactor = shrinkTrend(
        categoryRaw?.rawRatio ?? null,
        categoryRaw?.sampleQty ?? 0,
        projectFactor,
        k,
        clipMin,
        clipMax,
      );

      if ((categoryRaw?.sampleQty ?? 0) > 0) {
        return {
          factor: categoryFactor,
          rawRatio: categoryRaw!.rawRatio,
          level: 'category',
          sampleQty: categoryRaw!.sampleQty,
          dimensionValue: `${projectGroup}||${category}`,
          station,
        };
      }
      if ((projectRaw?.sampleQty ?? 0) > 0) {
        return {
          factor: projectFactor,
          rawRatio: projectRaw!.rawRatio,
          level: 'project_group',
          sampleQty: projectRaw!.sampleQty,
          dimensionValue: projectGroup,
          station,
        };
      }
      if ((stationRaw?.sampleQty ?? 0) > 0) {
        return {
          factor: stationFactor,
          rawRatio: stationRaw!.rawRatio,
          level: 'station',
          sampleQty: stationRaw!.sampleQty,
          dimensionValue: station,
          station,
        };
      }
      return {
        factor: 1,
        rawRatio: 1,
        level: 'flat',
        sampleQty: 0,
        dimensionValue: station,
        station,
      };
    },
  };
}

export async function buildCategoryTrendContext(input: {
  historyCapEnd: Date;
  k?: number;
  clipMin?: number;
  clipMax?: number;
}): Promise<CategoryTrendContext> {
  const cap = monthOf(input.historyCapEnd);
  const k = input.k ?? CATEGORY_TREND_SHRINK_K;
  const clipMin = input.clipMin ?? CATEGORY_TREND_CLIP_MIN;
  const clipMax = input.clipMax ?? CATEGORY_TREND_CLIP_MAX;
  const cacheKey = `${cap.year}-${cap.month}|${k}|${clipMin}|${clipMax}`;
  const cached = contextCache.get(cacheKey);
  if (cached) return cached;

  const pending = loadCategoryTrendContext(input.historyCapEnd, { k, clipMin, clipMax }).catch(
    (err) => {
      contextCache.delete(cacheKey);
      throw err;
    },
  );
  contextCache.set(cacheKey, pending);
  return pending;
}

async function loadCategoryTrendContext(
  historyCapEnd: Date,
  opts: { k: number; clipMin: number; clipMax: number },
): Promise<CategoryTrendContext> {
  const cap = monthOf(historyCapEnd);
  const start = shiftMonth(cap.year, cap.month, -(12 + CATEGORY_TREND_WINDOW_MONTHS - 1));
  const startKey = start.year * 100 + start.month;
  const endKey = cap.year * 100 + cap.month;

  const rows = await db
    .select({
      skuId: salesHistoryMonthly.skuId,
      year: salesHistoryMonthly.saleYear,
      month: salesHistoryMonthly.month,
      qty: sql<number>`sum(${salesHistoryMonthly.qtySold})::int`,
      category: sql<string>`coalesce(nullif(${salesHistoryMonthly.category}, ''), ${skus.category}, '')`,
      projectGroup: sql<string>`coalesce(${skus.projectGroup}, '')`,
      salesCountry: sql<string>`coalesce(${skus.salesCountry}, '')`,
    })
    .from(salesHistoryMonthly)
    .innerJoin(skus, eq(skus.id, salesHistoryMonthly.skuId))
    .where(
      and(
        gte(sql`${salesHistoryMonthly.saleYear} * 100 + ${salesHistoryMonthly.month}`, startKey),
        lte(sql`${salesHistoryMonthly.saleYear} * 100 + ${salesHistoryMonthly.month}`, endKey),
      ),
    )
    .groupBy(
      salesHistoryMonthly.skuId,
      salesHistoryMonthly.saleYear,
      salesHistoryMonthly.month,
      sql`coalesce(nullif(${salesHistoryMonthly.category}, ''), ${skus.category}, '')`,
      skus.projectGroup,
      skus.salesCountry,
    );

  const points: CategoryTrendSalePoint[] = rows.map((row) => ({
    skuId: row.skuId,
    year: row.year,
    month: row.month,
    qty: Number(row.qty) || 0,
    category: row.category ?? '',
    projectGroup: row.projectGroup ?? '',
    station: resolveSkuSeasonStation({
      salesCountry: row.salesCountry,
      projectGroup: row.projectGroup,
    }),
  }));

  const series = buildCategoryTrendSeries({
    points,
    capYear: cap.year,
    capMonth: cap.month,
  });

  return createCategoryTrendContext({
    historyCapEnd,
    series,
    k: opts.k,
    clipMin: opts.clipMin,
    clipMax: opts.clipMax,
  });
}
