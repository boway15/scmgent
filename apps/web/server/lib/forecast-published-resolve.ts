import { and, eq, inArray, ne } from 'drizzle-orm';
import { db, salesForecastMonthly, salesForecastVersions } from '@scm/db';
import {
  aggregateForecastP90Rows,
  aggregateForecastRows,
  forecastMonthKey,
  mapForecastDailyFields,
  normalizeSalesPlatform,
  resolveT99ReplenishmentFallbackDaily,
  type HorizonDemandSource,
} from './forecast-demand.js';
import { resolveAnchorProfileSegment } from './forecast-horizon.js';
import { profileClassFromSegment } from './forecast-profile-class.js';
import { FORECAST_GLOBAL_STATION } from './forecast-station-scope.js';
import { isForecastV41PlatformCode } from './forecast-platform-scope.js';
import { isForecastStartMonthBacktest } from './forecast-start-month.js';

export type PublishedForecastEntry = {
  map: Map<string, number>;
  lifecycle?: string;
  versionId: string | null;
  profileSegment?: string;
  /** 分层字母，供第 3–6 月远月缓冲使用。 */
  profileClass?: string | null;
  /** 全站 P90 日均，月 key 与 map 相同。 */
  p90Map?: Map<string, number>;

  /** 若任一 T99 月用了近期动销兜底，标记便于补货审计 */
  demandSource?: HorizonDemandSource;
};

/** 已发布版本无 t99FloorDiscount 时冻结为 0.6，避免静默套用新生成默认 0.8 */
export const T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT = 0.6;

export function resolveT99FallbackDiscountFromFactors(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT;
  const discount = Number((raw as Record<string, unknown>).t99FloorDiscount);
  if (Number.isFinite(discount) && discount > 0) return discount;
  return T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT;
}

function t99FallbackFromHorizonFactors(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return 0;
  const value = raw as Record<string, unknown>;
  const recent30 = Number(value.recent30DailyAvg);
  const recent90 = Number(value.recent90DailyAvg);
  return resolveT99ReplenishmentFallbackDaily({
    recent30DailyAvg: Number.isFinite(recent30) ? recent30 : null,
    recent90DailyAvg: Number.isFinite(recent90) ? recent90 : null,
    discount: resolveT99FallbackDiscountFromFactors(raw),
  });
}

/** 纯函数：同一 SKU 在多个已发布版本中取 publishedAt 最新者 */
export function pickLatestPublishedVersionPerSku(
  rows: Array<{ skuId: string; versionId: string; publishedAt: Date | null }>,
): Map<string, string> {
  const best = new Map<string, { versionId: string; publishedAt: number }>();
  for (const row of rows) {
    const ts = row.publishedAt?.getTime() ?? 0;
    const prev = best.get(row.skuId);
    if (!prev || ts > prev.publishedAt) {
      best.set(row.skuId, { versionId: row.versionId, publishedAt: ts });
    }
  }
  return new Map([...best.entries()].map(([skuId, item]) => [skuId, item.versionId]));
}

export type FormalPublishedVersionRow = {
  id: string;
  startMonth: string | null;
  publishedAt: Date | null;
};

/** 已发布版本中 start_month 最大且非回测者；并列取 published_at 最新 */
export function findLatestFormalPublishedVersionId(
  rows: readonly FormalPublishedVersionRow[],
  now = new Date(),
): string | null {
  let best: { id: string; startMonth: string; publishedAt: number } | null = null;
  for (const row of rows) {
    const startMonth = row.startMonth?.trim();
    if (!startMonth || isForecastStartMonthBacktest(startMonth, now)) continue;
    const publishedAt = row.publishedAt?.getTime() ?? 0;
    if (
      !best ||
      startMonth > best.startMonth ||
      (startMonth === best.startMonth && publishedAt > best.publishedAt)
    ) {
      best = { id: row.id, startMonth, publishedAt };
    }
  }
  return best?.id ?? null;
}

export function pickPublishedVersionStrategy(input: {
  formalPublishedVersionId: string | null;
  mosaicBySku: Map<string, string>;
  /** 正式版内有叶子行的 SKU；未提供时凡在 skuIds 内均映射正式版 */
  formalVersionSkuIds?: Set<string>;
  skuIds?: string[];
}): Map<string, string> {
  if (!input.formalPublishedVersionId) {
    return new Map(input.mosaicBySku);
  }
  const skuIds = input.skuIds ?? [...input.mosaicBySku.keys()];
  const formalSku = input.formalVersionSkuIds;
  const result = new Map<string, string>();
  for (const skuId of skuIds) {
    if (!formalSku || formalSku.has(skuId)) {
      result.set(skuId, input.formalPublishedVersionId);
    } else {
      const mosaic = input.mosaicBySku.get(skuId);
      if (mosaic) result.set(skuId, mosaic);
    }
  }
  return result;
}

const SKU_IN_CHUNK = 2000;

export async function resolvePublishedVersionIdBySkuIds(
  skuIds: string[],
  station: string = FORECAST_GLOBAL_STATION,
  options?: { preferRegionLeaves?: boolean },
): Promise<Map<string, string>> {
  if (!skuIds.length) return new Map();

  const preferRegion = options?.preferRegionLeaves ?? true;
  // 先取已发布版本 id（通常只有少数几个），再按 version_id + sku_id 走 version_sku_idx。
  const publishedVersions = await db
    .select({
      id: salesForecastVersions.id,
      publishedAt: salesForecastVersions.publishedAt,
      startMonth: salesForecastVersions.startMonth,
    })
    .from(salesForecastVersions)
    .where(eq(salesForecastVersions.status, 'published'));
  if (!publishedVersions.length) return new Map();

  const formalPublishedVersionId = findLatestFormalPublishedVersionId(publishedVersions);

  const publishedAtById = new Map(
    publishedVersions.map((row) => [row.id, row.publishedAt] as const),
  );
  const publishedIds = publishedVersions.map((row) => row.id);

  const rows: Array<{
    skuId: string;
    versionId: string;
    publishedAt: Date | null;
  }> = [];

  for (let offset = 0; offset < skuIds.length; offset += SKU_IN_CHUNK) {
    const chunk = skuIds.slice(offset, offset + SKU_IN_CHUNK);
    const chunkRows = await db
      .selectDistinct({
        skuId: salesForecastMonthly.skuId,
        versionId: salesForecastMonthly.versionId,
      })
      .from(salesForecastMonthly)
      .where(
        and(
          inArray(salesForecastMonthly.versionId, publishedIds),
          inArray(salesForecastMonthly.skuId, chunk),
          eq(salesForecastMonthly.station, station),
          preferRegion ? ne(salesForecastMonthly.salesRegion, 'ALL') : undefined,
        ),
      );
    for (const row of chunkRows) {
      if (!row.versionId) continue;
      rows.push({
        skuId: row.skuId,
        versionId: row.versionId,
        publishedAt: publishedAtById.get(row.versionId) ?? null,
      });
    }
  }

  const mosaicBySku = pickLatestPublishedVersionPerSku(rows);

  let formalVersionSkuIds: Set<string> | undefined;
  if (formalPublishedVersionId) {
    formalVersionSkuIds = new Set<string>();
    for (let offset = 0; offset < skuIds.length; offset += SKU_IN_CHUNK) {
      const chunk = skuIds.slice(offset, offset + SKU_IN_CHUNK);
      const chunkRows = await db
        .selectDistinct({ skuId: salesForecastMonthly.skuId })
        .from(salesForecastMonthly)
        .where(
          and(
            eq(salesForecastMonthly.versionId, formalPublishedVersionId),
            inArray(salesForecastMonthly.skuId, chunk),
            eq(salesForecastMonthly.station, station),
            preferRegion ? ne(salesForecastMonthly.salesRegion, 'ALL') : undefined,
          ),
        );
      for (const row of chunkRows) {
        formalVersionSkuIds.add(row.skuId);
      }
    }
  }

  // 新主路径不回退遗留 sales_region='ALL'（迁移前全站口径仅只读查看）
  return pickPublishedVersionStrategy({
    formalPublishedVersionId,
    mosaicBySku,
    formalVersionSkuIds,
    skuIds,
  });
}

export async function resolvePublishedVersionIdForSku(
  skuId: string,
  station: string = FORECAST_GLOBAL_STATION,
): Promise<string | null> {
  const map = await resolvePublishedVersionIdBySkuIds([skuId], station);
  return map.get(skuId) ?? null;
}

export async function loadMergedPublishedForecastBySkuIds(
  skuIds: string[],
  station: string = FORECAST_GLOBAL_STATION,
  options?: {
    preferRegionLeaves?: boolean;
    /** 调用方已解析的版本映射，避免补货流水线 merged+leaf 各查一遍 */
    versionBySkuId?: Map<string, string>;
  },
): Promise<Map<string, PublishedForecastEntry>> {
  const result = new Map<string, PublishedForecastEntry>();
  if (!skuIds.length) return result;

  const preferRegion = options?.preferRegionLeaves ?? true;
  const versionBySkuId =
    options?.versionBySkuId ??
    (await resolvePublishedVersionIdBySkuIds(skuIds, station, {
      preferRegionLeaves: preferRegion,
    }));
  const empty: PublishedForecastEntry = { map: new Map(), lifecycle: undefined, versionId: null };

  for (const skuId of skuIds) {
    if (!versionBySkuId.has(skuId)) {
      result.set(skuId, empty);
    }
  }

  const skuIdsByVersion = new Map<string, string[]>();
  for (const [skuId, versionId] of versionBySkuId) {
    const list = skuIdsByVersion.get(versionId) ?? [];
    list.push(skuId);
    skuIdsByVersion.set(versionId, list);
  }

  for (const [versionId, ids] of skuIdsByVersion) {
    const rowsBySku = new Map<
      string,
      Array<{
        skuId: string;
        forecastYear: number;
        month: number;
        forecastDailyAvg: string | null;
        manualDailyAvg: string | null;
        lifecycle: string | null;
        platform: string | null;
        profileSegment: string | null;
        horizonFactors: unknown;
        forecastDailyP90: string | null;
      }>
    >();

    for (let offset = 0; offset < ids.length; offset += SKU_IN_CHUNK) {
      const chunk = ids.slice(offset, offset + SKU_IN_CHUNK);
      const rows = await db
        .select({
          skuId: salesForecastMonthly.skuId,
          forecastYear: salesForecastMonthly.forecastYear,
          month: salesForecastMonthly.month,
          forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
          manualDailyAvg: salesForecastMonthly.manualDailyAvg,
          lifecycle: salesForecastMonthly.lifecycle,
          platform: salesForecastMonthly.platform,
          profileSegment: salesForecastMonthly.profileSegment,
          horizonFactors: salesForecastMonthly.horizonFactors,
          forecastDailyP90: salesForecastMonthly.forecastDailyP90,
        })
        .from(salesForecastMonthly)
        .where(
          and(
            eq(salesForecastMonthly.versionId, versionId),
            eq(salesForecastMonthly.station, station),
            inArray(salesForecastMonthly.skuId, chunk),
            preferRegion ? ne(salesForecastMonthly.salesRegion, 'ALL') : undefined,
          ),
        );
      for (const row of rows) {
        const list = rowsBySku.get(row.skuId) ?? [];
        list.push(row);
        rowsBySku.set(row.skuId, list);
      }
    }

    for (const skuId of ids) {
      const skuRows = rowsBySku.get(skuId) ?? [];
      const lifecycle = skuRows.find((r) => r.lifecycle)?.lifecycle ?? undefined;
      const profileSegment = resolvePublishedSkuProfileSegment(skuRows) ?? undefined;
      let usedT99Fallback = false;
      const map = aggregateForecastRows(
        skuRows.map((r) => {
          const daily = mapForecastDailyFields({
            forecastDailyAvg: r.forecastDailyAvg,
            manualDailyAvg: r.manualDailyAvg,
          });
          let forecastDailyAvg = daily.effectiveDailyAvg;
          if (
            forecastDailyAvg <= 0 &&
            (r.profileSegment ?? '').trim().toUpperCase() === 'T99'
          ) {
            const fallback = t99FallbackFromHorizonFactors(r.horizonFactors);
            if (fallback > 0) {
              forecastDailyAvg = fallback;
              usedT99Fallback = true;
            }
          }
          return {
            forecastYear: r.forecastYear,
            month: r.month,
            forecastDailyAvg,
            platform: r.platform,
          };
        }),
      );
      const p90Map = aggregateForecastP90Rows(
        skuRows.map((row) => ({
          forecastYear: row.forecastYear,
          month: row.month,
          forecastDailyP90: Number(row.forecastDailyP90),
          platform: row.platform,
        })),
      );
      result.set(skuId, {
        map,
        lifecycle,
        profileSegment,
        profileClass: profileClassFromSegment(profileSegment),
        p90Map,
        versionId,
        demandSource: usedT99Fallback ? 't99_fallback' : 'forecast',
      });
    }
  }

  return result;
}

export type PublishedLeafRow = {
  skuId: string;
  salesRegion: string | null;
  platform: string | null;
  forecastYear: number;
  month: number;
  forecastDailyAvg: string | null;
  manualDailyAvg: string | null;
  lifecycle: string | null;
  profileSegment: string | null;
  horizonFactors: unknown;
  forecastDailyP90: string | null;
};

export type PublishedLeafEntry = PublishedForecastEntry & {
  salesRegion: string;
  platform: string;
};

export function publishedLeafKey(salesRegion: string, platform: string): string {
  return `${salesRegion}::${platform}`;
}

/**
 * 纯函数：已发布版本的行 → 叶子 (sales_region × platform) 月曲线。
 * - 遗留 `sales_region='ALL'` 行直接丢弃（不再驱动补货）
 * - 同一区域下既有分平台又有 ALL 平台行时，只取分平台（与全站聚合同规）
 */
export function buildPublishedLeafEntries(
  rows: readonly PublishedLeafRow[],
  versionId: string | null,
): Map<string, PublishedLeafEntry> {
  const byRegion = new Map<string, PublishedLeafRow[]>();
  for (const row of rows) {
    const region = (row.salesRegion ?? '').trim().toUpperCase();
    if (!region || region === 'ALL') continue;
    const list = byRegion.get(region) ?? [];
    list.push(row);
    byRegion.set(region, list);
  }

  const result = new Map<string, PublishedLeafEntry>();
  for (const [region, regionRows] of byRegion) {
    const hasSpecific = regionRows.some((r) => normalizeSalesPlatform(r.platform) !== 'ALL');
    const usable = hasSpecific
      ? regionRows.filter((r) => normalizeSalesPlatform(r.platform) !== 'ALL')
      : regionRows;
    const byPlatform = new Map<string, PublishedLeafRow[]>();
    for (const row of usable) {
      const platform = normalizeSalesPlatform(row.platform);
      const list = byPlatform.get(platform) ?? [];
      list.push(row);
      byPlatform.set(platform, list);
    }
    for (const [platform, leafRows] of byPlatform) {
      let usedT99Fallback = false;
      const map = aggregateForecastRows(
        leafRows.map((r) => {
          const daily = mapForecastDailyFields({
            forecastDailyAvg: r.forecastDailyAvg ?? 0,
            manualDailyAvg: r.manualDailyAvg,
          });
          let forecastDailyAvg = daily.effectiveDailyAvg;
          if (
            forecastDailyAvg <= 0 &&
            (r.profileSegment ?? '').trim().toUpperCase() === 'T99'
          ) {
            const fallback = t99FallbackFromHorizonFactors(r.horizonFactors);
            if (fallback > 0) {
              forecastDailyAvg = fallback;
              usedT99Fallback = true;
            }
          }
          return {
            forecastYear: r.forecastYear,
            month: r.month,
            forecastDailyAvg,
            platform: r.platform ?? undefined,
          };
        }),
      );
      const p90Map = aggregateForecastP90Rows(
        leafRows.map((row) => ({
          forecastYear: row.forecastYear,
          month: row.month,
          forecastDailyP90: Number(row.forecastDailyP90),
          platform: row.platform,
        })),
      );
      const profileSegment = resolvePublishedSkuProfileSegment(leafRows) ?? undefined;
      result.set(publishedLeafKey(region, platform), {
        map,
        p90Map,
        lifecycle: leafRows.find((r) => r.lifecycle)?.lifecycle ?? undefined,
        profileSegment,
        profileClass: profileClassFromSegment(profileSegment),
        versionId,
        demandSource: usedT99Fallback ? 't99_fallback' : 'forecast',
        salesRegion: region,
        platform,
      });
    }
  }
  return result;
}

/**
 * 补货/健康用：按 SKU 加载最新发布版的叶子 (sales_region × platform)。
 * 不回退 `sales_region='ALL'`；无叶子的 SKU 返回空 Map。
 */
export async function loadPublishedLeafForecastBySkuIds(
  skuIds: string[],
  station: string = FORECAST_GLOBAL_STATION,
  options?: { versionBySkuId?: Map<string, string> },
): Promise<Map<string, Map<string, PublishedLeafEntry>>> {
  const result = new Map<string, Map<string, PublishedLeafEntry>>();
  if (!skuIds.length) return result;
  for (const skuId of skuIds) result.set(skuId, new Map());

  const versionBySkuId =
    options?.versionBySkuId ??
    (await resolvePublishedVersionIdBySkuIds(skuIds, station, {
      preferRegionLeaves: true,
    }));
  const skuIdsByVersion = new Map<string, string[]>();
  for (const [skuId, versionId] of versionBySkuId) {
    const list = skuIdsByVersion.get(versionId) ?? [];
    list.push(skuId);
    skuIdsByVersion.set(versionId, list);
  }

  for (const [versionId, ids] of skuIdsByVersion) {
    const rowsBySku = new Map<string, PublishedLeafRow[]>();
    for (let offset = 0; offset < ids.length; offset += SKU_IN_CHUNK) {
      const chunk = ids.slice(offset, offset + SKU_IN_CHUNK);
      const rows = await db
        .select({
          skuId: salesForecastMonthly.skuId,
          salesRegion: salesForecastMonthly.salesRegion,
          platform: salesForecastMonthly.platform,
          forecastYear: salesForecastMonthly.forecastYear,
          month: salesForecastMonthly.month,
          forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
          manualDailyAvg: salesForecastMonthly.manualDailyAvg,
          lifecycle: salesForecastMonthly.lifecycle,
          profileSegment: salesForecastMonthly.profileSegment,
          horizonFactors: salesForecastMonthly.horizonFactors,
          forecastDailyP90: salesForecastMonthly.forecastDailyP90,
        })
        .from(salesForecastMonthly)
        .where(
          and(
            eq(salesForecastMonthly.versionId, versionId),
            eq(salesForecastMonthly.station, station),
            inArray(salesForecastMonthly.skuId, chunk),
            ne(salesForecastMonthly.salesRegion, 'ALL'),
          ),
        );
      for (const row of rows) {
        const list = rowsBySku.get(row.skuId) ?? [];
        list.push(row);
        rowsBySku.set(row.skuId, list);
      }
    }
    for (const skuId of ids) {
      result.set(skuId, buildPublishedLeafEntries(rowsBySku.get(skuId) ?? [], versionId));
    }
  }
  return result;
}

export type PublishedForecastSkuMeta = {
  profileSegment: string | null;
  lifecycle: string | null;
  versionId: string | null;
  /** 分平台月预测日均（已含 manual 生效值） */
  monthByPlatform: Map<string, Map<string, number>>;
};

/** 与月预测列表同一套锚点：首月 + 主渠道（非 T99 优先 AMAZON） */
export function resolvePublishedSkuProfileSegment(
  rows: Array<{
    forecastYear: number;
    month: number;
    platform: string | null;
    profileSegment: string | null;
  }>,
): string | null {
  const mapped = rows.map((row) => ({
    forecastYear: row.forecastYear,
    month: row.month,
    platform: row.platform ?? 'ALL',
    profileSegment: row.profileSegment,
  }));
  const v41Rows = mapped.filter((row) => isForecastV41PlatformCode(normalizeSalesPlatform(row.platform)));
  return resolveAnchorProfileSegment(v41Rows.length ? v41Rows : mapped);
}

/** 已发布月预测元数据：T 分层 + 分平台月形状（供周计划合计/分平台展示） */
export async function loadPublishedForecastSkuMetaBySkuIds(
  skuIds: string[],
  station: string = FORECAST_GLOBAL_STATION,
): Promise<Map<string, PublishedForecastSkuMeta>> {
  const result = new Map<string, PublishedForecastSkuMeta>();
  if (!skuIds.length) return result;

  const versionBySkuId = await resolvePublishedVersionIdBySkuIds(skuIds, station);
  for (const skuId of skuIds) {
    if (!versionBySkuId.has(skuId)) {
      result.set(skuId, {
        profileSegment: null,
        lifecycle: null,
        versionId: null,
        monthByPlatform: new Map(),
      });
    }
  }

  const skuIdsByVersion = new Map<string, string[]>();
  for (const [skuId, versionId] of versionBySkuId) {
    const list = skuIdsByVersion.get(versionId) ?? [];
    list.push(skuId);
    skuIdsByVersion.set(versionId, list);
  }

  for (const [versionId, ids] of skuIdsByVersion) {
    const rowsBySku = new Map<
      string,
      Array<{
        forecastYear: number;
        month: number;
        forecastDailyAvg: string | null;
        manualDailyAvg: string | null;
        lifecycle: string | null;
        platform: string | null;
        profileSegment: string | null;
      }>
    >();

    for (let offset = 0; offset < ids.length; offset += SKU_IN_CHUNK) {
      const chunk = ids.slice(offset, offset + SKU_IN_CHUNK);
      const rows = await db
        .select({
          skuId: salesForecastMonthly.skuId,
          forecastYear: salesForecastMonthly.forecastYear,
          month: salesForecastMonthly.month,
          forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
          manualDailyAvg: salesForecastMonthly.manualDailyAvg,
          lifecycle: salesForecastMonthly.lifecycle,
          platform: salesForecastMonthly.platform,
          profileSegment: salesForecastMonthly.profileSegment,
        })
        .from(salesForecastMonthly)
        .where(
          and(
            eq(salesForecastMonthly.versionId, versionId),
            eq(salesForecastMonthly.station, station),
            inArray(salesForecastMonthly.skuId, chunk),
            ne(salesForecastMonthly.salesRegion, 'ALL'),
          ),
        );
      for (const row of rows) {
        const list = rowsBySku.get(row.skuId) ?? [];
        list.push(row);
        rowsBySku.set(row.skuId, list);
      }
    }

    for (const skuId of ids) {
      const skuRows = rowsBySku.get(skuId) ?? [];
      const monthByPlatform = new Map<string, Map<string, number>>();
      for (const row of skuRows) {
        const platform = normalizeSalesPlatform(row.platform);
        if (!isForecastV41PlatformCode(platform) || platform === 'ALL') continue;
        const daily = mapForecastDailyFields({
          forecastDailyAvg: row.forecastDailyAvg,
          manualDailyAvg: row.manualDailyAvg,
        }).effectiveDailyAvg;
        if (daily <= 0) continue;
        const monthKey = forecastMonthKey(row.forecastYear, row.month);
        const platformMap = monthByPlatform.get(platform) ?? new Map<string, number>();
        platformMap.set(monthKey, (platformMap.get(monthKey) ?? 0) + daily);
        monthByPlatform.set(platform, platformMap);
      }
      result.set(skuId, {
        profileSegment: resolvePublishedSkuProfileSegment(skuRows),
        lifecycle: skuRows.find((row) => row.lifecycle)?.lifecycle ?? null,
        versionId,
        monthByPlatform,
      });
    }
  }

  return result;
}
