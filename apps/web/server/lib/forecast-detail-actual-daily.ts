import { planningRecentWindowEnd, shanghaiCalendarParts } from './planning-calendar.js';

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