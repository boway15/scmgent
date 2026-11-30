/** 明细表「实际日均」展示：与 server forecast-detail-actual-daily 口径对齐 */

function shanghaiYearMonthLabel(asOf: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(asOf);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}`;
}

/**
 * 仅当前自然月展示本月实际日均；未来月、无窗口、无销量 → null（页面 `-`）。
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
