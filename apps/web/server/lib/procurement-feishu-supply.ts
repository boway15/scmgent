import { excelSerialToIsoDate, isPlausibleExcelSerial } from './turnover-date-format.js';
import type { SupplyLotDraftInput } from './inventory-supply-lots.js';

export type WarehouseLabelResolver = (label: string | undefined) => string | null;

const WAREHOUSE_LABEL_RULES: Array<{ test: (label: string) => boolean; code: string }> = [
  // 美东南必须在美东之前，避免「美东南」被 /美东/ 误伤
  { test: (l) => l === 'US-SOUTHEAST' || /美东南/.test(l), code: 'US-SOUTHEAST' },
  { test: (l) => l === 'US-EAST' || /美东/.test(l), code: 'US-EAST' },
  { test: (l) => l === 'US-WEST' || /美西/.test(l), code: 'US-WEST' },
  { test: (l) => l === 'US-SOUTH' || /美南/.test(l), code: 'US-SOUTH' },
  { test: (l) => l === 'US-CENTRAL' || /美中/.test(l), code: 'US-CENTRAL' },
  { test: (l) => l === 'DE' || /德国/.test(l), code: 'DE' },
  { test: (l) => /平台仓.*美|PLATFORM-US/i.test(l), code: 'PLATFORM-US' },
  { test: (l) => /平台仓.*欧|PLATFORM-EU/i.test(l), code: 'PLATFORM-EU' },
];

export function createWarehouseLabelResolver(params: {
  warehouseCodes: string[];
  warehouseNames?: Record<string, string>;
}): WarehouseLabelResolver {
  const codeSet = new Set(params.warehouseCodes);
  return (label) => {
    const raw = label?.trim();
    if (!raw) return null;
    if (codeSet.has(raw)) return raw;
    for (const rule of WAREHOUSE_LABEL_RULES) {
      if (rule.test(raw)) return rule.code;
    }
    for (const code of params.warehouseCodes) {
      const name = params.warehouseNames?.[code]?.trim();
      if (name && (raw === name || raw.includes(name) || name.includes(raw))) return code;
    }
    return null;
  };
}

export function parseProcurementMirrorDate(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text || text === '-') return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const parsed = Number(text.replace(/,/g, ''));
  if (Number.isFinite(parsed) && isPlausibleExcelSerial(parsed)) {
    return excelSerialToIsoDate(parsed);
  }
  return null;
}

function parseMirrorQty(raw: string | undefined): number {
  const n = Math.floor(Number(String(raw ?? '').replace(/,/g, '')));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function extractSkuCodeFromMirrorRow(row: Record<string, string>): string {
  return (row.SKU ?? row.sku ?? row['sku_code'] ?? row.WSKU ?? '').trim();
}

/** 飞书采购跟单「状态」→ 内部跟单状态（与 mapDraftToLotPool 兼容） */
export function mapFeishuFollowUpStatus(raw: string | undefined): string | null {
  const s = (raw ?? '').trim();
  if (!s) return 'confirmed';
  if (/取消|作废|关闭|终止|已退货/.test(s)) return 'cancelled';
  if (/全部入库|已?收货|到货完成|已入库|入库完成|已完成/.test(s)) return 'received';
  if (/部分到货|部分入库|部分收货/.test(s)) return 'partial_received';
  if (/待入库/.test(s)) return 'awaiting_inbound';
  if (/在途|海运在途|运输中|已发货/.test(s)) return 'in_transit';
  if (/待发货|可发货|货好|待出运/.test(s)) return 'ready_to_ship';
  if (/生产|加工|做货/.test(s)) return 'in_production';
  if (/待确认|待供应商|订单确认/.test(s)) return 'confirmed';
  if (/异常|延期/.test(s)) return 'exception';
  return 'in_production';
}

/** 优先单据状态，其次状态（国内未发白名单按原文匹配）。 */
export function resolveFollowUpDocStatusRaw(data: Record<string, string>): string {
  return (data['单据状态'] ?? data['状态'] ?? '').trim();
}

/**
 * 国内未发白名单：待入库 / 部分入库 / 生产中。
 * 全部入库、已退货、待发货、在途等一律不算。
 */
export function isDomesticUnshippedDocStatus(raw: string | undefined): boolean {
  const s = (raw ?? '').trim();
  if (!s) return false;
  if (/全部入库|已退货/.test(s)) return false;
  if (/待入库/.test(s)) return true;
  if (/部分入库/.test(s)) return true;
  if (/生产中/.test(s)) return true;
  return false;
}

/**
 * 国内工厂库存一律取「未入库数量」。
 * 单元格为空按 0，不回退「未调拨数量」或「采购数量」。
 */
export function resolveDomesticUnshippedQty(data: Record<string, string>): number {
  return mirrorQtyCell(data['未入库数量']) ?? 0;
}

/** 跟单行上的未调拨数量、未入库数量；空单元格为 null，0 保留。 */
export function readFollowUpDisplayQtys(data: Record<string, string>): {
  untransferredQty: number | null;
  unreceivedQty: number | null;
} {
  return {
    untransferredQty: mirrorQtyCell(data['未调拨数量']),
    unreceivedQty: mirrorQtyCell(data['未入库数量']),
  };
}

export function followUpDisplayQtyKey(docNo: string, skuCode: string): string {
  return `${docNo.trim()}\0${skuCode.trim().toUpperCase()}`;
}

/** 需求单号 + SKU → 未调拨数量 / 未入库数量，供国内未发明细展示。 */
export function indexFollowUpDisplayQtys(
  rows: Array<{ rowData: Record<string, string> }>,
): Map<string, { untransferredQty: number | null; unreceivedQty: number | null }> {
  const map = new Map<string, { untransferredQty: number | null; unreceivedQty: number | null }>();
  for (const row of rows) {
    const data = row.rowData ?? {};
    const docNo = (data['需求单号'] ?? '').trim();
    const skuCode = extractSkuCodeFromMirrorRow(data);
    if (!docNo || !skuCode) continue;
    map.set(followUpDisplayQtyKey(docNo, skuCode), readFollowUpDisplayQtys(data));
  }
  return map;
}

const CLOSED_FOLLOW_UP_STATUSES = new Set(['received', 'cancelled']);

/** 「状态」「单据状态」任一已完结即视为完结；否则优先用非空的「状态」。 */
export function resolveFeishuFollowUpStatus(data: Record<string, string>): string | null {
  const mapped = [data['状态'], data['单据状态']]
    .filter((raw) => raw?.trim())
    .map((raw) => mapFeishuFollowUpStatus(raw));
  const closed = mapped.find((status) => status && CLOSED_FOLLOW_UP_STATUSES.has(status));
  if (closed) return closed;
  return mapped[0] ?? mapFeishuFollowUpStatus(undefined);
}

function mirrorQtyCell(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  return parseMirrorQty(raw);
}

/**
 * 未发货部分用「未调拨数量」；已调拨未入库部分 = 未入库 − 未调拨。
 * 单元格有值（含 0）就不再回退到「采购数量」。
 */
export function resolveFollowUpOpenQty(
  data: Record<string, string>,
  status: string,
): number {
  const untransferred = mirrorQtyCell(data['未调拨数量']);
  const unreceived = mirrorQtyCell(data['未入库数量']);
  if (status === 'in_transit' || status === 'partial_received') {
    if (unreceived != null) return Math.max(0, unreceived - (untransferred ?? 0));
    return parseMirrorQty(data['采购数量']);
  }
  if (untransferred != null) return untransferred;
  if (unreceived != null) return unreceived;
  return parseMirrorQty(data['采购数量']);
}

export function buildDestWarehouseByRequestNo(
  bulkRows: Array<{ rowData: Record<string, string> }>,
  resolveWarehouse: WarehouseLabelResolver,
): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const row of bulkRows) {
    const data = row.rowData ?? {};
    const requestNo = (data['需求单号'] ?? '').trim();
    if (!requestNo) continue;
    const destLabel = data['目的仓']?.trim();
    map.set(requestNo, resolveWarehouse(destLabel));
  }
  return map;
}

export function feishuFollowUpRowsToDraftInputs(params: {
  rows: Array<{
    rowIndex: number;
    bitableRecordId?: string | null;
    rowData: Record<string, string>;
  }>;
  skuCodeToId: Map<string, string>;
  destByRequestNo: Map<string, string | null>;
  resolveWarehouse: WarehouseLabelResolver;
}): SupplyLotDraftInput[] {
  const drafts: SupplyLotDraftInput[] = [];

  for (const row of params.rows) {
    const data = row.rowData ?? {};
    const skuCode = extractSkuCodeFromMirrorRow(data);
    const skuId = skuCode ? params.skuCodeToId.get(skuCode) : undefined;
    if (!skuId) continue;

    const rawStatus = resolveFollowUpDocStatusRaw(data);
    const status = resolveFeishuFollowUpStatus(data);
    if (!status || CLOSED_FOLLOW_UP_STATUSES.has(status)) continue;

    const domestic = isDomesticUnshippedDocStatus(rawStatus);
    // Legacy 在途仍可读跟单「在途」；部分入库已归国内未发，不再当在途。
    const transit = status === 'in_transit';
    if (!domestic && !transit) continue;

    const openQty = domestic
      ? resolveDomesticUnshippedQty(data)
      : resolveFollowUpOpenQty(data, status);
    if (openQty <= 0) continue;

    const requestNo = (data['需求单号'] ?? '').trim();
    // 国内未发不指定物理仓；在途才解析目的仓。
    let warehouseCode: string | null = null;
    if (transit) {
      const destFromBulk = requestNo ? params.destByRequestNo.get(requestNo) : undefined;
      warehouseCode =
        destFromBulk !== undefined
          ? destFromBulk
          : params.resolveWarehouse(data['目的仓']);
    }

    const shipReadyAt = parseProcurementMirrorDate(data['预计货好时间']);
    const confirmed = parseProcurementMirrorDate(data['确认交期']);
    const delivery = parseProcurementMirrorDate(data['交货日期']);
    const etaAvailable = confirmed ?? delivery;

    const sourceKey =
      row.bitableRecordId?.trim() ||
      (requestNo ? `req:${requestNo}` : `row:${row.rowIndex}`);

    drafts.push({
      draftId: `feishu:follow-up:${sourceKey}`,
      skuId,
      warehouseCode,
      status: domestic
        ? mapFeishuFollowUpStatus(rawStatus) ?? status
        : status,
      openQty,
      shipReadyAt,
      plannedProductionDoneDate: shipReadyAt,
      etaAvailable,
      remainingLogisticsDays: 0,
    });
  }

  return drafts;
}
