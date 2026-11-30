/** 明细长表分页：按「身份 × 预测月」扁平序号切页 */

export type ForecastDetailPageWindow = {
  /** 明细总行数 = 身份数 × 月数 */
  total: number;
  identityOffset: number;
  identityLimit: number;
  /** 本页第一条所属身份的起始月下标（含） */
  firstIdentityMonthStart: number;
  /** 本页最后一条所属身份的结束月下标（不含） */
  lastIdentityMonthEnd: number;
};

export function paginateForecastDetailWindow(input: {
  identityCount: number;
  monthCount: number;
  page: number;
  pageSize: number;
}): ForecastDetailPageWindow {
  const identityCount = Math.max(0, Math.floor(input.identityCount));
  const monthCount = Math.max(0, Math.floor(input.monthCount));
  const pageSize = Math.max(1, Math.floor(input.pageSize));
  const page = Math.max(1, Math.floor(input.page));
  const total = identityCount * monthCount;
  const offset = (page - 1) * pageSize;

  if (total === 0 || monthCount === 0 || offset >= total) {
    return {
      total,
      identityOffset: 0,
      identityLimit: 0,
      firstIdentityMonthStart: 0,
      lastIdentityMonthEnd: 0,
    };
  }

  const end = Math.min(total, offset + pageSize);
  const identityOffset = Math.floor(offset / monthCount);
  const firstIdentityMonthStart = offset % monthCount;
  const lastIdentityIndex = Math.floor((end - 1) / monthCount);
  const lastIdentityMonthEnd = ((end - 1) % monthCount) + 1;

  return {
    total,
    identityOffset,
    identityLimit: lastIdentityIndex - identityOffset + 1,
    firstIdentityMonthStart,
    lastIdentityMonthEnd,
  };
}

/** 按明细窗口裁剪各身份的 months（身份顺序须与窗口一致） */
export function sliceHorizonItemsForDetailPage<T extends { months: unknown[] }>(
  items: T[],
  window: Pick<ForecastDetailPageWindow, 'firstIdentityMonthStart' | 'lastIdentityMonthEnd'>,
): T[] {
  if (items.length === 0) return items;
  return items
    .map((item, index) => {
      const start = index === 0 ? window.firstIdentityMonthStart : 0;
      const endExclusive =
        index === items.length - 1 ? window.lastIdentityMonthEnd : item.months.length;
      return {
        ...item,
        months: item.months.slice(start, endExclusive),
      };
    })
    .filter((item) => item.months.length > 0);
}
