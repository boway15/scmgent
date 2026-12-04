/** 迅捷 ERP 补货导入模板。列序与业务备货表一致。 */

import { addDaysIso } from './inventory-iso-date.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';

export const XUNJIE_PLATFORM_COLUMNS = [
  'ebayQty',
  'wayfairQty',
  'walmartQty',
  'overstockQty',
  'shopifyQty',
  'manomanoQty',
] as const;

export type XunjiePlatformQtyKey = (typeof XUNJIE_PLATFORM_COLUMNS)[number];

export const YES_NO_OPTIONS = ['是', '否'] as const;

export type XunjieDraft = {
  ebayQty: number | null;
  wayfairQty: number | null;
  walmartQty: number | null;
  overstockQty: number | null;
  shopifyQty: number | null;
  manomanoQty: number | null;
  destWarehouse: string;
  shipMethod: string;
  /** 合同期望交付日期，存 YYYY-MM-DD。 */
  expectedDeliveryDate: string | null;
  /** 是否封样：是 / 否 */
  sampleSealed: string;
  /** 是否免费：是 / 否 */
  isFree: string;
  remark: string;
};

export const XUNJIE_EXPORT_HEADERS = [
  '备货SKU',
  '亚马逊备货数量*',
  'ebay',
  'wayfair',
  'Walmart',
  'overstock',
  'shopify',
  'manomano',
  '目的仓',
  '运输方式',
  '合同期望交付日期',
  '是否封样',
  '是否免费',
  '备注',
] as const;

const TEMPLATE_PLATFORM_KEYS: Record<string, XunjiePlatformQtyKey> = {
  ebay: 'ebayQty',
  wayfair: 'wayfairQty',
  walmart: 'walmartQty',
  overstock: 'overstockQty',
  shopify: 'shopifyQty',
  manomano: 'manomanoQty',
};

const DEMAND_GATE_FLAG_LABELS: Record<string, string> = {
  wmape_fail: '预测误差超标',
  reconstruct_cap_hit: '缺货还原触及封顶',
  missing_segment: '缺少画像分层',
  heavy_stockout: '近90天重度缺货',
};

export function formatDemandGateFlag(flag: string): string {
  return DEMAND_GATE_FLAG_LABELS[flag] ?? flag;
}

function normalizeYesNo(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
  if (raw === '是' || raw === '否') return raw;
  return fallback;
}

function normalizeIsFree(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
  if (raw === '是' || raw === '否') return raw;
  if (raw === '新品首批' || raw === '新品配件') return '是';
  return '是';
}

export function defaultExpectedDeliveryFromLeadDays(
  leadTimeDays: number | null | undefined,
  baseDate?: string | null,
): string | null {
  const days =
    leadTimeDays != null && Number.isFinite(leadTimeDays) && leadTimeDays > 0
      ? Math.round(leadTimeDays)
      : null;
  if (days == null) return null;
  const base = (baseDate?.trim() || getShanghaiBusinessDate()).slice(0, 10);
  return addDaysIso(base, days);
}

export function emptyXunjieDraft(overrides?: Partial<XunjieDraft>): XunjieDraft {
  return {
    ebayQty: null,
    wayfairQty: null,
    walmartQty: null,
    overstockQty: null,
    shopifyQty: null,
    manomanoQty: null,
    destWarehouse: '',
    shipMethod: '海运',
    expectedDeliveryDate: null,
    sampleSealed: '是',
    isFree: '是',
    remark: '',
    ...overrides,
  };
}

/** 模板里没有亚马逊列。亚马逊和未列平台的数量都记在「亚马逊备货数量」。 */
export function resolveXunjiePlatformKey(platform: string | null | undefined): {
  key: XunjiePlatformQtyKey | null;
  outsideTemplate: boolean;
  label: string;
} {
  const raw = (platform ?? '').trim();
  if (!raw) return { key: null, outsideTemplate: false, label: '' };
  const hit = TEMPLATE_PLATFORM_KEYS[raw.toLowerCase()];
  if (hit) return { key: hit, outsideTemplate: false, label: raw };
  return { key: null, outsideTemplate: true, label: raw };
}

export function buildXunjieRemark(parts: {
  fulfillmentRegion?: string | null;
  outsidePlatform?: string | null;
  extra?: string | null;
}): string {
  const bits: string[] = [];
  const region = parts.fulfillmentRegion?.trim();
  if (region) bits.push(`区域:${region}`);
  const plat = parts.outsidePlatform?.trim();
  if (plat) bits.push(`平台:${plat} 数量记在亚马逊备货数量`);
  const extra = parts.extra?.trim();
  if (extra) bits.push(extra);
  return bits.join('; ');
}

/** 备注为空时，用备货原因、区域、平台补齐，供列表和导出展示。 */
export function fallbackStockingRemark(parts: {
  reason?: string | null;
  fulfillmentRegion?: string | null;
  platform?: string | null;
}): string {
  const bits: string[] = [];
  const reason = parts.reason?.trim();
  if (reason) bits.push(`备货原因: ${reason}`);
  const region = parts.fulfillmentRegion?.trim();
  if (region) bits.push(`区域: ${region}`);
  const platform = parts.platform?.trim();
  if (platform) bits.push(`平台: ${platform}`);
  return bits.join('；');
}

/** 合同期望交付日期统一成 YYYY-MM-DD。无法识别的文本原样保留。 */
export function parseExpectedDeliveryDate(value: unknown): string | null {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})/);
  if (!match) return raw;
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

/** 导出与列表展示成 YYYY/MM/DD。 */
export function formatExpectedDeliveryDate(value: string | null): string {
  if (!value) return '';
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value;
  return `${match[1]}/${match[2]}/${match[3]}`;
}

export function resolveExpectedDeliveryDate(
  draft: Pick<XunjieDraft, 'expectedDeliveryDate'>,
  leadTimeDays: number | null | undefined,
  baseDate?: string | null,
): string | null {
  const stored = draft.expectedDeliveryDate?.trim();
  if (stored) return parseExpectedDeliveryDate(stored);
  return defaultExpectedDeliveryFromLeadDays(leadTimeDays, baseDate);
}

export function parseXunjieDraft(metrics: unknown): XunjieDraft {
  const root =
    metrics && typeof metrics === 'object' && !Array.isArray(metrics)
      ? (metrics as Record<string, unknown>)
      : {};
  const raw =
    root.xunjie && typeof root.xunjie === 'object' && !Array.isArray(root.xunjie)
      ? (root.xunjie as Record<string, unknown>)
      : {};

  const num = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const str = (v: unknown, fallback: string): string =>
    typeof v === 'string' ? v : v == null ? fallback : String(v);

  const contractRaw = raw.expectedDeliveryDate ?? raw.contractNo ?? raw.contractDate;
  const sampleRaw = raw.sampleSealed ?? raw.overStandard;
  const freeRaw = raw.isFree ?? raw.newProduct;

  return emptyXunjieDraft({
    ebayQty: num(raw.ebayQty),
    wayfairQty: num(raw.wayfairQty),
    walmartQty: num(raw.walmartQty),
    overstockQty: num(raw.overstockQty),
    shopifyQty: num(raw.shopifyQty),
    manomanoQty: num(raw.manomanoQty),
    destWarehouse: str(raw.destWarehouse, ''),
    shipMethod: str(raw.shipMethod, '海运') || '海运',
    expectedDeliveryDate: parseExpectedDeliveryDate(contractRaw),
    sampleSealed: normalizeYesNo(sampleRaw, '是'),
    isFree: normalizeIsFree(freeRaw),
    remark: str(raw.remark, ''),
  });
}

export function isProtectedManualSuggestion(metrics: unknown): boolean {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return false;
  const root = metrics as Record<string, unknown>;
  return root.source === 'inventory_alerts' || root.manuallyEdited === true;
}

export function mergeXunjieIntoMetrics(
  metrics: unknown,
  patch: Partial<XunjieDraft>,
  extras?: Record<string, unknown>,
): Record<string, unknown> {
  const root =
    metrics && typeof metrics === 'object' && !Array.isArray(metrics)
      ? { ...(metrics as Record<string, unknown>) }
      : {};
  const current = parseXunjieDraft(root);
  const next = { ...current, ...patch };
  root.xunjie = next;
  if (extras) Object.assign(root, extras);
  return root;
}

export function totalXunjieOrderQty(suggestedQty: number, draft: XunjieDraft): number {
  const base = Number.isFinite(suggestedQty) ? Math.max(0, Math.round(suggestedQty)) : 0;
  let total = base;
  for (const key of XUNJIE_PLATFORM_COLUMNS) {
    const val = draft[key];
    if (val != null && Number.isFinite(val) && val > 0) {
      total += Math.round(val);
    }
  }
  return total;
}

export type XunjieExportError = { skuCode: string; fields: string[] };

export function validateXunjieRow(
  skuCode: string,
  suggestedQty: number,
  draft: XunjieDraft,
): XunjieExportError | null {
  const fields: string[] = [];
  if (!skuCode.trim()) fields.push('备货SKU');
  if (!Number.isFinite(suggestedQty) || suggestedQty < 0) {
    fields.push('亚马逊备货数量*');
  } else if (totalXunjieOrderQty(suggestedQty, draft) <= 0) {
    fields.push('备货数量（亚马逊或各平台至少一项大于0）');
  }
  for (const key of XUNJIE_PLATFORM_COLUMNS) {
    const val = draft[key];
    if (val != null && (!Number.isFinite(val) || val < 0)) {
      fields.push('平台数量无效');
      break;
    }
  }
  if (!draft.destWarehouse.trim()) fields.push('目的仓');
  if (!draft.shipMethod.trim()) fields.push('运输方式');
  if (draft.sampleSealed !== '是' && draft.sampleSealed !== '否') fields.push('是否封样');
  if (draft.isFree !== '是' && draft.isFree !== '否') fields.push('是否免费');
  return fields.length ? { skuCode: skuCode || '—', fields } : null;
}

export function xunjieDraftToExportRow(
  skuCode: string,
  suggestedQty: number,
  draft: XunjieDraft,
): (string | number)[] {
  const qty = (v: number | null) => (v == null || v === 0 ? '' : Math.round(v));
  return [
    skuCode,
    Math.round(suggestedQty),
    qty(draft.ebayQty),
    qty(draft.wayfairQty),
    qty(draft.walmartQty),
    qty(draft.overstockQty),
    qty(draft.shopifyQty),
    qty(draft.manomanoQty),
    draft.destWarehouse,
    draft.shipMethod || '海运',
    formatExpectedDeliveryDate(draft.expectedDeliveryDate),
    draft.sampleSealed,
    draft.isFree,
    draft.remark,
  ];
}

export type PlatformShareRef = {
  platform: string;
  weight: number;
};

/** 格式化平台参考占比：如 AMAZON 65%/WAYFAIR 35% */
export function formatPlatformShares(
  shares: ReadonlyArray<PlatformShareRef> | undefined | null,
): string {
  if (!shares?.length) return '';
  const cleaned = shares
    .filter((s) => s.platform?.trim() && Number.isFinite(s.weight) && s.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.platform.localeCompare(b.platform));
  if (!cleaned.length) return '';
  return cleaned
    .map((s) => `${s.platform.trim().toUpperCase()} ${Math.round(s.weight * 100)}%`)
    .join('/');
}

export type ChannelBreakdownItem = {
  fulfillmentRegion: string | null;
  platform: string | null;
  platforms?: PlatformShareRef[];
  suggestedQty: number;
  suggestedDate: string;
  healthStatus: string;
  coverageDays: number | null;
  reason: string;
  needsManualConfirm: boolean;
  demandGateFlags: string[];
  triggerWarehouses: string[];
};

export type AggregatedSkuSuggestion = {
  skuId: string;
  skuCode: string;
  suggestedQty: number;
  warehouseCode: string | null;
  fulfillmentRegion: string | null;
  platform: string | null;
  suggestedDate: string;
  healthStatus: 'red' | 'yellow' | 'green' | 'blue' | 'gray';
  coverageDays: number | null;
  totalLeadDays: number | null;
  latestOrderDays: number | null;
  reason: string;
  draft: XunjieDraft;
  needsManualConfirm: boolean;
  demandGateFlags: string[];
  triggerWarehouses: string[];
  channelBreakdown: ChannelBreakdownItem[];
};

const HEALTH_SEVERITY: Record<string, number> = {
  red: 0,
  yellow: 1,
  green: 2,
  blue: 3,
  gray: 4,
};

/**
 * 将同一 SKU 的多条区域建议聚合为单条迅捷备货行（每 SKU 一行）：
 * - 因仓库库存各平台共用，全部建议备货数量统一汇总到主数量列（`suggestedQty`，即「亚马逊备货数量*」）；
 * - 其余平台列默认留空（保留人工按需微调能力）；
 * - 备注清晰说明涉及区域、区域内各平台参考占比、候选仓与需复核原因。
 */
export function aggregateSkuSuggestionsToXunjie(
  items: Array<{
    skuId: string;
    skuCode: string;
    fulfillmentRegion?: string | null;
    platform?: string | null;
    warehouseCode?: string | null;
    suggestedQty: number;
    suggestedDate: string;
    healthStatus: 'red' | 'yellow' | 'green' | 'blue' | 'gray';
    coverageDays: number;
    totalLeadDays: number;
    latestOrderDays: number;
    reason: string;
    metrics: Record<string, unknown>;
  }>,
  skuLeadTimeDays: number | null | undefined,
  baseDate?: string | null,
): AggregatedSkuSuggestion {
  const first = items[0]!;
  let totalSuggestedQty = 0;

  const parts: string[] = [];
  const warehouseSet = new Set<string>();
  const regionSet = new Set<string>();
  const platformSet = new Set<string>();
  const flagSet = new Set<string>();
  const breakdown: ChannelBreakdownItem[] = [];

  let earliestDate = first.suggestedDate;
  let worstHealth = first.healthStatus;
  let minCoverage: number | null = Number.isFinite(first.coverageDays) ? first.coverageDays : null;
  let maxLeadDays: number | null = Number.isFinite(first.totalLeadDays) ? first.totalLeadDays : null;
  let minLatestOrder: number | null = Number.isFinite(first.latestOrderDays)
    ? first.latestOrderDays
    : null;
  let needsManualConfirm = false;

  for (const item of items) {
    const qty = Math.max(0, Math.round(item.suggestedQty));
    const region = item.fulfillmentRegion?.trim() || null;
    const plat = item.platform?.trim() || null;
    if (region) regionSet.add(region);
    if (plat) platformSet.add(plat);

    totalSuggestedQty += qty;

    const rawShares = Array.isArray(item.metrics?.platformShares)
      ? (item.metrics.platformShares as PlatformShareRef[]).filter(
          (s) => s && typeof s.platform === 'string' && Number.isFinite(s.weight) && s.weight > 0,
        )
      : [];
    for (const s of rawShares) platformSet.add(s.platform.trim().toUpperCase());

    const shareText = formatPlatformShares(rawShares);
    if (region && shareText) {
      parts.push(`${region}=${qty}(${shareText})`);
    } else if (region && plat) {
      parts.push(`${region}/${plat}=${qty}`);
    } else {
      const label = [region, plat].filter(Boolean).join('/') || '全网';
      parts.push(`${label}=${qty}`);
    }

    if (item.warehouseCode?.trim()) warehouseSet.add(item.warehouseCode.trim());
    const triggers = Array.isArray(item.metrics?.triggerWarehouses)
      ? (item.metrics.triggerWarehouses as unknown[]).filter(
          (w): w is string => typeof w === 'string' && w.trim().length > 0,
        )
      : [];
    for (const w of triggers) warehouseSet.add(w.trim());

    if (item.suggestedDate && item.suggestedDate < earliestDate) {
      earliestDate = item.suggestedDate;
    }
    if ((HEALTH_SEVERITY[item.healthStatus] ?? 9) < (HEALTH_SEVERITY[worstHealth] ?? 9)) {
      worstHealth = item.healthStatus;
    }
    if (Number.isFinite(item.coverageDays)) {
      minCoverage = minCoverage == null ? item.coverageDays : Math.min(minCoverage, item.coverageDays);
    }
    if (Number.isFinite(item.totalLeadDays)) {
      maxLeadDays = maxLeadDays == null ? item.totalLeadDays : Math.max(maxLeadDays, item.totalLeadDays);
    }
    if (Number.isFinite(item.latestOrderDays)) {
      minLatestOrder =
        minLatestOrder == null ? item.latestOrderDays : Math.min(minLatestOrder, item.latestOrderDays);
    }

    const itemNeedsManual = item.metrics?.needsManualConfirm === true;
    const itemFlags = Array.isArray(item.metrics?.demandGateFlags)
      ? (item.metrics.demandGateFlags as unknown[]).filter((f): f is string => typeof f === 'string')
      : [];
    if (itemNeedsManual) needsManualConfirm = true;
    for (const f of itemFlags) flagSet.add(f);

    breakdown.push({
      fulfillmentRegion: region,
      platform: plat,
      ...(rawShares.length ? { platforms: rawShares } : {}),
      suggestedQty: qty,
      suggestedDate: item.suggestedDate,
      healthStatus: item.healthStatus,
      coverageDays: Number.isFinite(item.coverageDays) ? item.coverageDays : null,
      reason: item.reason,
      needsManualConfirm: itemNeedsManual,
      demandGateFlags: itemFlags,
      triggerWarehouses: triggers,
    });
  }

  const triggerWarehouses = [...warehouseSet];
  const autoDestWarehouse = triggerWarehouses.length === 1 ? triggerWarehouses[0]! : '';

  const remarkBits: string[] = [];
  if (parts.length) remarkBits.push(`区域: ${parts.join(', ')}`);
  remarkBits.push('库存共用，数量合并至主备货列');
  if (triggerWarehouses.length > 1) {
    remarkBits.push(`候选仓: ${triggerWarehouses.join('/')}`);
  } else if (triggerWarehouses.length === 1) {
    remarkBits.push(`触发仓: ${triggerWarehouses[0]}`);
  }
  if (needsManualConfirm) {
    const flagText = [...flagSet].map(formatDemandGateFlag).join('/');
    remarkBits.push(`需复核${flagText ? `(${flagText})` : ''}`);
  }

  const draft = emptyXunjieDraft({
    destWarehouse: autoDestWarehouse,
    expectedDeliveryDate: defaultExpectedDeliveryFromLeadDays(skuLeadTimeDays, baseDate),
    remark: remarkBits.join('；'),
  });

  const reason =
    items.length === 1
      ? first.reason
      : `按 SKU 聚合 ${items.length} 条区域建议（${parts.join('，')}）；${items
          .map((i) => i.reason)
          .slice(0, 2)
          .join(' | ')}`;

  return {
    skuId: first.skuId,
    skuCode: first.skuCode,
    suggestedQty: totalSuggestedQty,
    warehouseCode: autoDestWarehouse || null,
    fulfillmentRegion: regionSet.size === 1 ? [...regionSet][0]! : null,
    platform: null,
    suggestedDate: earliestDate,
    healthStatus: worstHealth,
    coverageDays: minCoverage,
    totalLeadDays: maxLeadDays,
    latestOrderDays: minLatestOrder,
    reason,
    draft,
    needsManualConfirm,
    demandGateFlags: [...flagSet],
    triggerWarehouses,
    channelBreakdown: breakdown,
  };
}
