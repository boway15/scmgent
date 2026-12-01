/**
 * 库存统一事实表纯函数：阶段 × 位置。
 * 权威源：库存查询（海外/平台）、调拨明细（在途）、采购跟单（工厂）。
 */

import {
  classifyWarehouseZone,
  warehouseZoneByCode,
  type WarehouseStockRole,
} from './warehouse-zone.js';
import {
  isDomesticUnshippedDocStatus,
  mapFeishuFollowUpStatus,
  resolveDomesticUnshippedQty,
  resolveFeishuFollowUpStatus,
  resolveFollowUpDocStatusRaw,
  extractSkuCodeFromMirrorRow,
  parseProcurementMirrorDate,
} from './procurement-feishu-supply.js';

export const STOCK_STAGES = [
  'factory_pending',
  'factory_wip',
  'factory_ready',
  'transit',
  'overseas',
  'platform',
  'excluded',
] as const;

export type StockStage = (typeof STOCK_STAGES)[number];
export type LocationBasis = 'actual' | 'share_estimated' | 'unassigned';
export type DateBasis = 'actual' | 'confirmed' | 'estimated' | 'unknown';
export type StockRole = 'authority' | 'reference';

export type StockPositionRow = {
  skuCode: string;
  stage: StockStage;
  locationCode: string;
  locationBasis: LocationBasis;
  qty: number;
  availableAt: string | null;
  dateBasis: DateBasis;
  role: StockRole;
  source: string;
  sourceRef: string;
  isResidual: boolean;
};

export type StockPositionIssue = {
  issueType:
    | 'unknown_warehouse_zone'
    | 'unassigned_transit'
    | 'unknown_follow_up_status'
    | 'stale_source'
    | 'stage_source_mismatch';
  skuCode: string;
  locationCode: string;
  qty: number;
  example: string;
};

const SKU_ALIASES = ['SKU', 'sku', 'SKU编码', 'WSKU'];
const QTY_ALIASES = ['调拨数量', '在途数量', '数量', '发货数量'];
const DEST_ALIASES = ['目的仓', '调入仓', '收货仓'];
const ETA_ALIASES = ['预计上架日期', '预计到仓日', 'ETA', '预计上架时间', '预计可售日'];

export function parseStockQty(raw: string | undefined | null): number {
  const n = Math.floor(Number(String(raw ?? '').replace(/,/g, '')));
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

const TRANSPORT_STATUS_ALIASES = ['运输状态', '调拨状态'];
const DOC_NO_ALIASES = ['调拨明细单号', '单据编号', '调拨单号', '明细单号'];

export function resolveTransferDetailColumns(fieldNames: readonly string[]): {
  sku: string;
  qty: string;
  destWarehouse: string | null;
  eta: string | null;
  transportStatus: string | null;
  docNo: string | null;
} {
  const names = fieldNames.map((n) => n.trim()).filter(Boolean);
  // 按别名优先级挑选（例如 ETA 优先「预计上架日期」）
  const pick = (aliases: string[]) => aliases.find((a) => names.includes(a)) ?? null;
  const sku = pick(SKU_ALIASES);
  const qty = pick(QTY_ALIASES);
  if (!sku) {
    throw new Error(`缺少SKU列（实际字段：${names.join('、') || '无'}）`);
  }
  if (!qty) {
    throw new Error(`缺少数量列（实际字段：${names.join('、') || '无'}）`);
  }
  return {
    sku,
    qty,
    destWarehouse: pick(DEST_ALIASES),
    eta: pick(ETA_ALIASES),
    transportStatus: pick(TRANSPORT_STATUS_ALIASES) ?? (names.includes('状态') ? '状态' : null),
    docNo: pick(DOC_NO_ALIASES),
  };
}

/** 运输状态=已上架：快照保留，不计入权威在途。 */
export function isTransferShelved(transportStatus: string | undefined | null): boolean {
  const s = (transportStatus ?? '').trim();
  if (!s) return false;
  return /已上架/.test(s);
}

function stageFromStockRole(role: WarehouseStockRole): StockStage | null {
  switch (role) {
    case 'overseas_on_hand':
      return 'overseas';
    case 'platform_on_hand':
      return 'platform';
    case 'ocean_transit':
    case 'domestic_unshipped':
    case 'return_sample':
    case 'unknown':
      return 'excluded';
    default:
      return null;
  }
}

export type QueryOverseasSlice = {
  skuCode: string;
  stage: StockStage;
  locationCode: string;
  qty: number;
  column: string;
  unknown: boolean;
  locationBasis: LocationBasis;
};

function absorbQueryOverseasSlice(
  maxByKey: Map<string, QueryOverseasSlice>,
  slice: QueryOverseasSlice,
): void {
  const key = `${slice.skuCode}\0${slice.stage}\0${slice.locationCode}\0${slice.column}`;
  const prev = maxByKey.get(key);
  if (!prev || slice.qty > prev.qty) {
    maxByKey.set(key, slice);
  }
}

function sliceFromWarehouseLabel(input: {
  skuCode: string;
  warehouseName: string;
  qty: number;
  column: string;
}): QueryOverseasSlice | null {
  const warehouseName = input.warehouseName.trim();
  if (input.qty <= 0 || !warehouseName) return null;
  const classified = classifyWarehouseZone(warehouseName);
  const stage = classified ? stageFromStockRole(classified.stockRole) : 'excluded';
  if (!stage) return null;
  return {
    skuCode: input.skuCode,
    stage,
    locationCode: warehouseName,
    qty: input.qty,
    column: input.column,
    unknown: !classified,
    locationBasis:
      classified && classified.zoneCode !== 'UNKNOWN' ? 'actual' : 'unassigned',
  };
}

/** 库存查询：宽表海外仓库存_* 或长表仓库+可用库存 → overseas / platform / excluded */
export function authorityRowsFromQueryPayloads(
  rows: Array<{ skuCode: string; payload: Record<string, string> }>,
): { rows: StockPositionRow[]; issues: StockPositionIssue[] } {
  const maxByKey = new Map<string, QueryOverseasSlice>();

  for (const row of rows) {
    const skuCode = row.skuCode.trim();
    if (!skuCode) continue;
    let sawWide = false;
    for (const [column, raw] of Object.entries(row.payload)) {
      if (!column.startsWith('海外仓库存_') || column.endsWith('合计')) continue;
      sawWide = true;
      const warehouseName = column.slice('海外仓库存_'.length).trim();
      const qty = parseStockQty(raw);
      const slice = sliceFromWarehouseLabel({
        skuCode,
        warehouseName,
        qty,
        column,
      });
      if (slice) absorbQueryOverseasSlice(maxByKey, slice);
    }
    if (sawWide) continue;

    const warehouseName = (row.payload['仓库'] ?? row.payload['仓库名称'] ?? '').trim();
    const qty = parseStockQty(row.payload['可用库存'] ?? row.payload['实际库存']);
    const slice = sliceFromWarehouseLabel({
      skuCode,
      warehouseName,
      qty,
      column: warehouseName ? `仓库:${warehouseName}` : '仓库',
    });
    if (slice) absorbQueryOverseasSlice(maxByKey, slice);
  }

  const out: StockPositionRow[] = [];
  const issues: StockPositionIssue[] = [];
  const aggregated = new Map<string, StockPositionRow>();

  for (const slice of maxByKey.values()) {
    if (slice.unknown) {
      issues.push({
        issueType: 'unknown_warehouse_zone',
        skuCode: slice.skuCode,
        locationCode: slice.locationCode,
        qty: slice.qty,
        example: `库存查询列「${slice.column}」无法归区，计入 excluded`,
      });
    }
    const aggKey = `${slice.skuCode}\0${slice.stage}\0${slice.locationCode}`;
    const existing = aggregated.get(aggKey);
    if (existing) {
      existing.qty += slice.qty;
    } else {
      aggregated.set(aggKey, {
        skuCode: slice.skuCode,
        stage: slice.stage,
        locationCode: slice.locationCode,
        locationBasis: slice.locationBasis,
        qty: slice.qty,
        availableAt: null,
        dateBasis: 'actual',
        role: 'authority',
        source: 'inventory_query',
        sourceRef: slice.column,
        isResidual: false,
      });
    }
  }

  out.push(...aggregated.values());
  return { rows: out, issues };
}

export type TransferTransitInput = {
  skuCode: string;
  qty: number;
  destWarehouseCode: string | null;
  availableAt: string | null;
  sourceRef: string;
  /** 运输状态；已上架不计入权威在途 */
  transportStatus?: string | null;
};

/**
 * 调拨目的仓落点：短别名/仓区码 → 仓区码；物理仓全称保留全称（zoneCode 由批次构建归区）。
 * resolved 与 classify 都失败时视为未定仓。
 */
export function resolveTransferDestLocation(
  destRaw: string | undefined | null,
  resolved: string | null,
): string | null {
  const raw = (destRaw ?? '').trim();
  if (!raw) return null;
  const zoneFromName = classifyWarehouseZone(raw)?.zoneCode ?? null;
  const zone = resolved ?? zoneFromName;
  if (!zone) return null;
  if (warehouseZoneByCode(raw)) return warehouseZoneByCode(raw)!.code;
  if (/^(美东南|美东|美西|美南|美中|德国)仓?$/i.test(raw) || raw === zone) return zone;
  return raw;
}

/** 规划头寸桶：物理仓全称归到仓区码，便于分仓 US-EAST 等聚合。 */
export function planningBucketCodeForLocation(locationCode: string): string {
  if (locationCode === 'UNASSIGNED') return 'OVERSEAS';
  if (warehouseZoneByCode(locationCode)) return locationCode;
  const zone = classifyWarehouseZone(locationCode)?.zoneCode;
  if (
    zone &&
    zone !== 'UNKNOWN' &&
    zone !== 'OCEAN-TRANSIT' &&
    zone !== 'DOMESTIC-UNSHIPPED' &&
    zone !== 'RETURN-SAMPLE'
  ) {
    return zone;
  }
  return locationCode;
}

export function authorityRowsFromTransferInputs(
  inputs: TransferTransitInput[],
): { rows: StockPositionRow[]; issues: StockPositionIssue[] } {
  const rows: StockPositionRow[] = [];
  const issues: StockPositionIssue[] = [];

  for (const input of inputs) {
    const qty = Math.max(0, input.qty);
    if (qty <= 0 || !input.skuCode.trim()) continue;
    if (isTransferShelved(input.transportStatus)) continue;
    const assigned = Boolean(input.destWarehouseCode);
    const locationCode = assigned ? input.destWarehouseCode! : 'UNASSIGNED';
    if (!assigned) {
      issues.push({
        issueType: 'unassigned_transit',
        skuCode: input.skuCode,
        locationCode: 'UNASSIGNED',
        qty,
        example: `调拨明细 ${input.sourceRef} 无目的仓，在途停在 UNASSIGNED`,
      });
    }
    rows.push({
      skuCode: input.skuCode.trim(),
      stage: 'transit',
      locationCode,
      locationBasis: assigned ? 'actual' : 'unassigned',
      qty,
      availableAt: input.availableAt,
      dateBasis: input.availableAt ? 'confirmed' : 'unknown',
      role: 'authority',
      source: 'transfer_detail',
      sourceRef: input.sourceRef,
      isResidual: false,
    });
  }
  return { rows, issues };
}

const FACTORY_WIP = new Set(['draft', 'confirmed', 'exception', 'in_production', 'partial_received']);
const FACTORY_READY = new Set(['ready_to_ship', 'awaiting_inbound']);
const KNOWN_OPEN = new Set([
  ...FACTORY_WIP,
  ...FACTORY_READY,
  'in_transit',
]);

export function factoryStageFromFollowUpStatus(
  status: string,
): StockStage | null {
  if (FACTORY_WIP.has(status)) return 'factory_wip';
  if (FACTORY_READY.has(status)) return 'factory_ready';
  if (status === 'in_transit') return null;
  if (!KNOWN_OPEN.has(status)) return 'factory_pending';
  return 'factory_pending';
}

/** 国内未发：仅待入库 / 部分入库 / 生产中，数量取未入库；不指定物理仓。 */
export function authorityRowsFromFollowUp(
  rows: Array<{ rowData: Record<string, string>; sourceRef: string }>,
): { rows: StockPositionRow[]; issues: StockPositionIssue[] } {
  const out: StockPositionRow[] = [];
  const issues: StockPositionIssue[] = [];

  for (const row of rows) {
    const data = row.rowData;
    const skuCode = extractSkuCodeFromMirrorRow(data);
    if (!skuCode) continue;

    const rawStatus = resolveFollowUpDocStatusRaw(data);
    if (!isDomesticUnshippedDocStatus(rawStatus)) continue;

    const status = resolveFeishuFollowUpStatus(data);
    if (!status || status === 'received' || status === 'cancelled') continue;

    const mappedRaw = rawStatus ? mapFeishuFollowUpStatus(rawStatus) : status;
    const stage = factoryStageFromFollowUpStatus(mappedRaw ?? status) ?? 'factory_wip';
    const factoryQty = resolveDomesticUnshippedQty(data);
    if (factoryQty <= 0) continue;

    if (stage === 'factory_pending' && rawStatus) {
      issues.push({
        issueType: 'unknown_follow_up_status',
        skuCode,
        locationCode: 'UNASSIGNED',
        qty: factoryQty,
        example: `跟单状态「${rawStatus}」映射异常，计入 factory_pending`,
      });
    }

    const requestNo = (data['需求单号'] ?? '').trim();
    const shipReadyAt = parseProcurementMirrorDate(data['预计货好时间']);

    out.push({
      skuCode,
      stage,
      locationCode: 'UNASSIGNED',
      locationBasis: 'unassigned',
      qty: factoryQty,
      availableAt: shipReadyAt,
      dateBasis: shipReadyAt
        ? 'estimated'
        : stage === 'factory_pending'
          ? 'unknown'
          : 'estimated',
      role: 'authority',
      source: 'purchase_follow_up',
      sourceRef: requestNo || row.sourceRef,
      isResidual: false,
    });
  }

  return { rows: out, issues };
}

export type ReferenceQtyInput = {
  skuCode: string;
  stage: StockStage;
  locationCode: string;
  qty: number;
  source: string;
  sourceRef?: string;
};

export function referenceRowsFromTotals(inputs: ReferenceQtyInput[]): StockPositionRow[] {
  return inputs
    .filter((row) => row.qty > 0 && row.skuCode.trim())
    .map((row) => ({
      skuCode: row.skuCode.trim(),
      stage: row.stage,
      locationCode: row.locationCode,
      locationBasis: row.locationCode === 'UNASSIGNED' ? 'unassigned' : 'actual',
      qty: row.qty,
      availableAt: null,
      dateBasis: 'unknown' as const,
      role: 'reference' as const,
      source: row.source,
      sourceRef: row.sourceRef ?? 'total',
      isResidual: false,
    }));
}

/** 影子长表桶 → 事实表阶段（对照行） */
export function stageFromWarehouseFactBucket(
  bucket: 'on_hand' | 'transfer_transit' | 'allocated_not_shipped' | 'eta_bucket',
): StockStage {
  if (bucket === 'on_hand') return 'overseas';
  if (bucket === 'transfer_transit') return 'transit';
  return 'excluded';
}

export function referenceRowsFromWarehouseFacts(
  facts: Array<{
    skuCode: string;
    warehouseCode: string;
    mapped: boolean;
    bucket: 'on_hand' | 'transfer_transit' | 'allocated_not_shipped' | 'eta_bucket';
    qty: number;
    source: string;
    columnName: string;
  }>,
): StockPositionRow[] {
  return referenceRowsFromTotals(
    facts
      .filter((f) => f.qty > 0)
      .map((f) => ({
        skuCode: f.skuCode,
        stage: stageFromWarehouseFactBucket(f.bucket),
        locationCode: f.mapped ? f.warehouseCode : 'UNKNOWN',
        qty: f.qty,
        source: f.source,
        sourceRef: f.columnName,
      })),
  );
}

export type AssembleStockPositionInput = {
  queryAuthority: StockPositionRow[];
  transferAuthority: StockPositionRow[];
  factoryAuthority: StockPositionRow[];
  reference?: StockPositionRow[];
  issues?: StockPositionIssue[];
};

export function assembleStockPositionRows(input: AssembleStockPositionInput): {
  rows: StockPositionRow[];
  issues: StockPositionIssue[];
} {
  const rows = [
    ...input.queryAuthority,
    ...input.transferAuthority,
    ...input.factoryAuthority,
    ...(input.reference ?? []),
  ].sort((a, b) => {
    const c = a.skuCode.localeCompare(b.skuCode);
    if (c !== 0) return c;
    const s = a.stage.localeCompare(b.stage);
    if (s !== 0) return s;
    return a.locationCode.localeCompare(b.locationCode);
  });
  return { rows, issues: input.issues ?? [] };
}

export type StockSourceMeta = {
  name: string;
  present: boolean;
  rowCount: number;
  snapshotDate?: string | null;
};

export function sumQueryOverseasAuthorityQty(
  rows: Array<Pick<StockPositionRow, 'stage' | 'qty'>>,
): number {
  let total = 0;
  for (const row of rows) {
    if (row.stage === 'overseas' || row.stage === 'platform') total += row.qty;
  }
  return total;
}

export function resolveStockPositionRunStatus(
  sources: StockSourceMeta[],
  opts?: { queryOverseasQty?: number },
): {
  status: 'published' | 'partial' | 'failed';
  stale: string[];
} {
  const required = ['inventory_query', 'transfer_detail', 'purchase_follow_up'];
  const byName = new Map(sources.map((s) => [s.name, s]));
  const stale = required.filter((name) => !byName.get(name)?.present);
  if (stale.length === required.length) return { status: 'failed', stale };
  if (
    byName.get('inventory_query')?.present &&
    opts?.queryOverseasQty != null &&
    opts.queryOverseasQty <= 0
  ) {
    stale.push('inventory_query_overseas_empty');
  }
  if (stale.length > 0) return { status: 'partial', stale };
  return { status: 'published', stale: [] };
}

/** 头寸读映射：权威行 → 仓桶 */
export function stockPositionsToWarehouseBuckets(
  rows: Array<Pick<StockPositionRow, 'stage' | 'locationCode' | 'qty' | 'role'>>,
): Map<string, { qtyAvailable: number; qtyInTransit: number; qtyInProduction: number }> {
  const map = new Map<string, { qtyAvailable: number; qtyInTransit: number; qtyInProduction: number }>();
  const ensure = (code: string) => {
    const existing = map.get(code);
    if (existing) return existing;
    const created = { qtyAvailable: 0, qtyInTransit: 0, qtyInProduction: 0 };
    map.set(code, created);
    return created;
  };

  for (const row of rows) {
    if (row.role !== 'authority' || row.qty <= 0) continue;
    if (row.stage === 'excluded') continue;
    if (row.stage === 'overseas' || row.stage === 'platform') {
      ensure(planningBucketCodeForLocation(row.locationCode)).qtyAvailable += row.qty;
    } else if (row.stage === 'transit') {
      const code =
        row.locationCode === 'UNASSIGNED'
          ? 'OVERSEAS'
          : planningBucketCodeForLocation(row.locationCode);
      ensure(code).qtyInTransit += row.qty;
    } else if (
      row.stage === 'factory_wip' ||
      row.stage === 'factory_ready' ||
      row.stage === 'factory_pending'
    ) {
      ensure('IN-PRODUCTION').qtyInProduction += row.qty;
    }
  }
  return map;
}
