import {
  stationSalesRegionMaps,
  warehouseFulfillmentRegionMaps,
} from '@scm/db';
import {
  isMappableRegion,
  parseMappableRegion,
  type MappableRegion,
  type RuntimeRegion,
} from './region-codes.js';
import { normalizeSalesRegionLabel } from './region-label.js';
import { warehouseZoneByCode } from './warehouse-zone.js';

export { isMappableRegion, type MappableRegion, type RuntimeRegion };

export type RegionMappingTables = {
  stations: Map<string, MappableRegion>;
  warehouses: Map<string, MappableRegion>;
  /** 仓库全称 → 仓区码。缺这一层时按未归区处理。 */
  warehouseZones?: Map<string, string>;
};

export function normalizeStationKey(raw: string): string {
  return raw.trim();
}

export function resolveSalesRegion(
  station: string | null | undefined,
  tables: RegionMappingTables,
): RuntimeRegion {
  if (!station?.trim()) return 'UNMAPPED';
  return tables.stations.get(normalizeStationKey(station)) ?? 'UNMAPPED';
}

/**
 * 运行时单行销量销售区域：行上码优先，其次站点映射；未知为 UNMAPPED。
 * 预测生成、护栏、准确率、补货分桶应与该函数一致。
 */
export function resolveSalesRowRegion(
  row: { salesRegion?: string | null; station?: string | null },
  tables: RegionMappingTables,
): RuntimeRegion {
  const coded = row.salesRegion?.trim().toUpperCase();
  if (coded && (isMappableRegion(coded) || coded === 'UNMAPPED')) return coded as RuntimeRegion;
  return resolveSalesRegion(row.station ?? null, tables);
}

export function resolveFulfillmentRegion(
  warehouseCode: string | null | undefined,
  tables: RegionMappingTables,
): RuntimeRegion {
  if (!warehouseCode?.trim()) return 'UNMAPPED';
  return tables.warehouses.get(warehouseCode.trim()) ?? 'UNMAPPED';
}

/** 仓库全称 → 仓区码。映射表没有仓区时返回 null，不从仓名猜。 */
export function resolveWarehouseZone(
  warehouseCode: string | null | undefined,
  tables: RegionMappingTables,
): string | null {
  const code = warehouseCode?.trim();
  if (!code) return null;
  const zone = tables.warehouseZones?.get(code);
  return zone && warehouseZoneByCode(zone) ? zone : null;
}

/**
 * 销量入库用区域：优先行上区域（飞书汉字/码归一），否则站点映射；仍未知则 null（展示为空，不写 UNMAPPED）。
 */
export function resolveInboundSalesRegion(
  regionRaw: string | null | undefined,
  station: string | null | undefined,
  tables: RegionMappingTables,
): string | null {
  const fromRow = normalizeSalesRegionLabel(regionRaw);
  if (fromRow) return fromRow;
  if (!station?.trim()) return null;
  return tables.stations.get(normalizeStationKey(station)) ?? null;
}

type MappingRow = {
  station?: string | null;
  salesRegion?: string | null;
  warehouseCode?: string | null;
  fulfillmentRegion?: string | null;
  zoneCode?: string | null;
};

type MappingDb = {
  select: (shape: Record<string, unknown>) => {
    from: (table: unknown) => Promise<MappingRow[]>;
  };
};

export const REGION_MAPPING_CACHE_TTL_MS = 60_000;

let regionMappingCache: { tables: RegionMappingTables; expiresAt: number } | null = null;
let regionMappingGeneration = 0;

export function invalidateRegionMappingCache(): void {
  regionMappingGeneration += 1;
  regionMappingCache = null;
}

function rememberRegion(
  map: Map<string, MappableRegion>,
  key: string | null | undefined,
  regionRaw: string | null | undefined,
): void {
  const normalized = key?.trim();
  if (!normalized || !regionRaw) return;
  const region = parseMappableRegion(regionRaw);
  if (!region) return;
  map.set(normalized, region);
}

export async function loadRegionMappingTables(
  db: unknown,
  options?: { nowMs?: number },
): Promise<RegionMappingTables> {
  const nowMs = options?.nowMs ?? Date.now();
  if (regionMappingCache && regionMappingCache.expiresAt > nowMs) {
    return regionMappingCache.tables;
  }
  const loadGeneration = regionMappingGeneration;
  const reader = db as MappingDb;
  if (!reader || typeof reader.select !== 'function') {
    throw new Error('loadRegionMappingTables requires a drizzle database');
  }

  const stationRows = await reader
    .select({
      station: stationSalesRegionMaps.station,
      salesRegion: stationSalesRegionMaps.salesRegion,
    })
    .from(stationSalesRegionMaps);
  const warehouseRows = await reader
    .select({
      warehouseCode: warehouseFulfillmentRegionMaps.warehouseCode,
      fulfillmentRegion: warehouseFulfillmentRegionMaps.fulfillmentRegion,
      zoneCode: warehouseFulfillmentRegionMaps.zoneCode,
    })
    .from(warehouseFulfillmentRegionMaps);

  const stations = new Map<string, MappableRegion>();
  for (const row of stationRows) rememberRegion(stations, row.station, row.salesRegion);
  const warehouses = new Map<string, MappableRegion>();
  const warehouseZones = new Map<string, string>();
  for (const row of warehouseRows) {
    rememberRegion(warehouses, row.warehouseCode, row.fulfillmentRegion);
    const warehouseCode = row.warehouseCode?.trim();
    const zone = warehouseZoneByCode(row.zoneCode);
    if (warehouseCode && zone) warehouseZones.set(warehouseCode, zone.code);
  }

  const tables = { stations, warehouses, warehouseZones };
  if (loadGeneration === regionMappingGeneration) {
    regionMappingCache = {
      tables,
      expiresAt: nowMs + REGION_MAPPING_CACHE_TTL_MS,
    };
  }
  return tables;
}

const REGION_FILTER_ORDER = ['US', 'CA', 'EU', 'UK', 'MX', 'BR', 'OTHER', 'UNMAPPED'] as const;

/**
 * 库存概览履约区筛选项：来自仓→履约区映射（当前库存结构），再补 UNMAPPED。
 * 不含仅出现在销量侧、仓映射未覆盖的区域。
 */
export function fulfillmentRegionFilterOptionsFromMaps(
  tables: Pick<RegionMappingTables, 'warehouses'>,
): string[] {
  const present = new Set<string>([...tables.warehouses.values()]);
  present.add('UNMAPPED');
  return REGION_FILTER_ORDER.filter((code) => present.has(code));
}

export async function listInventoryFulfillmentRegionFilters(db: unknown): Promise<string[]> {
  const tables = await loadRegionMappingTables(db);
  return fulfillmentRegionFilterOptionsFromMaps(tables);
}
