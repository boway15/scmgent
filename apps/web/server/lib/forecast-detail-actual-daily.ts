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

/**
 * 明细「实际日均」按绝对月展示：仅当前自然月有值；未来月 / 无销量 / 无窗口 → null（页面 `-`、导出空）。
 */
export function detailActualDailyForMonth(input: {
  monthLabel: string;
  currentMonthActualDailyAvg: number | null | undefined;
  asOf?: Date;
}): number | null {
  const asOf = input.asOf ?? new Date();
  if (input.monthLabel !== shanghaiYearMonthLabel(asOf)) return null;
  const value = input.currentMonthActualDailyAvg;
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
