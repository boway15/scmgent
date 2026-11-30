/**
 * 仓库全称 → 仓区。运行时只读映射表，不从仓名推断。
 * classifyWarehouseZone 只用于生成种子，把已确认的 195 条关系写进表。
 */

export const WAREHOUSE_STOCK_ROLES = [
  'overseas_on_hand',
  'platform_on_hand',
  'return_sample',
  'domestic_unshipped',
  'ocean_transit',
  'unknown',
] as const;

export type WarehouseStockRole = (typeof WAREHOUSE_STOCK_ROLES)[number];

export type WarehouseZoneDefinition = {
  code: string;
  label: string;
  stockRole: WarehouseStockRole;
  /** 周转宽表列；没有对应列时为空。 */
  turnoverColumn: string | null;
};

export const WAREHOUSE_ZONES: readonly WarehouseZoneDefinition[] = [
  { code: 'US-EAST', label: '美东', stockRole: 'overseas_on_hand', turnoverColumn: '海外仓库存_美东' },
  { code: 'US-WEST', label: '美西', stockRole: 'overseas_on_hand', turnoverColumn: '海外仓库存_美西' },
  { code: 'US-SOUTH', label: '美南', stockRole: 'overseas_on_hand', turnoverColumn: '海外仓库存_美南' },
  { code: 'US-SOUTHEAST', label: '美东南', stockRole: 'overseas_on_hand', turnoverColumn: '海外仓库存_美东南' },
  { code: 'US-CENTRAL', label: '美中', stockRole: 'overseas_on_hand', turnoverColumn: '海外仓库存_美中' },
  { code: 'DE', label: '德国', stockRole: 'overseas_on_hand', turnoverColumn: '海外仓库存_德国' },
  { code: 'CA-OVERSEAS', label: '加拿大海外仓', stockRole: 'overseas_on_hand', turnoverColumn: null },
  { code: 'UK-OVERSEAS', label: '英国海外仓', stockRole: 'overseas_on_hand', turnoverColumn: null },
  { code: 'PLATFORM-US', label: '平台仓_美', stockRole: 'platform_on_hand', turnoverColumn: '海外仓库存_平台仓_美' },
  { code: 'PLATFORM-EU', label: '平台仓_欧', stockRole: 'platform_on_hand', turnoverColumn: '海外仓库存_平台仓_欧' },
  { code: 'PLATFORM-UK', label: '平台仓_英', stockRole: 'platform_on_hand', turnoverColumn: null },
  { code: 'PLATFORM-CA', label: '平台仓_加', stockRole: 'platform_on_hand', turnoverColumn: null },
  { code: 'RETURN-SAMPLE', label: '退件/样品', stockRole: 'return_sample', turnoverColumn: null },
  { code: 'DOMESTIC-UNSHIPPED', label: '国内未发', stockRole: 'domestic_unshipped', turnoverColumn: null },
  { code: 'OCEAN-TRANSIT', label: '海运在途', stockRole: 'ocean_transit', turnoverColumn: null },
  { code: 'UNKNOWN', label: '仓区未知', stockRole: 'unknown', turnoverColumn: null },
];

const ZONE_BY_CODE = new Map(WAREHOUSE_ZONES.map((zone) => [zone.code, zone]));

export function warehouseZoneByCode(code: string | null | undefined): WarehouseZoneDefinition | null {
  const normalized = code?.trim().toUpperCase();
  if (!normalized) return null;
  return ZONE_BY_CODE.get(normalized) ?? null;
}

export type ClassifiedWarehouseZone = {
  zoneCode: string;
  stockRole: WarehouseStockRole;
  /** 非空时覆盖原履约区域。法国/西班牙/捷克/澳洲/日本海外仓，以及墨西哥、巴西、日本平台仓，记为 EU。 */
  fulfillmentRegion: 'EU' | null;
};

function zone(code: string, fulfillmentRegion: 'EU' | null = null): ClassifiedWarehouseZone {
  const defined = ZONE_BY_CODE.get(code);
  if (!defined) throw new Error(`unknown zone ${code}`);
  return { zoneCode: defined.code, stockRole: defined.stockRole, fulfillmentRegion };
}

/** 已确认的仓库全称归区。未覆盖的名字返回 null，调用方保持未映射。 */
export function classifyWarehouseZone(name: string): ClassifiedWarehouseZone | null {
  const warehouse = name.trim();
  if (!warehouse) return null;
  if (warehouse === 'HK-SLM美东芝加哥仓-转运仓') return zone('US-EAST');
  if (warehouse === 'HK-环世美国退件TL02仓-001-自发货' || warehouse === 'HK-海外部样品仓') {
    return zone('RETURN-SAMPLE');
  }
  if (warehouse === 'HK-FBA低价商城仓') return zone('UNKNOWN');
  if (/^SZ-在途|^在途/.test(warehouse)) return zone('OCEAN-TRANSIT');
  if (
    /东莞|宁波中转|厦门中转|国内样品|退税仓|小包中转/.test(warehouse) ||
    warehouse === 'HK-供应链样品仓' ||
    warehouse === 'HK-SAL样品仓'
  ) {
    return zone('DOMESTIC-UNSHIPPED');
  }
  if (warehouse.includes('平台仓_美')) return zone('PLATFORM-US');
  if (warehouse.includes('平台仓_欧')) return zone('PLATFORM-EU');
  if (warehouse.includes('平台仓_英')) return zone('PLATFORM-UK');
  if (warehouse.includes('平台仓_加')) return zone('PLATFORM-CA');
  if (/FBA|亚马逊|Tiktok|Walmart|Wayfair/.test(warehouse)) {
    if (/英国/.test(warehouse)) return zone('PLATFORM-UK');
    if (/加拿大/.test(warehouse)) return zone('PLATFORM-CA');
    if (/墨西哥|日本|巴西/.test(warehouse)) return zone('PLATFORM-EU', 'EU');
    if (/欧洲|德国|西班牙|意大利/.test(warehouse)) return zone('PLATFORM-EU');
    if (/美国/.test(warehouse)) return zone('PLATFORM-US');
    return zone('UNKNOWN');
  }
  if (/美东南/.test(warehouse)) return zone('US-SOUTHEAST');
  if (/美东|美国东|新泽西|PA2|USKYN/.test(warehouse)) return zone('US-EAST');
  if (/美西|美国西|洛杉矶|USWC/.test(warehouse)) return zone('US-WEST');
  if (/美南|休斯顿/.test(warehouse)) return zone('US-SOUTH');
  if (/美中/.test(warehouse)) return zone('US-CENTRAL');
  if (/加拿大/.test(warehouse)) return zone('CA-OVERSEAS');
  if (/英国/.test(warehouse)) return zone('UK-OVERSEAS');
  if (/法国|西班牙|捷克|意大利|澳洲|日本|德国|杜塞尔|杜塞/.test(warehouse)) {
    const foldIntoEurope = /法国|西班牙|捷克|意大利|澳洲|日本/.test(warehouse);
    return zone('DE', foldIntoEurope ? 'EU' : null);
  }
  return null;
}

/** 周转仓区编码 → 履约区域。没有周转列的仓区不在此表，筛选时归入其他。 */
const CUBE_REGION_BY_WAREHOUSE: Record<string, 'US' | 'EU' | 'UK' | 'CA'> = {
  'US-EAST': 'US',
  'US-WEST': 'US',
  'US-SOUTH': 'US',
  'US-SOUTHEAST': 'US',
  'US-CENTRAL': 'US',
  'PLATFORM-US': 'US',
  DE: 'EU',
  'PLATFORM-EU': 'EU',
  UK: 'UK',
  'UK-OVERSEAS': 'UK',
  'PLATFORM-UK': 'UK',
  'CA-OVERSEAS': 'CA',
  'PLATFORM-CA': 'CA',
};

const CUBE_WAREHOUSE_EXTRA_LABELS: Record<string, string> = {
  OVERSEAS: '未分仓',
  UK: '英国',
  'IN-PRODUCTION': '国内未发',
};

export const CUBE_FULFILLMENT_REGIONS = [
  { code: 'US', label: '美国' },
  { code: 'EU', label: '欧洲' },
  { code: 'UK', label: '英国' },
  { code: 'CA', label: '加拿大' },
  { code: 'OTHER', label: '其他' },
] as const;

export function fulfillmentRegionForCubeWarehouse(code: string): string {
  const upper = code.trim().toUpperCase();
  return CUBE_REGION_BY_WAREHOUSE[upper] ?? 'OTHER';
}

export function cubeWarehouseCodesForRegion(region: string): string[] {
  const target = region.trim().toUpperCase();
  return Object.entries(CUBE_REGION_BY_WAREHOUSE)
    .filter(([, mapped]) => mapped === target)
    .map(([code]) => code);
}

export function cubeWarehouseLabel(code: string): string {
  const upper = code.trim().toUpperCase();
  return warehouseZoneByCode(upper)?.label ?? CUBE_WAREHOUSE_EXTRA_LABELS[upper] ?? code;
}

/**
 * 存销分摊用的销售区域。墨西哥、巴西以及站点名含这两国的销量记为欧洲。
 * 无法识别的历史行返回 UNMAPPED，仍按整段占比分摊。
 */
export function resolveCubeSalesRegion(
  salesRegion: string | null | undefined,
  station: string | null | undefined,
): string {
  const stationText = station?.trim() ?? '';
  const stationUpper = stationText.toUpperCase();
  if (
    stationText.includes('墨西哥') ||
    stationText.includes('巴西') ||
    stationUpper.includes('MEXICO') ||
    stationUpper.includes('BRAZIL')
  ) {
    return 'EU';
  }
  const coded = salesRegion?.trim().toUpperCase() ?? '';
  if (coded === 'MX' || coded === 'BR') return 'EU';
  if (coded === 'US' || coded === 'CA' || coded === 'EU' || coded === 'UK' || coded === 'OTHER') {
    return coded;
  }
  return 'UNMAPPED';
}
