import { extractFieldValue } from '../../integrations/feishu-bitable.js';

export type EnrichContext = {
  appToken: string;
  tableId: string;
  selfClearAccounts: string[];
  /** SKU -> region -> warehouse -> available qty (for other-warehouse check) */
  stockBySkuRegion?: Map<string, Map<string, Map<string, number>>>;
  /**
   * 「处理情况」台账按订单号索引的备注。
   * 用于补齐飞书 Lookup「查询备注/最近备注」（台账未命中或 Lookup 未算出时）。
   */
  processingRemarksByOrder?: Map<string, string>;
};

function parseNumber(value: unknown): number {
  const s = extractFieldValue(value).replace(/,/g, '');
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function parseBool(value: unknown): boolean {
  const s = extractFieldValue(value).toLowerCase();
  return s === 'true' || s === '1' || s === '是' || s === 'yes';
}

/** 六张订单表：区域可用（优先之和/值） */
const REGION_AVAIL_FIELD_KEYS = [
  '区域可用库存之和',
  '区域可用库存值',
  '区域可用库存',
] as const;

/** 区域总库存（展示同步；够货判定不用总） */
const REGION_TOTAL_FIELD_KEYS = [
  '区域总库存之和',
  '区域总库存值',
  '区域总库存',
] as const;

/** 自清可用 */
const SELF_CLEAR_AVAIL_FIELD_KEYS = [
  '自清可用库存之和',
  '自清可用库存',
] as const;

/** 自清总库存 */
const SELF_CLEAR_TOTAL_FIELD_KEYS = ['自清总库存', '自清总库存之和'] as const;

const NUMERIC_STOCK_FIELD_KEYS = new Set<string>([
  ...REGION_AVAIL_FIELD_KEYS,
  ...REGION_TOTAL_FIELD_KEYS,
  ...SELF_CLEAR_AVAIL_FIELD_KEYS,
  ...SELF_CLEAR_TOTAL_FIELD_KEYS,
  '占用库存',
  '区域占用库存之和',
  '自清占用库存之和',
  '自清占用占用库存',
  '库存',
  '毛利',
  '毛利率',
  '数量',
]);

function hasNumericText(value: unknown): boolean {
  return extractFieldValue(value).trim() !== '';
}

/** 按候选字段顺序取第一个有值的数值（允许 0） */
function pickNumeric(row: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    if (!(key in row)) continue;
    if (!hasNumericText(row[key])) continue;
    return parseNumber(row[key]);
  }
  return 0;
}

function flattenFields(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (NUMERIC_STOCK_FIELD_KEYS.has(key)) {
      const text = extractFieldValue(value).trim();
      if (text) {
        const n = parseNumber(value);
        out[key] = text || String(n);
      } else {
        out[key] = '';
      }
      continue;
    }
    if (key === '站点区域' || key === '在途海外仓') {
      out[key] = extractFieldValue(value);
      continue;
    }
    out[key] = extractFieldValue(value);
  }
  return out;
}

function hasInTransit(row: Record<string, unknown>): boolean {
  // 「在途海外仓」可能是数量（0/正数）或仓名文本；空/"0"/否 视为无在途
  if ('在途海外仓' in row && hasNumericText(row['在途海外仓'])) {
    const text = extractFieldValue(row['在途海外仓']).trim();
    const lower = text.toLowerCase();
    if (lower === 'false' || lower === '否' || lower === '无' || lower === '-') return false;
    const n = Number(text.replace(/,/g, ''));
    if (Number.isFinite(n)) return n > 0;
    return true;
  }
  const warehouse = extractFieldValue(row['仓库']);
  return /在途[-－]?海外仓/.test(warehouse);
}

function selfClearMismatch(row: Record<string, unknown>, accounts: string[]): boolean {
  if (!accounts.length) return false;
  const account = extractFieldValue(row['账号']);
  const orderType = extractFieldValue(row['订单类型']);
  const normalized = new Set(accounts.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const accountLower = account.toLowerCase();
  if (!accountLower) return false;

  // 正常订单：账号在自清清单内，但与「当前应占自清账号」不一致时，依赖表内自清库存账号列若缺失则用启发式：
  // 有自清可用库存但账号不在清单 → 不一致；账号在清单且自清可用=0 也可能需调拨，仍标 mismatch 由规则再筛。
  const selfClearStock = pickNumeric(row, SELF_CLEAR_AVAIL_FIELD_KEYS);
  const regionAvail = pickNumeric(row, REGION_AVAIL_FIELD_KEYS);
  if (/补寄/.test(orderType)) {
    return selfClearStock <= 0 || !normalized.has(accountLower);
  }
  if (/正常/.test(orderType) || !orderType) {
    // 账号属于自清清单，但对应自清库存为 0，且区域可用>0：账号与库存账号可能不一致
    if (normalized.has(accountLower) && selfClearStock <= 0 && regionAvail > 0) {
      return true;
    }
    // 账号不在清单但自清库存>0
    if (!normalized.has(accountLower) && selfClearStock > 0) {
      return true;
    }
  }
  return false;
}

function otherWarehouseHasStock(
  row: Record<string, unknown>,
  stockBySkuRegion?: Map<string, Map<string, Map<string, number>>>,
): boolean {
  if (!stockBySkuRegion) return false;
  const sku = extractFieldValue(row['SKU']);
  const region = extractFieldValue(row['站点区域']) || 'UNKNOWN';
  const warehouse = extractFieldValue(row['仓库']);
  const qty = parseNumber(row['数量']);
  if (!sku || qty <= 0) return false;
  const byRegion = stockBySkuRegion.get(sku);
  if (!byRegion) return false;
  const byWh = byRegion.get(region) ?? byRegion.get('UNKNOWN');
  if (!byWh) return false;
  for (const [wh, avail] of byWh) {
    if (wh === warehouse) continue;
    if (avail >= qty) return true;
  }
  return false;
}

export function enrichExceptionRow(
  recordId: string,
  fields: Record<string, unknown>,
  ctx: EnrichContext,
): Record<string, unknown> {
  const flat = flattenFields(fields);
  const processing = extractFieldValue(flat['处理状态']);
  const avail = pickNumeric(flat, REGION_AVAIL_FIELD_KEYS);
  const regionTotal = pickNumeric(flat, REGION_TOTAL_FIELD_KEYS);
  const qty = parseNumber(flat['数量']);
  const selfClear = pickNumeric(flat, SELF_CLEAR_AVAIL_FIELD_KEYS);
  const selfClearTotal = pickNumeric(flat, SELF_CLEAR_TOTAL_FIELD_KEYS);

  const otherWh = otherWarehouseHasStock(
    {
      ...flat,
      _qty_num: qty,
    },
    ctx.stockBySkuRegion,
  );
  // 数量无效时不判定够/缺，避免 0 数量误入「够货」规则
  const canCompare = qty > 0;
  const stockEnough = canCompare && avail >= qty;
  const stockShort = canCompare && avail < qty;
  const selfClearEnough = canCompare && selfClear >= qty;

  const row: Record<string, unknown> = {
    ...flat,
    _record_id: recordId,
    _processing_status: processing || '待处理',
    _is_locked: parseBool(flat['是否锁定']),
    _qty_num: qty,
    _avail_stock_num: avail,
    _region_total_stock_num: regionTotal,
    _self_clear_stock_num: selfClear,
    _self_clear_total_stock_num: selfClearTotal,
    _gross_margin_num: parseNumber(flat['毛利']),
    _has_in_transit: hasInTransit(flat),
    _other_warehouse_has_stock: otherWh,
    _self_clear_mismatch: selfClearMismatch(flat, ctx.selfClearAccounts),
    /** 区域可用库存 ≥ 下单数量 */
    _stock_enough: stockEnough,
    /** 区域可用库存 < 下单数量 */
    _stock_short: stockShort,
    /** 自清可用库存 ≥ 下单数量 */
    _self_clear_enough: selfClearEnough,
    /** 本仓（区域可用）不够，但同区域他仓可用 ≥ 数量 */
    _stock_short_but_other_wh: stockShort && otherWh,
    _row_url: `https://chinabestwo.feishu.cn/base/${ctx.appToken}?table=${ctx.tableId}&record=${recordId}`,
  };

  applyProcessingRemarkFallback(row, ctx.processingRemarksByOrder);
  return row;
}

/**
 * 飞书加工字段取数策略：
 * - 公式 / 本表 Lookup（如区域可用库存）：靠 listAllRecords(display_formula_ref=true) 直接拿值
 * - 跨表 Lookup（查询备注→处理情况.备注说明）：API 常因未命中而空；同步时用台账索引回填
 */
function applyProcessingRemarkFallback(
  row: Record<string, unknown>,
  byOrder?: Map<string, string>,
): void {
  if (!byOrder?.size) return;
  const orderKey =
    extractFieldValue(row['订单号']) ||
    extractFieldValue(row['包裹号']) ||
    extractFieldValue(row._record_id);
  if (!orderKey) return;
  const remark = byOrder.get(orderKey)?.trim();
  if (!remark) return;

  const query = extractFieldValue(row['查询备注']);
  if (!query) row['查询备注'] = remark;

  const recent = extractFieldValue(row['最近备注']);
  if (!recent) row['最近备注'] = remark;
}

/** 从「处理情况」台账构建 订单号 → 备注说明 */
export function buildProcessingRemarkIndex(
  ledgerRows: Array<{ fields: Record<string, unknown> }>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of ledgerRows) {
    const order = extractFieldValue(item.fields['订单号']);
    if (!order) continue;
    const remark = extractFieldValue(item.fields['备注说明']);
    if (!remark) continue;
    // 同一订单多条时保留已有非空；后写覆盖以便贴近最新台账行顺序
    map.set(order, remark);
  }
  return map;
}

export function buildStockIndex(
  inventoryRows: Array<{ fields: Record<string, unknown> }>,
): Map<string, Map<string, Map<string, number>>> {
  const map = new Map<string, Map<string, Map<string, number>>>();
  for (const item of inventoryRows) {
    const sku = extractFieldValue(item.fields['SKU']);
    const warehouse = extractFieldValue(item.fields['仓库']);
    const region =
      extractFieldValue(item.fields['仓库所属区域']) ||
      extractFieldValue(item.fields['所属区域']) ||
      'UNKNOWN';
    const avail = parseNumber(item.fields['可用库存']);
    if (!sku || !warehouse) continue;
    if (!map.has(sku)) map.set(sku, new Map());
    const byRegion = map.get(sku)!;
    if (!byRegion.has(region)) byRegion.set(region, new Map());
    byRegion.get(region)!.set(warehouse, avail);
  }
  return map;
}
