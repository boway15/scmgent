/**
 * 库存头寸读取统一入口。
 * 默认读 stock_position_daily；INVENTORY_POSITION_SOURCE=turnover_share|warehouse_facts 可回滚。
 */

import {
  getInventoryPositionSourceMode,
  type InventoryPositionSourceMode,
} from './inventory-position.js';
import {
  emptyInventorySnapshot,
  getLatestInProductionQtyFromRecords,
  getLatestInventorySnapshotFromRecords,
  loadLatestRawSnapshotsFromRecords,
  type InventorySnapshot,
} from './inventory-snapshot.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { loadLatestAuthorityStockPositions } from './stock-position-build.js';
import { stockPositionsToWarehouseBuckets } from './stock-position.js';
import { IN_PRODUCTION_WAREHOUSE, UNALLOCATED_TRANSIT_WAREHOUSE } from './inventory-constants.js';

const LOGIC_WAREHOUSE_CODES = new Set([
  UNALLOCATED_TRANSIT_WAREHOUSE,
  IN_PRODUCTION_WAREHOUSE,
  'ALL',
]);

export type ExtendedInventoryPositionSourceMode =
  | InventoryPositionSourceMode
  | 'stock_position';

/**
 * partial 事实表用旧台账补洞时：若该 SKU 已有事实表物理仓行，
 * 不再补 OVERSEAS / IN-PRODUCTION，避免「已落仓在途」仍显示未分仓残差、国内未发被旧值顶回。
 */
export function shouldMergeLegacyPositionKey(params: {
  key: string;
  stockPositionWarehouseCodes: ReadonlySet<string>;
}): boolean {
  if (params.stockPositionWarehouseCodes.size === 0) return true;
  const sep = params.key.indexOf('::');
  const warehouseCode = sep >= 0 ? params.key.slice(sep + 2) : params.key;
  if (
    warehouseCode === UNALLOCATED_TRANSIT_WAREHOUSE ||
    warehouseCode === IN_PRODUCTION_WAREHOUSE
  ) {
    return false;
  }
  return true;
}

/** 将旧台账快照合并进事实表 map（跳过已有键；逻辑仓按 shouldMergeLegacyPositionKey 过滤）。 */
export function mergeLegacyPositionSnapshots(
  stockPositionMap: Map<string, InventorySnapshot>,
  legacy: Map<string, InventorySnapshot>,
): Map<string, InventorySnapshot> {
  const codesBySku = new Map<string, Set<string>>();
  for (const key of stockPositionMap.keys()) {
    const sep = key.indexOf('::');
    if (sep < 0) continue;
    const skuId = key.slice(0, sep);
    const wh = key.slice(sep + 2);
    const set = codesBySku.get(skuId) ?? new Set<string>();
    set.add(wh);
    codesBySku.set(skuId, set);
  }

  const out = new Map(stockPositionMap);
  for (const [key, snap] of legacy) {
    if (out.has(key)) continue;
    const sep = key.indexOf('::');
    const skuId = sep >= 0 ? key.slice(0, sep) : '';
    const spCodes = codesBySku.get(skuId) ?? new Set<string>();
    if (!shouldMergeLegacyPositionKey({ key, stockPositionWarehouseCodes: spCodes })) {
      continue;
    }
    // 仅补物理仓等非逻辑键（或 SKU 在事实表完全缺失时上面已放行全部）
    if (LOGIC_WAREHOUSE_CODES.has(snap.warehouseCode) && spCodes.size > 0) {
      continue;
    }
    out.set(key, snap);
  }
  return out;
}

export function getExtendedInventoryPositionSourceMode(
  env: NodeJS.ProcessEnv = process.env,
): ExtendedInventoryPositionSourceMode {
  const raw = env.INVENTORY_POSITION_SOURCE?.trim().toLowerCase();
  if (raw === 'stock_position') return 'stock_position';
  return getInventoryPositionSourceMode(env);
}

export function getSupplyLotSourceMode(
  env: NodeJS.ProcessEnv = process.env,
): 'legacy' | 'stock_position' {
  const raw = env.SUPPLY_LOT_SOURCE?.trim().toLowerCase();
  // Phase 3 默认 stock_position；显式 legacy 回滚
  if (raw === 'legacy' || raw === 'turnover' || raw === 'turnover_share') return 'legacy';
  return 'stock_position';
}

async function loadStockPositionSnapshotMap(
  skuIds: string[],
  snapshotDate?: string,
): Promise<{
  map: Map<string, InventorySnapshot>;
  status: string | null;
  staleStages: Set<string>;
}> {
  const authority = await loadLatestAuthorityStockPositions(snapshotDate);
  const map = new Map<string, InventorySnapshot>();
  if (!authority.rows.length) {
    return { map, status: authority.status, staleStages: new Set() };
  }

  const bySku = new Map<string, typeof authority.rows>();
  for (const row of authority.rows) {
    if (!row.skuId || !skuIds.includes(row.skuId)) continue;
    const list = bySku.get(row.skuId) ?? [];
    list.push(row);
    bySku.set(row.skuId, list);
  }

  for (const [skuId, rows] of bySku) {
    const buckets = stockPositionsToWarehouseBuckets(
      rows.map((row) => ({
        stage: row.stage as any,
        locationCode: row.locationCode,
        qty: row.qty,
        role: 'authority' as const,
      })),
    );
    for (const [warehouseCode, snap] of buckets) {
      map.set(`${skuId}::${warehouseCode}`, {
        warehouseCode,
        qtyAvailable: snap.qtyAvailable,
        qtyInTransit: snap.qtyInTransit,
        qtyInProduction: snap.qtyInProduction,
        qtyReserved: 0,
      });
    }
  }

  const staleStages = new Set<string>();
  if (authority.status === 'partial') {
    // 读取端按阶段回退：缺失阶段用旧台账补
    staleStages.add('partial');
  }
  return { map, status: authority.status, staleStages };
}

export async function loadPositionSnapshots(
  skuIds: string[],
): Promise<Map<string, InventorySnapshot>> {
  const mode = getExtendedInventoryPositionSourceMode();
  if (mode !== 'stock_position') {
    return loadLatestRawSnapshotsFromRecords(skuIds);
  }

  const date = getShanghaiBusinessDate();
  const { map, status } = await loadStockPositionSnapshotMap(skuIds, date);
  if (status === 'partial' || map.size === 0) {
    const legacy = await loadLatestRawSnapshotsFromRecords(skuIds);
    if (map.size === 0) return legacy;
    return mergeLegacyPositionSnapshots(map, legacy);
  }
  return map;
}

export async function getLatestInventorySnapshot(
  skuId: string,
  warehouseCode: string,
): Promise<InventorySnapshot> {
  const mode = getExtendedInventoryPositionSourceMode();
  if (mode !== 'stock_position') {
    return getLatestInventorySnapshotFromRecords(skuId, warehouseCode);
  }

  const map = await loadPositionSnapshots([skuId]);
  return map.get(`${skuId}::${warehouseCode}`) ?? emptyInventorySnapshot(warehouseCode);
}

export async function getLatestInProductionQty(skuId: string): Promise<number> {
  const mode = getExtendedInventoryPositionSourceMode();
  if (mode !== 'stock_position') {
    return getLatestInProductionQtyFromRecords(skuId);
  }
  const snap = await getLatestInventorySnapshot(skuId, IN_PRODUCTION_WAREHOUSE);
  return snap.qtyInProduction;
}

export { UNALLOCATED_TRANSIT_WAREHOUSE };
