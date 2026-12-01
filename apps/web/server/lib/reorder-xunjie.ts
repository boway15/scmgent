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

export type XunjieExportError = { skuCode: string; fields: string[] };

export function validateXunjieRow(
  skuCode: string,
  suggestedQty: number,
  draft: XunjieDraft,
): XunjieExportError | null {
  const fields: string[] = [];
  if (!skuCode.trim()) fields.push('备货SKU');
  if (!Number.isFinite(suggestedQty) || Math.round(suggestedQty) <= 0) fields.push('亚马逊备货数量*');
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
  const qty = (v: number | null) => (v == null || v === 0 ? '' : v);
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