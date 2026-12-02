import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { db, reorderSuggestions, skus } from '@scm/db';
import { getSkuNetworkPlanningView } from './inventory-planning-service.js';
import { loadMergedPublishedForecastBySkuIds } from './forecast-published-resolve.js';
import { meanOfForecastPeriods } from './alert-network-coverage.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import {
  buildXunjieRemark,
  defaultExpectedDeliveryFromLeadDays,
  emptyXunjieDraft,
  mergeXunjieIntoMetrics,
  parseXunjieDraft,
  type XunjieDraft,
} from './reorder-xunjie.js';
import { normalizeInventoryHealth } from './inventory-light.js';

export type FromAlertInput = {
  skuId: string;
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

function networkPendingConditions(skuId: string) {
  return and(
    eq(reorderSuggestions.skuId, skuId),
    eq(reorderSuggestions.status, 'pending'),
    isNull(reorderSuggestions.supersededAt),
    or(isNull(reorderSuggestions.fulfillmentRegion), eq(reorderSuggestions.fulfillmentRegion, ''))!,
    or(isNull(reorderSuggestions.platform), eq(reorderSuggestions.platform, ''))!,
  );
}

/**
 * 库存概览「加入补货」：按 SKU 网络规划写入/刷新一条网络维度 pending，
 * 不覆盖定时任务生成的区域×渠道建议。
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

  const view = await getSkuNetworkPlanningView({ skuId: sku.id });
  const suggestedQty = view?.suggestedQty ?? 0;
  const suggestedDate = view?.suggestedDate ?? getShanghaiBusinessDate();
  const planningAvgDaily = view?.avgDaily ?? null;

  const published = await loadMergedPublishedForecastBySkuIds([sku.id]);
  const forecastAvgDaily = meanOfForecastPeriods(published.get(sku.id)?.map);

  const [existing] = await db
    .select({
      id: reorderSuggestions.id,
      warehouseCode: reorderSuggestions.warehouseCode,
      metrics: reorderSuggestions.metrics,
    })
    .from(reorderSuggestions)
    .where(networkPendingConditions(sku.id))
    .orderBy(desc(reorderSuggestions.generatedAt))
    .limit(1);

  const reason = '库存概览加入补货 · 网络口径';

  if (existing) {
    // 保留用户已填写的迅捷字段（目的仓、各平台量、交期、封样/免费、备注），只刷新建议量与规划指标
    const existingDraft = parseXunjieDraft(existing.metrics);
    const preservedDraft: XunjieDraft = {
      ...existingDraft,
      expectedDeliveryDate:
        existingDraft.expectedDeliveryDate ||
        defaultExpectedDeliveryFromLeadDays(sku.leadTimeDays, suggestedDate),
    };
    const preservedMetrics = mergeXunjieIntoMetrics(existing.metrics, preservedDraft, {
      source: 'inventory_alerts',
      scope: 'network',
      forecastAvgDaily: forecastAvgDaily && forecastAvgDaily > 0 ? forecastAvgDaily : null,
      planningAvgDaily,
      planningDemandSource: view?.planningDemandSource ?? null,
    });
    await db
      .update(reorderSuggestions)
      .set({
        suggestedQty,
        suggestedDate,
        warehouseCode: preservedDraft.destWarehouse.trim() || existing.warehouseCode,
        fulfillmentRegion: null,
        platform: null,
        reason,
        healthStatus: normalizeInventoryHealth(view?.healthStatus) ?? null,
        coverageDays: view?.coverageDays != null ? String(view.coverageDays) : null,
        totalLeadDays: view?.leadTime?.totalLeadDays ?? null,
        metrics: preservedMetrics,
      })
      .where(eq(reorderSuggestions.id, existing.id));
    return { id: existing.id, created: false, suggestedQty };
  }

  const draft: XunjieDraft = emptyXunjieDraft({
    destWarehouse: '',
    expectedDeliveryDate: defaultExpectedDeliveryFromLeadDays(sku.leadTimeDays, suggestedDate),
    remark: buildXunjieRemark({
      extra: '库存概览加入补货 · 网络口径',
    }),
  });
  const metrics = mergeXunjieIntoMetrics({}, draft, {
    source: 'inventory_alerts',
    scope: 'network',
    forecastAvgDaily: forecastAvgDaily && forecastAvgDaily > 0 ? forecastAvgDaily : null,
    planningAvgDaily,
    planningDemandSource: view?.planningDemandSource ?? null,
  });

  const [inserted] = await db
    .insert(reorderSuggestions)
    .values({
      skuId: sku.id,
      suggestedQty,
      suggestedDate,
      warehouseCode: null,
      fulfillmentRegion: null,
      platform: null,
      reason,
      healthStatus: normalizeInventoryHealth(view?.healthStatus) ?? null,
      coverageDays: view?.coverageDays != null ? String(view.coverageDays) : null,
      totalLeadDays: view?.leadTime?.totalLeadDays ?? null,
      metrics,
      status: 'pending',
    })
    .returning({ id: reorderSuggestions.id });

  return { id: inserted.id, created: true, suggestedQty };
}
