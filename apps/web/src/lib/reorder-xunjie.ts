export type XunjieDraft = {
  ebayQty: number | null;
  wayfairQty: number | null;
  walmartQty: number | null;
  overstockQty: number | null;
  shopifyQty: number | null;
  manomanoQty: number | null;
  destWarehouse: string;
  shipMethod: string;
  expectedDeliveryDate: string | null;
  sampleSealed: string;
  isFree: string;
  remark: string;
};

export const YES_NO_OPTIONS = ['是', '否'] as const;

export const XUNJIE_PLATFORM_COLUMNS = [
  'ebayQty',
  'wayfairQty',
  'walmartQty',
  'overstockQty',
  'shopifyQty',
  'manomanoQty',
] as const;

const DEMAND_GATE_FLAG_LABELS: Record<string, string> = {
  wmape_fail: '预测误差超标',
  reconstruct_cap_hit: '缺货还原触及封顶',
  missing_segment: '缺少画像分层',
  heavy_stockout: '近90天重度缺货',
};

export function formatDemandGateFlags(flags: unknown): string {
  if (!Array.isArray(flags) || !flags.length) return '需求门控建议人工复核';
  return flags
    .filter((f): f is string => typeof f === 'string')
    .map((f) => DEMAND_GATE_FLAG_LABELS[f] ?? f)
    .join('、');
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

function shanghaiTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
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
  const base = (baseDate?.trim() || shanghaiTodayIso()).slice(0, 10);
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

export function parseExpectedDeliveryDate(value: unknown): string | null {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})/);
  if (!match) return raw;
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

/** 展示与导出用 YYYY/MM/DD。 */
export function formatExpectedDeliveryDate(value: string | null | undefined): string {
  if (!value) return '';
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    const parsed = parseExpectedDeliveryDate(value);
    if (parsed?.match(/^\d{4}-\d{2}-\d{2}$/)) {
      return formatExpectedDeliveryDate(parsed);
    }
    return value;
  }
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

/** 备注为空时，用备货原因、区域、平台补齐。 */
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

export function totalDraftQty(draft: {
  suggestedQty: string;
  ebayQty: string;
  wayfairQty: string;
  walmartQty: string;
  overstockQty: string;
  shopifyQty: string;
  manomanoQty: string;
}): number {
  const parse = (s: string) => {
    const n = Number(s.trim());
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  };
  return (
    parse(draft.suggestedQty) +
    parse(draft.ebayQty) +
    parse(draft.wayfairQty) +
    parse(draft.walmartQty) +
    parse(draft.overstockQty) +
    parse(draft.shopifyQty) +
    parse(draft.manomanoQty)
  );
}
