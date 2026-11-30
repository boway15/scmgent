/** 迅捷 ERP 补货导入模板字段与校验 */

export const XUNJIE_PLATFORM_COLUMNS = [
  'amazonQty',
  'ebayQty',
  'wayfairQty',
  'walmartQty',
  'overstockQty',
  'shopifyQty',
  'manomanoQty',
] as const;

export type XunjiePlatformQtyKey = (typeof XUNJIE_PLATFORM_COLUMNS)[number];

export type XunjieDraft = {
  amazonQty: number | null;
  ebayQty: number | null;
  wayfairQty: number | null;
  walmartQty: number | null;
  overstockQty: number | null;
  shopifyQty: number | null;
  manomanoQty: number | null;
  destWarehouse: string;
  shipMethod: string;
  contractDate: string | null;
  sampleSealed: string;
  isFree: string;
  remark: string;
};

export const XUNJIE_EXPORT_HEADERS = [
  '备选sku',
  '亚马逊备货量',
  'ebay',
  'wayfair',
  'Walmart',
  'overstock',
  'Shopify',
  'manomano',
  '目的仓',
  '运输方式',
  '合同周期',
  '是否封样',
  '是否免费',
  '备注',
] as const;

const TEMPLATE_PLATFORM_KEYS: Record<string, XunjiePlatformQtyKey> = {
  amazon: 'amazonQty',
  amz: 'amazonQty',
  'amazon.com': 'amazonQty',
  亚马逊: 'amazonQty',
  ebay: 'ebayQty',
  wayfair: 'wayfairQty',
  walmart: 'walmartQty',
  overstock: 'overstockQty',
  shopify: 'shopifyQty',
  manomano: 'manomanoQty',
};

export function emptyXunjieDraft(overrides?: Partial<XunjieDraft>): XunjieDraft {
  return {
    amazonQty: null,
    ebayQty: null,
    wayfairQty: null,
    walmartQty: null,
    overstockQty: null,
    shopifyQty: null,
    manomanoQty: null,
    destWarehouse: '',
    shipMethod: '海运',
    contractDate: null,
    sampleSealed: '是',
    isFree: '否',
    remark: '',
    ...overrides,
  };
}

export function resolveXunjiePlatformKey(platform: string | null | undefined): {
  key: XunjiePlatformQtyKey;
  outsideTemplate: boolean;
  label: string;
} {
  const raw = (platform ?? '').trim();
  if (!raw) {
    return { key: 'amazonQty', outsideTemplate: false, label: '' };
  }
  const hit = TEMPLATE_PLATFORM_KEYS[raw.toLowerCase()];
  if (hit) return { key: hit, outsideTemplate: false, label: raw };
  return { key: 'amazonQty', outsideTemplate: true, label: raw };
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
  if (plat) bits.push(`平台:${plat} 已并入亚马逊列`);
  const extra = parts.extra?.trim();
  if (extra) bits.push(extra);
  return bits.join('; ');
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

  return emptyXunjieDraft({
    amazonQty: num(raw.amazonQty),
    ebayQty: num(raw.ebayQty),
    wayfairQty: num(raw.wayfairQty),
    walmartQty: num(raw.walmartQty),
    overstockQty: num(raw.overstockQty),
    shopifyQty: num(raw.shopifyQty),
    manomanoQty: num(raw.manomanoQty),
    destWarehouse: str(raw.destWarehouse, ''),
    shipMethod: str(raw.shipMethod, '海运') || '海运',
    contractDate:
      raw.contractDate == null || raw.contractDate === ''
        ? null
        : str(raw.contractDate, ''),
    sampleSealed: str(raw.sampleSealed, '是') || '是',
    isFree: str(raw.isFree, '否') || '否',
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
  root.xunjie = { ...current, ...patch };
  if (extras) Object.assign(root, extras);
  return root;
}

export type XunjieExportError = { skuCode: string; fields: string[] };

export function validateXunjieRow(
  skuCode: string,
  draft: XunjieDraft,
): XunjieExportError | null {
  const fields: string[] = [];
  if (!skuCode.trim()) fields.push('备选sku');
  if (!draft.destWarehouse.trim()) fields.push('目的仓');
  if (!draft.shipMethod.trim()) fields.push('运输方式');
  if (!draft.sampleSealed.trim()) fields.push('是否封样');
  if (!draft.isFree.trim()) fields.push('是否免费');
  const amazonOk = draft.amazonQty != null && draft.amazonQty > 0;
  const shopifyOk = draft.shopifyQty != null && draft.shopifyQty > 0;
  if (!amazonOk && !shopifyOk) fields.push('亚马逊备货量或Shopify');
  return fields.length ? { skuCode: skuCode || '—', fields } : null;
}

export function xunjieDraftToExportRow(skuCode: string, draft: XunjieDraft): (string | number)[] {
  const qty = (v: number | null) => (v == null || v === 0 ? '' : v);
  return [
    skuCode,
    qty(draft.amazonQty),
    qty(draft.ebayQty),
    qty(draft.wayfairQty),
    qty(draft.walmartQty),
    qty(draft.overstockQty),
    qty(draft.shopifyQty),
    qty(draft.manomanoQty),
    draft.destWarehouse,
    draft.shipMethod || '海运',
    draft.contractDate ?? '',
    draft.sampleSealed || '是',
    draft.isFree || '否',
    draft.remark,
  ];
}
