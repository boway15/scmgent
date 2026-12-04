import { IN_PRODUCTION_WAREHOUSE, UNALLOCATED_TRANSIT_WAREHOUSE } from './inventory-constants.js';
import {
  PLANNING_INVENTORY_DEDUPE_MODE,
  resolveInventoryPositionFromSnapshot,
} from './inventory-position.js';
import { calcCoverDays, calcSellThrough30d } from './inventory-sales-metrics.js';
import { REPLENISHMENT_DEFAULTS } from '../rules/replenishment/params.js';
import {
  CUBE_FULFILLMENT_REGIONS,
  fulfillmentRegionForCubeWarehouse,
} from './warehouse-zone.js';

export const REGION_DISPLAY_ORDER = ['US', 'EU', 'UK', 'CA', 'OTHER', 'UNMAPPED'] as const;

export const REGION_ONHAND_TIGHT_DAYS = 14;

export type RegionStockSource = 'cube_rows' | 'native_supplemented' | 'sales_only';

export type RegionCollabStatus =
  | 'unmapped_sales'
  | 'stockout'
  | 'tight'
  | 'imbalance'
  | 'onhand_tight'
  | 'overstock'
  | 'healthy'
  | 'no_velocity';

export type RegionSummaryFact = {
  skuId: string;
  skuCode: string;
  region: string;
  warehouseCount: number;
  qtyAvailable: number;
  qtyInTransit: number;
  effectiveQty: number;
  sales7d: number;
  sales14d: number;
  sales30d: number;
  avgDaily30d: number | null;
  onHandCoverDays: number | null;
  coverDays: number | null;
  sellThrough30d: number | null;
  minWarehouseCoverDays: number | null;
  maxWarehouseCoverDays: number | null;
  minWarehouseCode: string | null;
  maxWarehouseCode: string | null;
  regionLeadDays: number | null;
  stockSource: RegionStockSource;
};

export type RegionSummaryDto = {
  region: string;
  regionLabel: string;
  warehouseCount: number;
  qtyAvailable: number;
  qtyInTransit: number;
  effectiveQty: number;
  sales7d: number;
  sales14d: number;
  sales30d: number;
  avgDaily30d: number | null;
  onHandCoverDays: number | null;
  coverDays: number | null;
  sellThrough30d: number | null;
  minWarehouseCoverDays: number | null;
  maxWarehouseCoverDays: number | null;
  minWarehouseCode: string | null;
  maxWarehouseCode: string | null;
  regionLeadDays: number | null;
  stockSource: RegionStockSource;
  collabStatus: RegionCollabStatus;
};

const REGION_LABEL_MAP = new Map<string, string>([
  ...CUBE_FULFILLMENT_REGIONS.map((item) => [item.code, item.label] as [string, string]),
  ['UNMAPPED', '未归区'],
]);

const LOGIC_WAREHOUSES = new Set([
  UNALLOCATED_TRANSIT_WAREHOUSE,
  IN_PRODUCTION_WAREHOUSE,
  'ALL',
]);

export function cubeRegionLabel(region: string): string {
  const upper = region.trim().toUpperCase();
  return REGION_LABEL_MAP.get(upper) ?? upper;
}

export function regionSortIndex(region: string): number {
  const idx = (REGION_DISPLAY_ORDER as readonly string[]).indexOf(region.trim().toUpperCase());
  return idx >= 0 ? idx : REGION_DISPLAY_ORDER.length;
}

export function resolveRegionCollabStatus(params: {
  region: string;
  warehouseCount: number;
  effectiveQty: number;
  qtyInTransit: number;
  sales30d: number;
  avgDaily30d: number | null;
  onHandCoverDays: number | null;
  coverDays: number | null;
  minWarehouseCoverDays: number | null;
  regionLeadDays: number | null;
  defaultLeadDays: number;
  overstockThresholdDays?: number;
}): RegionCollabStatus {
  const upper = params.region.trim().toUpperCase();
  if (upper === 'UNMAPPED') return 'unmapped_sales';

  const hasVelocity = params.avgDaily30d != null && params.avgDaily30d > 0;
  if (!hasVelocity) {
    return params.effectiveQty > 0 ? 'no_velocity' : 'no_velocity';
  }
  if (params.effectiveQty <= 0 && params.sales30d > 0) {
    return 'stockout';
  }

  const leadDays = params.regionLeadDays ?? params.defaultLeadDays;
  const overstock =
    params.overstockThresholdDays ?? REPLENISHMENT_DEFAULTS.overstockThresholdDays;

  if (params.coverDays != null && params.coverDays <= leadDays) {
    return 'tight';
  }

  if (
    params.warehouseCount >= 2 &&
    params.minWarehouseCoverDays != null &&
    Number.isFinite(params.minWarehouseCoverDays) &&
    params.minWarehouseCoverDays <= leadDays
  ) {
    return 'imbalance';
  }

  if (
    params.onHandCoverDays != null &&
    Number.isFinite(params.onHandCoverDays) &&
    params.onHandCoverDays <= REGION_ONHAND_TIGHT_DAYS &&
    params.qtyInTransit > 0
  ) {
    return 'onhand_tight';
  }

  if (params.coverDays != null && params.coverDays >= overstock) {
    return 'overstock';
  }

  return 'healthy';
}

type CubeRowLike = {
  warehouseCode: string;
  qtyAvailable: number;
  qtyInTransit: number;
  effectiveQty: number;
  sales7d: number | null;
  sales14d: number | null;
  sales30d: number | null;
  coverDays: number | null;
};

type RegionAccumulator = {
  region: string;
  warehouseCodes: Set<string>;
  qtyAvailable: number;
  qtyInTransit: number;
  effectiveQty: number;
  sales7d: number;
  sales14d: number;
  sales30d: number;
  minWarehouseCoverDays: number | null;
  maxWarehouseCoverDays: number | null;
  minWarehouseCode: string | null;
  maxWarehouseCode: string | null;
  regionLeadDays: number | null;
  hasCubeRows: boolean;
  hasNativeSupplement: boolean;
};

function createAccumulator(region: string): RegionAccumulator {
  return {
    region,
    warehouseCodes: new Set(),
    qtyAvailable: 0,
    qtyInTransit: 0,
    effectiveQty: 0,
    sales7d: 0,
    sales14d: 0,
    sales30d: 0,
    minWarehouseCoverDays: null,
    maxWarehouseCoverDays: null,
    minWarehouseCode: null,
    maxWarehouseCode: null,
    regionLeadDays: null,
    hasCubeRows: false,
    hasNativeSupplement: false,
  };
}

function recordWarehouseLead(
  acc: RegionAccumulator,
  warehouseCode: string,
  totalLeadDaysByWarehouse?: Map<string, number>,
): void {
  const lead = totalLeadDaysByWarehouse?.get(warehouseCode);
  if (lead == null || !Number.isFinite(lead)) return;
  if (acc.regionLeadDays == null || lead > acc.regionLeadDays) {
    acc.regionLeadDays = Math.round(lead);
  }
}

function recordWarehouseCoverRange(
  acc: RegionAccumulator,
  warehouseCode: string,
  coverDays: number | null,
): void {
  if (coverDays == null || !Number.isFinite(coverDays)) return;
  if (acc.minWarehouseCoverDays == null || coverDays < acc.minWarehouseCoverDays) {
    acc.minWarehouseCoverDays = coverDays;
    acc.minWarehouseCode = warehouseCode;
  }
  if (acc.maxWarehouseCoverDays == null || coverDays > acc.maxWarehouseCoverDays) {
    acc.maxWarehouseCoverDays = coverDays;
    acc.maxWarehouseCode = warehouseCode;
  }
}

/**
 * 构建单 SKU 全区域存销汇总事实：
 * - 先聚合 cubeRows 中的物理仓（美/欧等周转仓区与下表严格一致）
 * - 再补扫 nativeByWarehouse 中未进 cubeRows 的物理仓（如英国/加拿大或无占比原生仓），避免漏算且绝不重复计数
 * - 销量优先读原始按区聚合 salesByRegion（含 US/EU/UK/CA/OTHER/UNMAPPED），未传时回退聚合 cubeRows
 */
export function buildRegionSummaryForSku(input: {
  skuId: string;
  skuCode: string;
  cubeRows: CubeRowLike[];
  nativeByWarehouse: Map<
    string,
    { qtyAvailable: number; qtyInTransit: number; qtyInProduction?: number }
  >;
  salesByRegion?: Array<{
    region: string;
    sales7d: number;
    sales14d: number;
    sales30d: number;
  }>;
  totalLeadDaysByWarehouse?: Map<string, number>;
  defaultTotalLeadDays: number;
}): RegionSummaryFact[] {
  const byRegion = new Map<string, RegionAccumulator>();
  const ensure = (region: string) => {
    const key = region.trim().toUpperCase() || 'OTHER';
    let acc = byRegion.get(key);
    if (!acc) {
      acc = createAccumulator(key);
      byRegion.set(key, acc);
    }
    return acc;
  };

  const countedWarehouses = new Set<string>();
  const useRegionalSales = Array.isArray(input.salesByRegion);

  for (const row of input.cubeRows) {
    const region = fulfillmentRegionForCubeWarehouse(row.warehouseCode);
    const acc = ensure(region);
    acc.hasCubeRows = true;
    acc.warehouseCodes.add(row.warehouseCode);
    countedWarehouses.add(row.warehouseCode);
    acc.qtyAvailable += row.qtyAvailable;
    acc.qtyInTransit += row.qtyInTransit;
    acc.effectiveQty += row.effectiveQty;
    if (!useRegionalSales) {
      acc.sales7d += row.sales7d ?? 0;
      acc.sales14d += row.sales14d ?? 0;
      acc.sales30d += row.sales30d ?? 0;
    }
    recordWarehouseCoverRange(acc, row.warehouseCode, row.coverDays);
    recordWarehouseLead(acc, row.warehouseCode, input.totalLeadDaysByWarehouse);
  }

  for (const [warehouseCode, native] of input.nativeByWarehouse) {
    if (LOGIC_WAREHOUSES.has(warehouseCode)) continue;
    if (countedWarehouses.has(warehouseCode)) continue;
    const position = resolveInventoryPositionFromSnapshot({
      warehouseCode,
      qtyAvailable: native.qtyAvailable,
      qtyInTransit: native.qtyInTransit,
      qtyInProduction: native.qtyInProduction,
      dedupeMode: PLANNING_INVENTORY_DEDUPE_MODE,
    });
    if (position.qtyAvailable <= 0 && position.qtyInTransit <= 0 && position.effectiveQty <= 0) {
      continue;
    }
    const region = fulfillmentRegionForCubeWarehouse(warehouseCode);
    const acc = ensure(region);
    acc.hasNativeSupplement = true;
    acc.warehouseCodes.add(warehouseCode);
    countedWarehouses.add(warehouseCode);
    acc.qtyAvailable += position.qtyAvailable;
    acc.qtyInTransit += position.qtyInTransit;
    acc.effectiveQty += position.effectiveQty;
    recordWarehouseLead(acc, warehouseCode, input.totalLeadDaysByWarehouse);
  }

  if (useRegionalSales && input.salesByRegion) {
    for (const bucket of input.salesByRegion) {
      if (!(bucket.sales7d || bucket.sales14d || bucket.sales30d)) continue;
      const acc = ensure(bucket.region);
      acc.sales7d += Math.max(0, Math.trunc(bucket.sales7d));
      acc.sales14d += Math.max(0, Math.trunc(bucket.sales14d));
      acc.sales30d += Math.max(0, Math.trunc(bucket.sales30d));
    }
  }

  const out: RegionSummaryFact[] = [];
  for (const acc of byRegion.values()) {
    const hasStock = acc.qtyAvailable > 0 || acc.qtyInTransit > 0 || acc.effectiveQty > 0;
    const hasSales = acc.sales7d > 0 || acc.sales14d > 0 || acc.sales30d > 0;
    if (!hasStock && !hasSales) continue;

    const avgDaily30d = acc.sales30d > 0 ? acc.sales30d / 30 : null;
    const onHandCoverDays =
      avgDaily30d != null ? calcCoverDays(acc.qtyAvailable, avgDaily30d) : null;
    const coverDays = avgDaily30d != null ? calcCoverDays(acc.effectiveQty, avgDaily30d) : null;
    const sellThrough30d =
      acc.sales30d > 0 ? calcSellThrough30d(acc.sales30d, acc.effectiveQty) : null;

    const stockSource: RegionStockSource = acc.hasNativeSupplement
      ? 'native_supplemented'
      : acc.hasCubeRows
        ? 'cube_rows'
        : 'sales_only';

    out.push({
      skuId: input.skuId,
      skuCode: input.skuCode,
      region: acc.region,
      warehouseCount: acc.warehouseCodes.size,
      qtyAvailable: acc.qtyAvailable,
      qtyInTransit: acc.qtyInTransit,
      effectiveQty: acc.effectiveQty,
      sales7d: acc.sales7d,
      sales14d: acc.sales14d,
      sales30d: acc.sales30d,
      avgDaily30d,
      onHandCoverDays,
      coverDays,
      sellThrough30d,
      minWarehouseCoverDays: acc.minWarehouseCoverDays,
      maxWarehouseCoverDays: acc.maxWarehouseCoverDays,
      minWarehouseCode: acc.minWarehouseCode,
      maxWarehouseCode: acc.maxWarehouseCode,
      regionLeadDays:
        acc.region === 'UNMAPPED'
          ? null
          : (acc.regionLeadDays ?? Math.round(input.defaultTotalLeadDays)),
      stockSource,
    });
  }

  return out.sort(
    (a, b) => regionSortIndex(a.region) - regionSortIndex(b.region) || a.region.localeCompare(b.region),
  );
}

export function toRegionSummaryDto(
  fact: Omit<RegionSummaryFact, 'skuId' | 'skuCode'>,
  opts: { defaultLeadDays: number; overstockThresholdDays?: number },
): RegionSummaryDto {
  return {
    region: fact.region,
    regionLabel: cubeRegionLabel(fact.region),
    warehouseCount: fact.warehouseCount,
    qtyAvailable: fact.qtyAvailable,
    qtyInTransit: fact.qtyInTransit,
    effectiveQty: fact.effectiveQty,
    sales7d: fact.sales7d,
    sales14d: fact.sales14d,
    sales30d: fact.sales30d,
    avgDaily30d: fact.avgDaily30d,
    onHandCoverDays: fact.onHandCoverDays,
    coverDays: fact.coverDays,
    sellThrough30d: fact.sellThrough30d,
    minWarehouseCoverDays: fact.minWarehouseCoverDays,
    maxWarehouseCoverDays: fact.maxWarehouseCoverDays,
    minWarehouseCode: fact.minWarehouseCode,
    maxWarehouseCode: fact.maxWarehouseCode,
    regionLeadDays: fact.regionLeadDays,
    stockSource: fact.stockSource,
    collabStatus: resolveRegionCollabStatus({
      region: fact.region,
      warehouseCount: fact.warehouseCount,
      effectiveQty: fact.effectiveQty,
      qtyInTransit: fact.qtyInTransit,
      sales30d: fact.sales30d,
      avgDaily30d: fact.avgDaily30d,
      onHandCoverDays: fact.onHandCoverDays,
      coverDays: fact.coverDays,
      minWarehouseCoverDays: fact.minWarehouseCoverDays,
      regionLeadDays: fact.regionLeadDays,
      defaultLeadDays: opts.defaultLeadDays,
      overstockThresholdDays: opts.overstockThresholdDays,
    }),
  };
}

/** 存量旧 Cube 尚未写入区域汇总表时的兜底：按分仓 rows 实时聚合。 */
export function fallbackRegionSummaryFromCubeRows(params: {
  skuId: string;
  skuCode: string;
  rows: CubeRowLike[];
  defaultLeadDays: number;
  overstockThresholdDays?: number;
}): RegionSummaryDto[] {
  const facts = buildRegionSummaryForSku({
    skuId: params.skuId,
    skuCode: params.skuCode,
    cubeRows: params.rows,
    nativeByWarehouse: new Map(),
    defaultTotalLeadDays: params.defaultLeadDays,
  });
  return facts.map((fact) =>
    toRegionSummaryDto(fact, {
      defaultLeadDays: params.defaultLeadDays,
      overstockThresholdDays: params.overstockThresholdDays,
    }),
  );
}
