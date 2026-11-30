import { loadMergedPublishedForecastBySkuIds } from './forecast-published-resolve.js';
import { publishedNetworkAvgDaily } from './alert-network-coverage.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { getSkuNetworkPlanningView } from './inventory-planning-service.js';

export type AlertPlanningEnrichment = {
  forecastAvgDaily: number | null;
  planningAvgDaily: number | null;
  planningDemandSource: 'demand_plan' | 'forecast' | null;
  suggestedQty: number | null;
  suggestedDate: string | null;
  suggestedTransfer: null;
};

const EMPTY: AlertPlanningEnrichment = {
  forecastAvgDaily: null,
  planningAvgDaily: null,
  planningDemandSource: null,
  suggestedQty: null,
  suggestedDate: null,
  suggestedTransfer: null,
};

/** 列表 enrichment 缓存：5 分钟，跨翻页复用 */
const CACHE_TTL_MS = 5 * 60_000;
const CONCURRENCY = 4;

type CacheEntry = { at: number; value: AlertPlanningEnrichment };
const cache = new Map<string, CacheEntry>();

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

function forecastAvgFromPublished(
  published: Awaited<ReturnType<typeof loadMergedPublishedForecastBySkuIds>>,
  skuId: string,
  businessDateYmd: string,
): number | null {
  return publishedNetworkAvgDaily(published.get(skuId), businessDateYmd);
}

/** 将规划详情视图映射为概览 enrichment（便于单测对齐口径） */
export function enrichmentFromPlanningView(
  view: {
    avgDaily: number;
    suggestedQty: number;
    suggestedDate?: string | null;
    planningDemandSource?: 'demand_plan' | 'forecast' | null;
    timeline?: { reorderDate?: string | null } | null;
  } | null,
  forecastAvgDaily: number | null,
): AlertPlanningEnrichment {
  if (!view) {
    return { ...EMPTY, forecastAvgDaily };
  }
  return {
    forecastAvgDaily,
    planningAvgDaily: Number.isFinite(view.avgDaily) ? view.avgDaily : null,
    planningDemandSource: view.planningDemandSource ?? null,
    suggestedQty: Number.isFinite(view.suggestedQty) ? view.suggestedQty : null,
    suggestedDate: view.suggestedDate ?? view.timeline?.reorderDate ?? null,
    suggestedTransfer: null,
  };
}

/**
 * 与规划详情同口径：规划日均 / 建议补货量走 getSkuNetworkPlanningView；
 * 预测日均为已发布销售预测在业务日的前瞻日均（不经需求计划）。
 */
async function loadOne(
  skuId: string,
  published: Awaited<ReturnType<typeof loadMergedPublishedForecastBySkuIds>>,
  businessDateYmd: string,
): Promise<AlertPlanningEnrichment> {
  const forecastAvgDaily = forecastAvgFromPublished(published, skuId, businessDateYmd);
  try {
    const view = await getSkuNetworkPlanningView({ skuId });
    return enrichmentFromPlanningView(view, forecastAvgDaily);
  } catch (err) {
    console.warn('[alert-planning-enrichment] sku failed', skuId, err);
    return { ...EMPTY, forecastAvgDaily };
  }
}

/** 按 skuId 批量拉取网络规划指标；短 TTL 缓存；单 SKU 失败行级降级。 */
export async function loadAlertPlanningEnrichmentBySkuIds(
  skuIds: string[],
): Promise<Map<string, AlertPlanningEnrichment>> {
  const unique = [...new Set(skuIds.filter(Boolean))];
  const result = new Map<string, AlertPlanningEnrichment>();
  if (!unique.length) return result;

  const now = Date.now();
  const missing: string[] = [];
  for (const id of unique) {
    const hit = cache.get(id);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      result.set(id, hit.value);
    } else {
      missing.push(id);
    }
  }

  if (!missing.length) return result;

  const businessDateYmd = getShanghaiBusinessDate();
  const published = await loadMergedPublishedForecastBySkuIds(missing);

  await runWithConcurrency(missing, CONCURRENCY, async (skuId) => {
    const value = await loadOne(skuId, published, businessDateYmd);
    cache.set(skuId, { at: Date.now(), value });
    result.set(skuId, value);
  });

  return result;
}

export function attachAlertPlanningEnrichment<T extends { skuId: string }>(
  items: T[],
  bySku: Map<string, AlertPlanningEnrichment>,
): Array<T & AlertPlanningEnrichment> {
  return items.map((item) => {
    const enrich = bySku.get(item.skuId) ?? EMPTY;
    return { ...item, ...enrich };
  });
}

export function clearAlertPlanningEnrichmentCache(): void {
  cache.clear();
}
