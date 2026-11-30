/**
 * 库存概览区域×渠道「本单元」件数：区域三池 + 共享池摊区 + 渠道占比分摊（计划分摊，不落台账）。
 */
import {
  allocateRegionInventoryByChannel,
  resolveChannelWeights,
} from './region-channel-inventory.js';
import {
  IN_PRODUCTION_WAREHOUSE,
  UNALLOCATED_TRANSIT_WAREHOUSE,
} from './inventory-constants.js';
import { resolveFulfillmentRegion, type RegionMappingTables } from './region-mapping.js';
import {
  buildRegionChannelPlan,
  regionDemandWeights,
  type RegionChannelPlan,
  type RegionPlatformLeaf,
} from './region-channel-planning.js';

export type AlertPoolQtys = {
  local: number;
  overseas: number;
  inTransit: number;
};

export type AlertTransitWindowQtys = {
  within45: number;
  within60: number;
  undated: number;
};

const EMPTY_POOLS: AlertPoolQtys = { local: 0, overseas: 0, inTransit: 0 };
const EMPTY_TRANSIT: AlertTransitWindowQtys = { within45: 0, within60: 0, undated: 0 };

export function isSharedSupplyWarehouse(code: string): boolean {
  return code === IN_PRODUCTION_WAREHOUSE || code === UNALLOCATED_TRANSIT_WAREHOUSE;
}

function addPools(a: AlertPoolQtys, b: AlertPoolQtys): AlertPoolQtys {
  return {
    local: a.local + b.local,
    overseas: a.overseas + b.overseas,
    inTransit: a.inTransit + b.inTransit,
  };
}

function addTransit(a: AlertTransitWindowQtys, b: AlertTransitWindowQtys): AlertTransitWindowQtys {
  return {
    within45: a.within45 + b.within45,
    within60: a.within60 + b.within60,
    undated: a.undated + b.undated,
  };
}

/** 按权重把整数总量摊到各 key（最大余数，件数守恒）。 */
export function allocateQtyByWeights(
  qty: number,
  weights: Record<string, number>,
): Record<string, number> {
  return allocateRegionInventoryByChannel({ regionQty: qty, channelWeights: weights });
}

export function allocatePoolsByWeights(
  pools: AlertPoolQtys,
  weights: Record<string, number>,
  key: string,
): AlertPoolQtys {
  if (!Object.values(weights).some((w) => w > 0)) return { ...EMPTY_POOLS };
  return {
    local: allocateQtyByWeights(pools.local, weights)[key] ?? 0,
    overseas: allocateQtyByWeights(pools.overseas, weights)[key] ?? 0,
    inTransit: allocateQtyByWeights(pools.inTransit, weights)[key] ?? 0,
  };
}

export function allocateTransitByWeights(
  transit: AlertTransitWindowQtys,
  weights: Record<string, number>,
  key: string,
): AlertTransitWindowQtys {
  if (!Object.values(weights).some((w) => w > 0)) return { ...EMPTY_TRANSIT };
  return {
    within45: allocateQtyByWeights(transit.within45, weights)[key] ?? 0,
    within60: allocateQtyByWeights(transit.within60, weights)[key] ?? 0,
    undated: allocateQtyByWeights(transit.undated, weights)[key] ?? 0,
  };
}

export type WarehouseLotSlice = {
  warehouseCode: string;
  pools: AlertPoolQtys;
  transit?: AlertTransitWindowQtys;
};

/**
 * 仓 lots → 履约区池；共享仓（在产/未定仓）先按区域需求权重摊入各区。
 */
export function buildRegionSupplyPools(input: {
  warehouseSlices: readonly WarehouseLotSlice[];
  tables: Pick<RegionMappingTables, 'warehouses'>;
  regionDemandWeights: Record<string, number>;
}): {
  byRegion: Map<string, { pools: AlertPoolQtys; transit: AlertTransitWindowQtys }>;
  sharedPools: AlertPoolQtys;
  sharedTransit: AlertTransitWindowQtys;
} {
  const byRegion = new Map<string, { pools: AlertPoolQtys; transit: AlertTransitWindowQtys }>();
  let sharedPools = { ...EMPTY_POOLS };
  let sharedTransit = { ...EMPTY_TRANSIT };

  for (const slice of input.warehouseSlices) {
    const transit = slice.transit ?? EMPTY_TRANSIT;
    if (isSharedSupplyWarehouse(slice.warehouseCode)) {
      sharedPools = addPools(sharedPools, slice.pools);
      sharedTransit = addTransit(sharedTransit, transit);
      continue;
    }
    const region = resolveFulfillmentRegion(slice.warehouseCode, input.tables);
    const cur = byRegion.get(region) ?? { pools: { ...EMPTY_POOLS }, transit: { ...EMPTY_TRANSIT } };
    byRegion.set(region, {
      pools: addPools(cur.pools, slice.pools),
      transit: addTransit(cur.transit, transit),
    });
  }

  const regionKeys = new Set([
    ...byRegion.keys(),
    ...Object.keys(input.regionDemandWeights).filter((r) => input.regionDemandWeights[r]! > 0),
  ]);
  for (const region of regionKeys) {
    const apportionedPools = allocatePoolsByWeights(
      sharedPools,
      input.regionDemandWeights,
      region,
    );
    const apportionedTransit = allocateTransitByWeights(
      sharedTransit,
      input.regionDemandWeights,
      region,
    );
    const cur = byRegion.get(region) ?? { pools: { ...EMPTY_POOLS }, transit: { ...EMPTY_TRANSIT } };
    byRegion.set(region, {
      pools: addPools(cur.pools, apportionedPools),
      transit: addTransit(cur.transit, apportionedTransit),
    });
  }

  return { byRegion, sharedPools, sharedTransit };
}

/**
 * 本单元件数：有渠道占比则返回分摊结果；占比 empty 返回 null（不回退全网）。
 */
export function resolveUnitAllocatedSupply(input: {
  regionPools: AlertPoolQtys;
  regionTransit: AlertTransitWindowQtys;
  channelWeights: Record<string, number>;
  channelShareSource: 'forecast' | 'history' | 'empty';
  platform: string;
}): { pools: AlertPoolQtys; transit: AlertTransitWindowQtys } | null {
  if (input.channelShareSource === 'empty') return null;
  const platform = input.platform.trim().toUpperCase();
  if (!platform) return null;
  if (!(platform in input.channelWeights) || !(input.channelWeights[platform]! > 0)) {
    // 占比里没有该渠道：分摊为 0（仍有计划口径），不视为 empty
    return {
      pools: allocatePoolsByWeights(input.regionPools, input.channelWeights, platform),
      transit: allocateTransitByWeights(input.regionTransit, input.channelWeights, platform),
    };
  }
  return {
    pools: allocatePoolsByWeights(input.regionPools, input.channelWeights, platform),
    transit: allocateTransitByWeights(input.regionTransit, input.channelWeights, platform),
  };
}

export type SkuRegionChannelWeightPlan = {
  plans: RegionChannelPlan[];
  regionWeights: Record<string, number>;
  planByRegion: Map<string, RegionChannelPlan>;
};

/** 轻量构建各履约区渠道占比（regionQty 仅用于分摊守恒，用区域池合计即可）。 */
export function buildSkuChannelWeightPlans(input: {
  regionQtyByRegion: Record<string, number>;
  leavesByRegion: ReadonlyMap<string, ReadonlyMap<string, RegionPlatformLeaf>>;
  historyQtyByRegionPlatform: ReadonlyMap<string, Record<string, number>>;
  historyDailyByRegionPlatform: ReadonlyMap<string, Record<string, number>>;
  asOf?: Date;
}): SkuRegionChannelWeightPlan {
  const plans: RegionChannelPlan[] = [];
  const planByRegion = new Map<string, RegionChannelPlan>();
  const regions = new Set([
    ...Object.keys(input.regionQtyByRegion),
    ...input.leavesByRegion.keys(),
    ...input.historyQtyByRegionPlatform.keys(),
  ]);
  for (const region of [...regions].sort()) {
    const plan = buildRegionChannelPlan({
      fulfillmentRegion: region,
      regionQty: input.regionQtyByRegion[region] ?? 0,
      leaves: input.leavesByRegion.get(region) ?? new Map(),
      historyQtyByPlatform: input.historyQtyByRegionPlatform.get(region) ?? {},
      historyDailyByPlatform: input.historyDailyByRegionPlatform.get(region) ?? {},
      asOf: input.asOf,
    });
    plans.push(plan);
    planByRegion.set(region, plan);
  }
  return {
    plans,
    regionWeights: regionDemandWeights(plans),
    planByRegion,
  };
}

/** 仅解析占比（不依赖 regionQty），便于测试 empty / forecast / history。 */
export function resolveRegionChannelShare(input: {
  forecastQtyByPlatform: Record<string, number>;
  historyQtyByPlatform: Record<string, number>;
}) {
  return resolveChannelWeights(input);
}
