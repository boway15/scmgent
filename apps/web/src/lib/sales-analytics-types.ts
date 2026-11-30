/** Client mirror of packages/db `SalesAnalyticsCubePayload`. */

export type SalesAnalyticsCubeMeta = {
  generatedAt: string;
  dateStart: string | null;
  dateEnd: string | null;
  weekStart: string | null;
  weekEnd: string | null;
  recordCount: number;
  totalSales: number;
  sites: string[];
  depts: string[];
  categories: string[];
  platforms: string[];
  scopePending?: boolean;
  note?: string;
  /** 裁剪项目组之前的全量季节因子（比值，不是销量）。 */
  seasonality?: DashboardInheritedSeasonality;
  /** 当年 11 月到数据截止日的日销量，用于补未结束月份的周末和网一。 */
  openMonthDaily?: Array<{ date: string; qty: number }>;
};

/** 全量月度序列上的限幅季节因子，供权限内或筛选后的序列借用。 */
export type DashboardInheritedSeasonality = {
  sIdx: Record<number, number>;
  peakM: number;
  troughM: number;
  strength: number;
  monthsUsed: number;
};

export type SalesAnalyticsEntity = {
  s: string;
  b: string;
  c: string;
  p: string;
  v: number[];
  vw: number[];
};

export type SalesAnalyticsCubePayload = {
  meta: SalesAnalyticsCubeMeta;
  months: string[];
  weeks: string[];
  data: SalesAnalyticsEntity[];
};

export type SalesAnalyticsGranularity = 'month' | 'week';

export type SalesAnalyticsSelection = {
  s: Set<string>;
  b: Set<string>;
  c: Set<string>;
  p: Set<string>;
};

export type ForecastPoint = {
  ym: string;
  val: number;
};

export type ForecastModelType = 'trend' | 'seasonal' | 'avg' | 'naive';

export type LinearFit = {
  n: number;
  a: number;
  b: number;
  r2: number;
  my: number;
};

export type SeasonalParams = {
  sIdx: Record<number, number>;
  peakM: number;
  troughM: number;
  strength: number;
};

export type ChosenModel = {
  type: ForecastModelType;
  fit: LinearFit;
  params: Partial<SeasonalParams> & { W?: number; base?: number };
  last: number;
};
