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
      raw.contractDate == null || raw.contractDate === '' ? null : str(raw.contractDate, ''),
    sampleSealed: str(raw.sampleSealed, '是') || '是',
    isFree: str(raw.isFree, '否') || '否',
    remark: str(raw.remark, ''),
  });
}
