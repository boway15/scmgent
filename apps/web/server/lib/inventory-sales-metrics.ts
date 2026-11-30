import { allocateByShare, type ShareParseResult } from './inventory-share-allocation.js';
import { isGrayLifecycle, isSlowMovingStock } from './inventory-light.js';
import { REPLENISHMENT_DEFAULTS } from '../rules/replenishment/params.js';

export type InventorySalesRiskTag =
  | 'stockout_risk'
  | 'slow_moving'
  | 'imbalance'
  | 'unallocated';

export type RegionalSalesWindow = {
  region: string;
  sales7d: number;
  sales14d: number;
  sales30d: number;
};

/**
 * 按履约区域分摊销量。US 只进美国仓区，EU（含墨西哥、巴西）只进德国和平台仓_欧。
 * 该区域没有对应仓区权重时不摊到其他区域。UNMAPPED 仍按全部占比分摊。
 */
export function allocateRegionalSalesWindows(params: {
  byRegion: RegionalSalesWindow[];
  share: ShareParseResult;
  regionOfWarehouse: (warehouse: string) => string;
}): Map<string, { sales7d: number; sales14d: number; sales30d: number; shareWeight: number }> {
  const out = new Map<
    string,
    { sales7d: number; sales14d: number; sales30d: number; shareWeight: number }
  >();
  if (params.share.method !== 'sales_share' || params.share.weights.length === 0) return out;

  const add = (
    warehouse: string,
    sales7d: number,
    sales14d: number,
    sales30d: number,
    shareWeight: number,
  ) => {
    const prev = out.get(warehouse);
    if (prev) {
      prev.sales7d += sales7d;
      prev.sales14d += sales14d;
      prev.sales30d += sales30d;
      return;
    }
    out.set(warehouse, { sales7d, sales14d, sales30d, shareWeight });
  };

  for (const bucket of params.byRegion) {
    if (!(bucket.sales7d || bucket.sales14d || bucket.sales30d)) continue;
    const weights =
      bucket.region === 'UNMAPPED'
        ? params.share.weights
        : params.share.weights.filter(
            (weight) => params.regionOfWarehouse(weight.warehouse) === bucket.region,
          );
    const sum = weights.reduce((total, weight) => total + weight.weight, 0);
    if (!(sum > 0)) continue;
    const regionalShare: ShareParseResult = {
      method: 'sales_share',
      shareSum: 1,
      shareSumWarning: false,
      weights: weights.map((weight) => ({
        warehouse: weight.warehouse,
        weight: weight.weight / sum,
      })),
    };
    const allocated = allocateSalesWindows({
      sales7d: bucket.sales7d,
      sales14d: bucket.sales14d,
      sales30d: bucket.sales30d,
      share: regionalShare,
    });
    for (const [warehouse, row] of allocated) {
      const original = params.share.weights.find((weight) => weight.warehouse === warehouse);
      add(warehouse, row.sales7d, row.sales14d, row.sales30d, original?.weight ?? row.shareWeight);
    }
  }
  return out;
}

export function allocateSalesWindows(params: {
  sales7d: number;
  sales14d: number;
  sales30d: number;
  share: ShareParseResult;
}): Map<string, { sales7d: number; sales14d: number; sales30d: number; shareWeight: number }> {
  if (params.share.method !== 'sales_share' || params.share.weights.length === 0) {
    return new Map();
  }
  const a7 = allocateByShare(params.sales7d, params.share);
  const a14 = allocateByShare(params.sales14d, params.share);
  const a30 = allocateByShare(params.sales30d, params.share);
  const out = new Map<
    string,
    { sales7d: number; sales14d: number; sales30d: number; shareWeight: number }
  >();
  for (const w of params.share.weights) {
    out.set(w.warehouse, {
      sales7d: a7.get(w.warehouse) ?? 0,
      sales14d: a14.get(w.warehouse) ?? 0,
      sales30d: a30.get(w.warehouse) ?? 0,
      shareWeight: w.weight,
    });
  }
  return out;
}

export function calcCoverDays(effectiveQty: number, avgDaily30d: number): number | null {
  if (!(avgDaily30d > 0)) return null;
  return effectiveQty / avgDaily30d;
}

export function calcSellThrough30d(sales30d: number, effectiveQty: number): number | null {
  const denom = sales30d + effectiveQty;
  if (!(denom > 0)) return null;
  return sales30d / denom;
}

export function buildRiskTags(params: {
  shareMethod: 'sales_share' | 'unallocated' | 'native_warehouse';
  effectiveQty: number;
  coverDays: number | null;
  avgDaily30d: number;
  lifecycle?: string | null;
  totalLeadDays: number;
  peerCoverDays: Array<number | null>;
  overstockThresholdDays?: number;
  slowMovingDailyMax?: number;
  slowMovingMinCoverageDays?: number;
}): { tags: InventorySalesRiskTag[]; primaryRisk: InventorySalesRiskTag | null } {
  const overstock =
    params.overstockThresholdDays ?? REPLENISHMENT_DEFAULTS.overstockThresholdDays;
  const tags: InventorySalesRiskTag[] = [];

  if (
    params.coverDays != null &&
    Number.isFinite(params.coverDays) &&
    params.coverDays <= params.totalLeadDays
  ) {
    tags.push('stockout_risk');
  }

  if (
    isGrayLifecycle(params.lifecycle) ||
    (params.coverDays != null &&
      isSlowMovingStock({
        effectiveQty: params.effectiveQty,
        avgDaily: params.avgDaily30d,
        coverageDays: params.coverDays,
        thresholds: {
          maxDaily: params.slowMovingDailyMax ?? REPLENISHMENT_DEFAULTS.slowMovingDailyMax,
          minCoverageDays:
            params.slowMovingMinCoverageDays ?? REPLENISHMENT_DEFAULTS.slowMovingMinCoverageDays,
        },
      }))
  ) {
    tags.push('slow_moving');
  }

  const coverDaysForImbalance = [...params.peerCoverDays, params.coverDays];
  const hasLow = coverDaysForImbalance.some(
    (d) => d != null && Number.isFinite(d) && d <= params.totalLeadDays,
  );
  const hasHigh = coverDaysForImbalance.some(
    (d) => d != null && Number.isFinite(d) && d >= overstock,
  );
  if (hasLow && hasHigh) tags.push('imbalance');

  if (params.shareMethod === 'unallocated' && params.effectiveQty > 0) {
    tags.push('unallocated');
  }

  const order: InventorySalesRiskTag[] = [
    'stockout_risk',
    'slow_moving',
    'imbalance',
    'unallocated',
  ];
  const primaryRisk = order.find((t) => tags.includes(t)) ?? null;
  return { tags, primaryRisk };
}

/** 指挥台覆盖组距（与缺货提前期阈值独立） */
export const COVER_BAND_VERSION = 'v1' as const;

export type CoverBandKey = 'd0_14' | 'd15_30' | 'd31_90' | 'd90_plus' | 'no_velocity';

export const COVER_BAND_LABELS: Record<CoverBandKey, string> = {
  d0_14: '0–14 天',
  d15_30: '15–30 天',
  d31_90: '31–90 天',
  d90_plus: '90 天以上',
  no_velocity: '无动销',
};

export const COVER_BAND_KEYS: CoverBandKey[] = [
  'd0_14',
  'd15_30',
  'd31_90',
  'd90_plus',
  'no_velocity',
];

export function coverBandFromDays(coverDays: number | null | undefined): CoverBandKey {
  if (coverDays == null || !Number.isFinite(coverDays)) return 'no_velocity';
  if (coverDays <= 14) return 'd0_14';
  if (coverDays <= 30) return 'd15_30';
  if (coverDays <= 90) return 'd31_90';
  return 'd90_plus';
}

export function isCoverBandKey(value: string): value is CoverBandKey {
  return (COVER_BAND_KEYS as string[]).includes(value);
}
