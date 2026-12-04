import { planningRecentWindowEnd, shanghaiCalendarParts } from './planning-calendar.js';
import { loadDailySalesBySkuIdsInRange } from './sales-history-query.js';

export type CurrentMonthActualWindow = {
  fromDate: string;
  toDate: string;
  days: number;
};

function utcDateKey(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeRegion(value: string | null | undefined): string {
  const code = value?.trim().toUpperCase() ?? '';
  return code || 'ALL';
}

export function currentMonthActualWindow(asOf: Date): CurrentMonthActualWindow | null {
  const business = shanghaiCalendarParts(asOf);
  const cutoff = planningRecentWindowEnd(asOf);
  const cutoffYear = cutoff.getUTCFullYear();
  const cutoffMonth = cutoff.getUTCMonth() + 1;
  if (cutoffYear !== business.year || cutoffMonth !== business.month) return null;
  const days = cutoff.getUTCDate();
  return {
    fromDate: `${business.year}-${String(business.month).padStart(2, '0')}-01`,
    toDate: utcDateKey(cutoff),
    days,
  };
}

export function currentMonthActualDailyAvg(input: { qtySold: number; asOf: Date }): number | null {
  const window = currentMonthActualWindow(input.asOf);
  if (!window) return null;
  const qty = Number.isFinite(input.qtySold) && input.qtySold > 0 ? input.qtySold : 0;
  if (qty === 0) return 0;
  return Math.round((qty / window.days) * 100) / 100;
}

/** 上海业务日所在自然月，格式 YYYY-MM */
export function shanghaiYearMonthLabel(asOf: Date = new Date()): string {
  const { year, month } = shanghaiCalendarParts(asOf);
  return `${year}-${String(month).padStart(2, '0')}`;
}

const MONTH_LABEL = /^(\d{4})-(\d{2})$/;

/**
 * 已过绝对月的结算窗口。
 * 截止日已进入更晚的月：整月。截止日仍落在该月：1 日到截止日。当前月与未来月没有这个窗口。
 */
export function closedMonthActualWindow(
  monthLabel: string,
  asOf: Date,
): CurrentMonthActualWindow | null {
  const current = shanghaiYearMonthLabel(asOf);
  if (monthLabel >= current) return null;
  const match = MONTH_LABEL.exec(monthLabel);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const monthDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cutoff = planningRecentWindowEnd(asOf);
  const cutoffLabel = `${cutoff.getUTCFullYear()}-${String(cutoff.getUTCMonth() + 1).padStart(2, '0')}`;
  if (cutoffLabel < monthLabel) return null;
  const toDay = cutoffLabel === monthLabel ? Math.min(cutoff.getUTCDate(), monthDays) : monthDays;
  if (toDay < 1) return null;
  return {
    fromDate: `${monthLabel}-01`,
    toDate: `${monthLabel}-${String(toDay).padStart(2, '0')}`,
    days: toDay,
  };
}

/** 已过月实际日均：窗口内销量 ÷ 结算天数。当前月 / 未来月 → null。无销量 → 0。 */
export function closedMonthActualDailyAvg(input: {
  qtySold: number;
  monthLabel: string;
  asOf: Date;
}): number | null {
  const window = closedMonthActualWindow(input.monthLabel, input.asOf);
  if (!window) return null;
  const qty = Number.isFinite(input.qtySold) && input.qtySold > 0 ? input.qtySold : 0;
  if (qty === 0) return 0;
  return Math.round((qty / window.days) * 100) / 100;
}

/**
 * 明细「实际日均」：已过月用该月结算日均，当前自然月用本月累计，未来月 / 无销量 → null（页面 `-`、导出空）。
 */
export function detailActualDailyForMonth(input: {
  monthLabel: string;
  currentMonthActualDailyAvg: number | null | undefined;
  closedMonthActualDailyAvg?: number | null;
  asOf?: Date;
}): number | null {
  const asOf = input.asOf ?? new Date();
  const current = shanghaiYearMonthLabel(asOf);
  if (input.monthLabel > current) return null;
  const value =
    input.monthLabel < current ? input.closedMonthActualDailyAvg : input.currentMonthActualDailyAvg;
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

export function qtyForSalesRegion(
  points: Array<{ qtySold: number; salesRegion?: string | null }>,
  salesRegion: string,
): number {
  const target = normalizeRegion(salesRegion);
  let sum = 0;
  for (const point of points) {
    if (target !== 'ALL' && normalizeRegion(point.salesRegion) !== target) continue;
    sum += Number(point.qtySold) || 0;
  }
  return sum;
}

export function currentMonthActualIdentityKey(input: {
  skuId: string;
  platform: string;
  salesRegion?: string | null;
}): string {
  return `${input.skuId}::${input.platform}::${normalizeRegion(input.salesRegion)}`;
}

export function applyClosedMonthActual<
  T extends { skuId: string; platform: string; salesRegion?: string | null },
>(
  items: T[],
  values: Map<string, Record<string, number | null>>,
): Array<T & { closedMonthActualDailyAvg: Record<string, number | null> }> {
  return items.map((item) => ({
    ...item,
    closedMonthActualDailyAvg: values.get(currentMonthActualIdentityKey(item)) ?? {},
  }));
}

export function applyCurrentMonthActual<
  T extends { skuId: string; platform: string; salesRegion?: string | null },
>(
  items: T[],
  values: Map<string, number | null>,
): Array<T & { currentMonthActualDailyAvg: number | null }> {
  return items.map((item) => ({
    ...item,
    currentMonthActualDailyAvg: values.get(currentMonthActualIdentityKey(item)) ?? null,
  }));
}

export async function loadCurrentMonthActualByIdentity(input: {
  identities: Array<{ skuId: string; platform: string; salesRegion?: string | null }>;
  asOf?: Date;
}): Promise<Map<string, number | null>> {
  const asOf = input.asOf ?? new Date();
  const result = new Map<string, number | null>();
  const window = currentMonthActualWindow(asOf);
  const unique = new Map<string, { skuId: string; platform: string; salesRegion: string }>();

  for (const identity of input.identities) {
    const salesRegion = identity.salesRegion?.trim().toUpperCase() || 'ALL';
    const key = currentMonthActualIdentityKey({ ...identity, salesRegion });
    unique.set(key, { skuId: identity.skuId, platform: identity.platform, salesRegion });
    if (!window) result.set(key, null);
  }
  if (!window || unique.size === 0) return result;

  const skuIdsByPlatform = new Map<string, string[]>();
  for (const identity of unique.values()) {
    const list = skuIdsByPlatform.get(identity.platform) ?? [];
    if (!list.includes(identity.skuId)) list.push(identity.skuId);
    skuIdsByPlatform.set(identity.platform, list);
  }

  const pointsByPlatformSku = new Map<string, Array<{ qtySold: number; salesRegion?: string | null }>>();
  for (const [platform, skuIds] of skuIdsByPlatform) {
    const bySku = await loadDailySalesBySkuIdsInRange({
      skuIds,
      fromDate: window.fromDate,
      toDate: window.toDate,
      platform,
    });
    for (const [skuId, points] of bySku) {
      pointsByPlatformSku.set(`${platform}::${skuId}`, points);
    }
  }

  for (const [key, identity] of unique) {
    const points = pointsByPlatformSku.get(`${identity.platform}::${identity.skuId}`) ?? [];
    const qty = qtyForSalesRegion(points, identity.salesRegion);
    result.set(key, currentMonthActualDailyAvg({ qtySold: qty, asOf }));
  }
  return result;
}

/** 明细已过月实际日均。键为 SKU × 平台 × 区域，值为绝对月 → 日均。 */
export async function loadClosedMonthActualByIdentity(input: {
  identities: Array<{ skuId: string; platform: string; salesRegion?: string | null }>;
  monthLabels: string[];
  asOf?: Date;
}): Promise<Map<string, Record<string, number | null>>> {
  const asOf = input.asOf ?? new Date();
  const result = new Map<string, Record<string, number | null>>();
  const unique = new Map<string, { skuId: string; platform: string; salesRegion: string }>();
  const windows = new Map<string, CurrentMonthActualWindow>();

  for (const label of input.monthLabels) {
    const window = closedMonthActualWindow(label, asOf);
    if (window) windows.set(label, window);
  }

  for (const identity of input.identities) {
    const salesRegion = identity.salesRegion?.trim().toUpperCase() || 'ALL';
    const key = currentMonthActualIdentityKey({ ...identity, salesRegion });
    unique.set(key, { skuId: identity.skuId, platform: identity.platform, salesRegion });
    result.set(key, {});
  }
  if (windows.size === 0 || unique.size === 0) return result;

  let fromDate = '';
  let toDate = '';
  for (const window of windows.values()) {
    if (!fromDate || window.fromDate < fromDate) fromDate = window.fromDate;
    if (!toDate || window.toDate > toDate) toDate = window.toDate;
  }

  const skuIdsByPlatform = new Map<string, string[]>();
  for (const identity of unique.values()) {
    const list = skuIdsByPlatform.get(identity.platform) ?? [];
    if (!list.includes(identity.skuId)) list.push(identity.skuId);
    skuIdsByPlatform.set(identity.platform, list);
  }

  const pointsByPlatformSku = new Map<
    string,
    Array<{ qtySold: number; saleDate: string; salesRegion?: string | null }>
  >();
  for (const [platform, skuIds] of skuIdsByPlatform) {
    const bySku = await loadDailySalesBySkuIdsInRange({
      skuIds,
      fromDate,
      toDate,
      platform,
    });
    for (const [skuId, points] of bySku) {
      pointsByPlatformSku.set(`${platform}::${skuId}`, points);
    }
  }

  for (const [key, identity] of unique) {
    const points = pointsByPlatformSku.get(`${identity.platform}::${identity.skuId}`) ?? [];
    const byMonth: Record<string, number | null> = {};
    for (const [label, window] of windows) {
      const qty = qtyForSalesRegion(
        points.filter((point) => point.saleDate >= window.fromDate && point.saleDate <= window.toDate),
        identity.salesRegion,
      );
      byMonth[label] = closedMonthActualDailyAvg({ qtySold: qty, monthLabel: label, asOf });
    }
    result.set(key, byMonth);
  }
  return result;
}
