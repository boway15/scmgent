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
 * 已过月展示该月结算日均；当前自然月展示本月累计；未来月、无销量 → null（页面 `-`）。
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
