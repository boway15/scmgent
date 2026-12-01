import { addIsoWeeks, isIsoWeekPeriod, isoWeekKeyFromUtcDate, shanghaiCalendarParts } from './planning-calendar.js';

export type PlanningDemandFlag =
  | 'pilot_hit'
  | 'fallback_forecast'
  | 'no_share'
  | 'cross_spu_excluded'
  | 'demand_missing_fallback_forecast';

export type PlanningDemandResult = {
  demandMap: Map<string, number>;
  championMap: Map<string, number>;
  source: 'demand_plan' | 'forecast';
  flags: PlanningDemandFlag[];
  fallbackDaily: number;
};

type DemandRow = {
  period: string;
  systemDailyAvg: number;
  manualDailyAvg: number | null;
};

type ChampionRow = {
  period: string;
  daily: number;
};

type ResolvePlanningDemandInput = {
  pilotEnabled: boolean;
  adoptionSource: 'forecast' | 'demand_plan';
  excludedSpu: boolean;
  hasShare: boolean;
  demandRows: DemandRow[]; // period 可为 YYYY-Www
  championWarehouseRows: ChampionRow[];
  stationForecastMap: Map<string, number>;
  /** 网络级（ALL）规划：直接使用全站预测，不按仓拆分也不标 no_share */
  networkScope?: boolean;
  /** 规划日均窗口的锚点。缺省为当前时间，按上海日历取当前月或 ISO 周。 */
  asOf?: Date;
};

/** 规划日均窗口：当前周期 + 其后 5 个周期。 */
export const PLANNING_AVG_WINDOW_PERIODS = 6;

export function effectiveDemandDaily(
  systemDailyAvg: number,
  manualDailyAvg: number | null,
): number {
  return manualDailyAvg ?? systemDailyAvg;
}

export function monthMapFromRows(rows: DemandRow[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(row.period, effectiveDemandDaily(row.systemDailyAvg, row.manualDailyAvg));
  }
  return map;
}

function championMapFromRows(rows: ChampionRow[]): Map<string, number> {
  return new Map(rows.map((row) => [row.period, row.daily]));
}

/** 全网看板曲线：已采纳需求计划优先，否则保持已发布预测。 */
export function networkConsensusForecastRecord(input: {
  source: 'demand_plan' | 'forecast';
  demandMap: Map<string, number>;
  published: Record<string, number> | null;
}): Record<string, number> | null {
  if (input.source !== 'demand_plan') return input.published;
  const record: Record<string, number> = {};
  for (const [key, value] of input.demandMap) {
    if (Number.isFinite(value) && value > 0) record[key] = value;
  }
  return Object.keys(record).length ? record : input.published;
}

/** 分仓健康度：已采纳需求计划已是该仓曲线，不再按销售占比缩放预测。 */
export function warehouseConsensusForecastMap(input: {
  source: 'demand_plan' | 'forecast' | null | undefined;
  demandMap: Map<string, number> | null | undefined;
  shareScaledForecast: Map<string, number>;
}): Map<string, number> {
  if (input.source === 'demand_plan' && input.demandMap && input.demandMap.size > 0) {
    return input.demandMap;
  }
  return input.shareScaledForecast;
}

/** 按周期 key 排序后，最近 3 个正值的均值；没有正值时为 0。预测期结束后的可售天数兜底仍用这个，不用于规划日均。 */
export function meanOfLastThreePositive(map: Map<string, number>): number {
  const positives = [...map.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, value]) => value)
    .filter((value) => value > 0);
  if (positives.length === 0) {
    return 0;
  }
  const lastThree = positives.slice(-3);
  return lastThree.reduce((sum, value) => sum + value, 0) / lastThree.length;
}

function shiftMonthKey(year: number, month: number, offset: number): string {
  const date = new Date(Date.UTC(year, month - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function curveUsesIsoWeeks(map: Map<string, number>): boolean {
  for (const key of map.keys()) {
    if (isIsoWeekPeriod(key)) return true;
    if (/^\d{4}-\d{2}$/.test(key)) return false;
  }
  return false;
}

function windowPeriodKeys(map: Map<string, number>, asOf: Date, windowSize: number): string[] {
  if (curveUsesIsoWeeks(map)) {
    const { year, month, day } = shanghaiCalendarParts(asOf);
    const start = isoWeekKeyFromUtcDate(new Date(Date.UTC(year, month - 1, day)));
    return Array.from({ length: windowSize }, (_, offset) => addIsoWeeks(start, offset));
  }
  const { year, month } = shanghaiCalendarParts(asOf);
  return Array.from({ length: windowSize }, (_, offset) => shiftMonthKey(year, month, offset));
}

/**
 * 规划日均：当前周期起连续 windowSize 个周期的算术平均。
 * 窗口里有键的周期都计入，含 0；没有键的周期不补 0。一个都没有时为 0。
 */
export function meanOfCurrentWindow(
  map: Map<string, number>,
  asOf: Date = new Date(),
  windowSize = PLANNING_AVG_WINDOW_PERIODS,
): number {
  if (windowSize <= 0 || map.size === 0) return 0;
  let sum = 0;
  let count = 0;
  for (const key of windowPeriodKeys(map, asOf, windowSize)) {
    if (!map.has(key)) continue;
    const value = map.get(key) ?? 0;
    if (!Number.isFinite(value)) continue;
    sum += value;
    count += 1;
  }
  if (count === 0) return 0;
  return sum / count;
}

/** 预测口径：物理仓按销售占比拆全站预测；无占比回退全站并标 no_share */
function forecastFallback(
  input: ResolvePlanningDemandInput,
  flags: PlanningDemandFlag[],
): PlanningDemandResult {
  const championMap = championMapFromRows(input.championWarehouseRows);
  const useWarehouseShare = !input.networkScope && input.hasShare;
  const demandMap = useWarehouseShare ? championMap : input.stationForecastMap;
  const outFlags = [...flags];
  if (!input.networkScope && !input.hasShare && !outFlags.includes('no_share')) {
    outFlags.push('no_share');
  }
  return {
    demandMap,
    championMap,
    source: 'forecast',
    flags: outFlags,
    fallbackDaily: meanOfCurrentWindow(demandMap, input.asOf),
  };
}

export function resolvePlanningDemandFromInputs(
  input: ResolvePlanningDemandInput,
): PlanningDemandResult {
  if (input.excludedSpu) {
    return forecastFallback(input, ['cross_spu_excluded']);
  }
  if (!input.pilotEnabled) {
    return forecastFallback(input, []);
  }
  if (input.adoptionSource !== 'demand_plan') {
    return forecastFallback(input, []);
  }
  if (input.demandRows.length === 0) {
    const flags: PlanningDemandFlag[] = ['demand_missing_fallback_forecast'];
    if (!input.hasShare) flags.push('no_share');
    return forecastFallback(input, flags);
  }

  const demandMap = monthMapFromRows(input.demandRows);
  const flags: PlanningDemandFlag[] = ['pilot_hit'];
  if (!input.hasShare) flags.push('no_share');
  return {
    demandMap,
    championMap: input.hasShare
      ? championMapFromRows(input.championWarehouseRows)
      : new Map<string, number>(),
    source: 'demand_plan',
    flags,
    fallbackDaily: meanOfCurrentWindow(demandMap, input.asOf),
  };
}