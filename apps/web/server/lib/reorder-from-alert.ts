import { and, desc, eq, isNull } from 'drizzle-orm';
import { db, reorderSuggestions, skus } from '@scm/db';
import { getSkuNetworkPlanningView } from './inventory-planning-service.js';
import {
  loadMergedPublishedForecastBySkuIds,
  loadPublishedLeafForecastBySkuIds,
} from './forecast-published-resolve.js';
import { meanOfForecastPeriods } from './alert-network-coverage.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import {
  buildXunjieRemark,
  defaultExpectedDeliveryFromLeadDays,
  emptyXunjieDraft,
  formatPlatformShares,
  mergeXunjieIntoMetrics,
  parseXunjieDraft,
  type PlatformShareRef,
  type XunjieDraft,
} from './reorder-xunjie.js';
import { INVENTORY_HEALTH_LABEL, normalizeInventoryHealth } from './inventory-light.js';
import { loadDailySalesBySkuIds } from './sales-history-query.js';
import { loadRegionMappingTables } from './region-mapping.js';
import { bucketSalesByRegionPlatform } from './region-channel-planning.js';
import { normalizeSalesPlatformSync } from './sales-platform.js';

function normalizeRegion(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase();
}

export type FromAlertInput = {
  skuId: string;
  fulfillmentRegion?: string | null;
};

export type FromAlertResult = {
  id: string;
  created: boolean;
  suggestedQty: number;
};

/** 仅匹配「网络口径」建议：区域与平台都为空 */
export function isNetworkScopeSuggestion(row: {
  fulfillmentRegion?: string | null;
  platform?: string | null;
}): boolean {
  const region = row.fulfillmentRegion?.trim() ?? '';
  const platform = row.platform?.trim() ?? '';
  return !region && !platform;
}

/** 根据已发布预测叶子（无预测时回退近 60 天动销）计算各履约区域涉及的平台及参考占比 */
export async function loadRegionPlatformSharesForSku(
  skuId: string,
): Promise<Map<string, PlatformShareRef[]>> {
  const out = new Map<string, PlatformShareRef[]>();
  const leafBySku = await loadPublishedLeafForecastBySkuIds([skuId]);
  const leaves = leafBySku.get(skuId);

  if (leaves && leaves.size > 0) {
    const byRegion = new Map<string, Map<string, number>>();
    for (const [key, leaf] of leaves.entries()) {
      const [rawRegion, rawPlatform] = key.split('::');
      const region = normalizeRegion(rawRegion);
      const platform = rawPlatform?.trim().toUpperCase();
      if (!region || !platform) continue;
      const mean = meanOfForecastPeriods(leaf.map) ?? 0;
      if (mean <= 0) continue;
      let pMap = byRegion.get(region);
      if (!pMap) {
        pMap = new Map();
        byRegion.set(region, pMap);
      }
      pMap.set(platform, (pMap.get(platform) ?? 0) + mean);
    }
    for (const [region, pMap] of byRegion.entries()) {
      const total = [...pMap.values()].reduce((a, b) => a + b, 0);
      if (total <= 0) continue;
      out.set(
        region,
        [...pMap.entries()]
          .map(([platform, v]) => ({ platform, weight: v / total }))
          .sort((a, b) => b.weight - a.weight || a.platform.localeCompare(b.platform)),
      );
    }
  }

  // 若已发布预测没有覆盖到平台构成，回退近 60 天历史销量按区域聚合各平台动销占比
  if (out.size === 0) {
    const [salesBySku, tables] = await Promise.all([
      loadDailySalesBySkuIds([skuId], 60),
      loadRegionMappingTables(db),
    ]);
    const rows = salesBySku.get(skuId) ?? [];
    const buckets = bucketSalesByRegionPlatform(rows, tables, normalizeSalesPlatformSync);
    const byRegion = new Map<string, Map<string, number>>();
    for (const [key, bucketRows] of buckets.entries()) {
      const [rawRegion, rawPlatform] = key.split('::');
      const region = normalizeRegion(rawRegion);
      const platform = rawPlatform?.trim().toUpperCase();
      if (!region || region === 'UNMAPPED' || !platform) continue;
      const qty = bucketRows.reduce(
        (sum, r) => sum + (Number.isFinite(r.qtySold) && r.qtySold > 0 ? r.qtySold : 0),
        0,
      );
      if (qty <= 0) continue;
      let pMap = byRegion.get(region);
      if (!pMap) {
        pMap = new Map();
        byRegion.set(region, pMap);
      }
      pMap.set(platform, (pMap.get(platform) ?? 0) + qty);
    }
    for (const [region, pMap] of byRegion.entries()) {
      const total = [...pMap.values()].reduce((a, b) => a + b, 0);
      if (total <= 0) continue;
      out.set(
        region,
        [...pMap.entries()]
          .map(([platform, v]) => ({ platform, weight: v / total }))
          .sort((a, b) => b.weight - a.weight || a.platform.localeCompare(b.platform)),
      );
    }
  }

  return out;
}

function formatHealthLabel(raw: string | null | undefined): string {
  const key = normalizeInventoryHealth(raw);
  return key ? INVENTORY_HEALTH_LABEL[key] : '';
}

/** 构造带备货原因、区域与平台说明的备货备注 */
export function buildAlertStockingRemark(params: {
  fulfillmentRegion?: string | null;
  regionShares: Map<string, PlatformShareRef[]>;
  reason?: string | null;
  suggestedQty?: number | null;
  healthStatus?: string | null;
  coverageDays?: number | null;
  suggestedDate?: string | null;
}): string {
  const contextBits: string[] = [];
  const reason = params.reason?.trim();
  if (reason) contextBits.push(`备货原因: ${reason}`);
  if (params.suggestedQty != null && Number.isFinite(params.suggestedQty)) {
    contextBits.push(`建议备货 ${Math.round(params.suggestedQty)}`);
  }
  const health = formatHealthLabel(params.healthStatus);
  if (health) contextBits.push(`健康: ${health}`);
  if (params.coverageDays != null && Number.isFinite(params.coverageDays)) {
    contextBits.push(`覆盖 ${params.coverageDays.toFixed(1)} 天`);
  }
  const suggestedDate = params.suggestedDate?.trim().slice(0, 10);
  if (suggestedDate) contextBits.push(`建议下单日 ${suggestedDate}`);

  const focusRegion = normalizeRegion(params.fulfillmentRegion);
  let scopeDetail: string;
  if (focusRegion) {
    const shareText = formatPlatformShares(params.regionShares.get(focusRegion));
    scopeDetail = shareText
      ? `区域: ${focusRegion}；涉及平台: ${shareText}；库存共用，数量合并至主备货列`
      : `区域: ${focusRegion}；库存共用，数量合并至主备货列`;
  } else {
    const regionParts: string[] = [];
    for (const [region, shares] of [...params.regionShares.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      const shareText = formatPlatformShares(shares);
      regionParts.push(shareText ? `${region}(${shareText})` : region);
    }
    scopeDetail = regionParts.length
      ? `区域: ${regionParts.join('、')}；库存共用，数量合并至主备货列`
      : '库存概览加入备货 · 全网口径（库存共用）';
  }

  return buildXunjieRemark({ extra: [...contextBits, scopeDetail].join('；') });
}

export const ALERT_STOCKING_BATCH_LIMIT = 100;

/**
 * 同一 SKU 只保留一条。只选了一个区域时记该区域；选了多个区域时按全网口径。
 */
export function collapseAlertStockingInputs(items: FromAlertInput[]): FromAlertInput[] {
  const regionsBySku = new Map<string, Set<string>>();
  const order: string[] = [];
  for (const item of items) {
    const skuId = item.skuId?.trim();
    if (!skuId) continue;
    let regions = regionsBySku.get(skuId);
    if (!regions) {
      regions = new Set();
      regionsBySku.set(skuId, regions);
      order.push(skuId);
    }
    const region = normalizeRegion(item.fulfillmentRegion);
    if (region) regions.add(region);
  }
  return order.map((skuId) => {
    const regions = regionsBySku.get(skuId) ?? new Set<string>();
    return {
      skuId,
      fulfillmentRegion: regions.size === 1 ? [...regions][0]! : null,
    };
  });
}

function skuPendingConditions(skuId: string) {
  return and(
    eq(reorderSuggestions.skuId, skuId),
    eq(reorderSuggestions.status, 'pending'),
    isNull(reorderSuggestions.supersededAt),
  );
}

/**
 * 库存概览「加入备货」：每 SKU 维护 1 条 pending 备货建议，
 * 数量统一记入主备货数量列（suggestedQty），备注自动说明涉及区域与平台构成。
 */
export async function upsertReorderSuggestionFromAlert(
  input: FromAlertInput,
): Promise<FromAlertResult> {
  const [sku] = await db
    .select({
      id: skus.id,
      code: skus.code,
      leadTimeDays: skus.leadTimeDays,
    })
    .from(skus)
    .where(eq(skus.id, input.skuId))
    .limit(1);
  if (!sku) {
    throw Object.assign(new Error('SKU 不存在'), { status: 404 });
  }

  const focusRegion = normalizeRegion(input.fulfillmentRegion) || null;
  const [view, published, regionShares] = await Promise.all([
    getSkuNetworkPlanningView({ skuId: sku.id }),
    loadMergedPublishedForecastBySkuIds([sku.id]),
    loadRegionPlatformSharesForSku(sku.id),
  ]);
  const suggestedQty = view?.suggestedQty ?? 0;
  const suggestedDate = view?.suggestedDate ?? getShanghaiBusinessDate();
  const planningAvgDaily = view?.avgDaily ?? null;
  const forecastAvgDaily = meanOfForecastPeriods(published.get(sku.id)?.map);

  const [existing] = await db
    .select({
      id: reorderSuggestions.id,
      warehouseCode: reorderSuggestions.warehouseCode,
      fulfillmentRegion: reorderSuggestions.fulfillmentRegion,
      metrics: reorderSuggestions.metrics,
    })
    .from(reorderSuggestions)
    .where(skuPendingConditions(sku.id))
    .orderBy(desc(reorderSuggestions.generatedAt))
    .limit(1);

  const reason = focusRegion
    ? `库存概览加入备货 · ${focusRegion} 区域`
    : '库存概览加入备货 · 全网口径';
  const healthStatus = normalizeInventoryHealth(view?.healthStatus);
  const coverageDays = view?.coverageDays != null && Number.isFinite(view.coverageDays) ? view.coverageDays : null;
  const autoRemark = buildAlertStockingRemark({
    fulfillmentRegion: focusRegion,
    regionShares,
    reason,
    suggestedQty,
    healthStatus,
    coverageDays,
    suggestedDate,
  });
  const metricExtras = {
    source: 'inventory_alerts' as const,
    scope: focusRegion ? 'region' : 'network',
    forecastAvgDaily: forecastAvgDaily && forecastAvgDaily > 0 ? forecastAvgDaily : null,
    planningAvgDaily,
    planningDemandSource: view?.planningDemandSource ?? null,
    recommendedQty: suggestedQty,
  };

  if (existing) {
    const existingDraft = parseXunjieDraft(existing.metrics);
    const manuallyEdited =
      existing.metrics &&
      typeof existing.metrics === 'object' &&
      (existing.metrics as Record<string, unknown>).manuallyEdited === true;
    const preservedDraft: XunjieDraft = {
      ...existingDraft,
      expectedDeliveryDate:
        existingDraft.expectedDeliveryDate ||
        defaultExpectedDeliveryFromLeadDays(sku.leadTimeDays, suggestedDate),
      // 已手工修改备注时保留用户原备注；否则刷新最新的区域与平台说明
      remark: manuallyEdited && existingDraft.remark.trim() ? existingDraft.remark : autoRemark,
    };
    const preservedMetrics = mergeXunjieIntoMetrics(existing.metrics, preservedDraft, metricExtras);
    await db
      .update(reorderSuggestions)
      .set({
        suggestedQty,
        suggestedDate,
        warehouseCode: preservedDraft.destWarehouse.trim() || existing.warehouseCode,
        fulfillmentRegion: focusRegion ?? existing.fulfillmentRegion ?? null,
        platform: null,
        reason,
        healthStatus,
        coverageDays: coverageDays != null ? String(coverageDays) : null,
        totalLeadDays: view?.leadTime?.totalLeadDays ?? null,
        metrics: preservedMetrics,
      })
      .where(eq(reorderSuggestions.id, existing.id));
    return { id: existing.id, created: false, suggestedQty };
  }

  const draft: XunjieDraft = emptyXunjieDraft({
    destWarehouse: '',
    expectedDeliveryDate: defaultExpectedDeliveryFromLeadDays(sku.leadTimeDays, suggestedDate),
    remark: autoRemark,
  });
  const metrics = mergeXunjieIntoMetrics({}, draft, metricExtras);

  const [inserted] = await db
    .insert(reorderSuggestions)
    .values({
      skuId: sku.id,
      suggestedQty,
      suggestedDate,
      warehouseCode: null,
      fulfillmentRegion: focusRegion,
      platform: null,
      reason,
      healthStatus,
      coverageDays: coverageDays != null ? String(coverageDays) : null,
      totalLeadDays: view?.leadTime?.totalLeadDays ?? null,
      metrics,
      status: 'pending',
    })
    .returning({ id: reorderSuggestions.id });

  return { id: inserted.id, created: true, suggestedQty };
}

export type BatchFromAlertResult = {
  created: number;
  updated: number;
  failed: Array<{ skuId: string; message: string }>;
  results: FromAlertResult[];
};

export async function upsertReorderSuggestionsFromAlerts(
  items: FromAlertInput[],
): Promise<BatchFromAlertResult> {
  const collapsed = collapseAlertStockingInputs(items);
  const result: BatchFromAlertResult = { created: 0, updated: 0, failed: [], results: [] };
  for (const item of collapsed) {
    try {
      const row = await upsertReorderSuggestionFromAlert(item);
      result.results.push(row);
      if (row.created) result.created += 1;
      else result.updated += 1;
    } catch (err) {
      result.failed.push({
        skuId: item.skuId,
        message: err instanceof Error ? err.message : '加入失败',
      });
    }
  }
  return result;
}
