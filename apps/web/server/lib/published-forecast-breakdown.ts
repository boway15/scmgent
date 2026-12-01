import { eq } from 'drizzle-orm';
import { db, salesForecastVersions, skus } from '@scm/db';
import { meanOfForecastPeriods } from './alert-network-coverage.js';
import {
  loadMergedPublishedForecastBySkuIds,
  loadPublishedLeafForecastBySkuIds,
} from './forecast-published-resolve.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';

export type PublishedForecastBreakdown = {
  skuId: string;
  skuCode: string;
  skuName: string | null;
  versionNo: string | null;
  publishedAt: string | null;
  /** 业务日所在自然月，供明细标出「当期」，不参与平均值。 */
  currentPeriod: string;
  periods: string[];
  network: Array<number | null>;
  networkAvg: number | null;
  leaves: Array<{
    salesRegion: string;
    platform: string;
    values: Array<number | null>;
    /** 该叶子全周期算术平均，与列表本单元「预测日均」同一函数，0 也计入。 */
    avg: number | null;
  }>;
};

function periodValue(map: Map<string, number>, period: string): number | null {
  if (!map.has(period)) return null;
  const value = map.get(period);
  return value != null && Number.isFinite(value) ? value : null;
}

/** 把已发布全网曲线和区域×平台叶子对齐成同一组周期。全网平均与列表「预测日均」同一函数。 */
export function buildPublishedForecastBreakdown(input: {
  skuId: string;
  skuCode: string;
  skuName: string | null;
  versionNo: string | null;
  publishedAt: string | null;
  currentPeriod: string;
  networkMap: Map<string, number>;
  leaves: Array<{ salesRegion: string; platform: string; map: Map<string, number> }>;
}): PublishedForecastBreakdown {
  const periods = [...input.networkMap.keys()].sort((left, right) => left.localeCompare(right));
  const leaves = [...input.leaves].sort(
    (left, right) =>
      left.salesRegion.localeCompare(right.salesRegion) ||
      left.platform.localeCompare(right.platform),
  );
  return {
    skuId: input.skuId,
    skuCode: input.skuCode,
    skuName: input.skuName,
    versionNo: input.versionNo,
    publishedAt: input.publishedAt,
    currentPeriod: input.currentPeriod,
    periods,
    network: periods.map((period) => periodValue(input.networkMap, period)),
    networkAvg: meanOfForecastPeriods(input.networkMap),
    leaves: leaves.map((leaf) => ({
      salesRegion: leaf.salesRegion,
      platform: leaf.platform,
      values: periods.map((period) => periodValue(leaf.map, period)),
      avg: meanOfForecastPeriods(leaf.map),
    })),
  };
}

export async function loadPublishedForecastBreakdown(
  skuId: string,
): Promise<PublishedForecastBreakdown | null> {
  const [sku] = await db
    .select({ id: skus.id, code: skus.code, name: skus.name })
    .from(skus)
    .where(eq(skus.id, skuId))
    .limit(1);
  if (!sku) return null;

  const [merged, leafBySku] = await Promise.all([
    loadMergedPublishedForecastBySkuIds([sku.id]),
    loadPublishedLeafForecastBySkuIds([sku.id]),
  ]);
  const network = merged.get(sku.id);
  const versionId = network?.versionId ?? null;
  const [version] = versionId
    ? await db
        .select({
          versionNo: salesForecastVersions.versionNo,
          publishedAt: salesForecastVersions.publishedAt,
        })
        .from(salesForecastVersions)
        .where(eq(salesForecastVersions.id, versionId))
        .limit(1)
    : [];

  return buildPublishedForecastBreakdown({
    skuId: sku.id,
    skuCode: sku.code,
    skuName: sku.name,
    versionNo: version?.versionNo ?? null,
    publishedAt: version?.publishedAt ? new Date(version.publishedAt).toISOString() : null,
    currentPeriod: getShanghaiBusinessDate().slice(0, 7),
    networkMap: network?.map ?? new Map(),
    leaves: [...(leafBySku.get(sku.id)?.values() ?? [])].map((leaf) => ({
      salesRegion: leaf.salesRegion,
      platform: leaf.platform,
      map: leaf.map,
    })),
  });
}
