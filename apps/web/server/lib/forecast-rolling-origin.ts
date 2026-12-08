/**
 * 多起点走步回测汇总：每个起点各自按月算、再对月份算术平均；跨起点每个起点一票。
 */

export const ROLLING_ORIGIN_MAIN_TIERS = ['T1', 'T2', 'T3', 'T3P', 'T4A'] as const;
export const ROLLING_ORIGIN_TIERS = ['T1', 'T2', 'T3', 'T3P', 'T4A', 'T4B', 'T99'] as const;
export const ROLLING_ORIGIN_MAIN_GROUP = 'MAIN';
/** 差异小于 0.01 个百分点视为持平 */
export const ROLLING_ORIGIN_TIE_EPSILON = 0.0001;

export type RollingOriginGroup = typeof ROLLING_ORIGIN_MAIN_GROUP | (typeof ROLLING_ORIGIN_TIERS)[number];

export const ROLLING_ORIGIN_GROUPS: RollingOriginGroup[] = [
  ROLLING_ORIGIN_MAIN_GROUP,
  ...ROLLING_ORIGIN_TIERS,
];

export type RollingOriginRow = {
  /** YYYY-MM */
  monthKey: string;
  tier: string;
  forecast: number;
  actual: number;
  recent30: number | null;
  recent90: number | null;
  p10: number | null;
  p90: number | null;
};

export type RollingGroupStats = {
  /** 实际>0 且预测>0 */
  rows: number;
  actualVolume: number;
  months: number;
  monthlyWmape: number | null;
  monthlyMape: number | null;
  naiveRecent30Wmape: number | null;
  naiveRecent90Wmape: number | null;
  /** 实际落在 [P10, P90] 的行占比，名义值约 0.8 */
  intervalCoverage: number | null;
  /** 实际 > P90 的行占比，名义值约 0.1 */
  aboveP90Rate: number | null;
  /** 实际>0 且预测=0 */
  missRows: number;
  missVolume: number;
};

export type RollingOriginSummary = {
  origin: string;
  versionName: string;
  months: string[];
  groups: Record<RollingOriginGroup, RollingGroupStats>;
};

export type RollingAggregateStats = {
  origins: number;
  meanMonthlyWmape: number | null;
  minMonthlyWmape: number | null;
  maxMonthlyWmape: number | null;
  meanMonthlyMape: number | null;
  meanNaiveRecent30Wmape: number | null;
  meanIntervalCoverage: number | null;
  meanAboveP90Rate: number | null;
};

export type RollingComparisonRow = {
  origin: string;
  baseWmape: number | null;
  candidateWmape: number | null;
  deltaWmape: number | null;
  baseMape: number | null;
  candidateMape: number | null;
  deltaAbsMape: number | null;
};

export type RollingComparison = {
  group: RollingOriginGroup;
  rows: RollingComparisonRow[];
  comparedOrigins: number;
  improvedWmapeOrigins: number;
  improvedAbsMapeOrigins: number;
};

function groupMatches(group: RollingOriginGroup, tier: string): boolean {
  if (group === ROLLING_ORIGIN_MAIN_GROUP) {
    return (ROLLING_ORIGIN_MAIN_TIERS as readonly string[]).includes(tier);
  }
  return tier === group;
}

function mean(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (!valid.length) return null;
  return valid.reduce((sum, v) => sum + v, 0) / valid.length;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

function monthlyAverage(
  rows: RollingOriginRow[],
  metric: (monthRows: RollingOriginRow[]) => number | null,
): { value: number | null; months: number } {
  const byMonth = new Map<string, RollingOriginRow[]>();
  for (const row of rows) {
    const list = byMonth.get(row.monthKey) ?? [];
    list.push(row);
    byMonth.set(row.monthKey, list);
  }
  const values = [...byMonth.values()].map(metric).filter((v): v is number => v != null);
  return { value: mean(values), months: values.length };
}

function wmapeOf(rows: RollingOriginRow[], predict: (row: RollingOriginRow) => number): number | null {
  let absError = 0;
  let actual = 0;
  for (const row of rows) {
    absError += Math.abs(predict(row) - row.actual);
    actual += row.actual;
  }
  return ratio(absError, actual);
}

function signedMapeOf(rows: RollingOriginRow[]): number | null {
  let error = 0;
  let actual = 0;
  for (const row of rows) {
    error += row.forecast - row.actual;
    actual += row.actual;
  }
  return ratio(error, actual);
}

export function summarizeRollingGroup(
  allRows: RollingOriginRow[],
  group: RollingOriginGroup,
): RollingGroupStats {
  const groupRows = allRows.filter((row) => groupMatches(group, row.tier));
  const scored = groupRows.filter((row) => row.actual > 0 && row.forecast > 0);
  const misses = groupRows.filter((row) => row.actual > 0 && row.forecast <= 0);

  const wmape = monthlyAverage(scored, (rows) => wmapeOf(rows, (row) => row.forecast));
  const mape = monthlyAverage(scored, signedMapeOf);
  const naive30 = monthlyAverage(scored, (rows) => wmapeOf(rows, (row) => row.recent30 ?? 0));
  const naive90 = monthlyAverage(scored, (rows) => wmapeOf(rows, (row) => row.recent90 ?? 0));

  const withInterval = scored.filter((row) => row.p10 != null && row.p90 != null);
  const covered = withInterval.filter((row) => row.actual >= row.p10! && row.actual <= row.p90!).length;
  const above = withInterval.filter((row) => row.actual > row.p90!).length;

  return {
    rows: scored.length,
    actualVolume: scored.reduce((sum, row) => sum + row.actual, 0),
    months: wmape.months,
    monthlyWmape: wmape.value,
    monthlyMape: mape.value,
    naiveRecent30Wmape: naive30.value,
    naiveRecent90Wmape: naive90.value,
    intervalCoverage: ratio(covered, withInterval.length),
    aboveP90Rate: ratio(above, withInterval.length),
    missRows: misses.length,
    missVolume: misses.reduce((sum, row) => sum + row.actual, 0),
  };
}

export function summarizeRollingOrigin(input: {
  origin: string;
  versionName: string;
  rows: RollingOriginRow[];
}): RollingOriginSummary {
  const groups = {} as Record<RollingOriginGroup, RollingGroupStats>;
  for (const group of ROLLING_ORIGIN_GROUPS) {
    groups[group] = summarizeRollingGroup(input.rows, group);
  }
  return {
    origin: input.origin,
    versionName: input.versionName,
    months: [...new Set(input.rows.map((row) => row.monthKey))].sort(),
    groups,
  };
}

export function aggregateRollingOrigins(
  summaries: RollingOriginSummary[],
  group: RollingOriginGroup,
): RollingAggregateStats {
  const stats = summaries.map((s) => s.groups[group]).filter((g) => g.rows > 0);
  const wmapes = stats.map((g) => g.monthlyWmape).filter((v): v is number => v != null);
  return {
    origins: stats.length,
    meanMonthlyWmape: mean(wmapes),
    minMonthlyWmape: wmapes.length ? Math.min(...wmapes) : null,
    maxMonthlyWmape: wmapes.length ? Math.max(...wmapes) : null,
    meanMonthlyMape: mean(stats.map((g) => g.monthlyMape)),
    meanNaiveRecent30Wmape: mean(stats.map((g) => g.naiveRecent30Wmape)),
    meanIntervalCoverage: mean(stats.map((g) => g.intervalCoverage)),
    meanAboveP90Rate: mean(stats.map((g) => g.aboveP90Rate)),
  };
}

export function compareRollingOrigins(
  base: RollingOriginSummary[],
  candidate: RollingOriginSummary[],
  group: RollingOriginGroup,
): RollingComparison {
  const candidateByOrigin = new Map(candidate.map((s) => [s.origin, s]));
  const rows: RollingComparisonRow[] = [];
  for (const b of base) {
    const c = candidateByOrigin.get(b.origin);
    if (!c) continue;
    const bs = b.groups[group];
    const cs = c.groups[group];
    const deltaWmape =
      bs.monthlyWmape != null && cs.monthlyWmape != null ? cs.monthlyWmape - bs.monthlyWmape : null;
    const deltaAbsMape =
      bs.monthlyMape != null && cs.monthlyMape != null
        ? Math.abs(cs.monthlyMape) - Math.abs(bs.monthlyMape)
        : null;
    rows.push({
      origin: b.origin,
      baseWmape: bs.monthlyWmape,
      candidateWmape: cs.monthlyWmape,
      deltaWmape,
      baseMape: bs.monthlyMape,
      candidateMape: cs.monthlyMape,
      deltaAbsMape,
    });
  }
  const compared = rows.filter((row) => row.deltaWmape != null);
  return {
    group,
    rows,
    comparedOrigins: compared.length,
    improvedWmapeOrigins: compared.filter((row) => row.deltaWmape! < -ROLLING_ORIGIN_TIE_EPSILON).length,
    improvedAbsMapeOrigins: rows.filter(
      (row) => row.deltaAbsMape != null && row.deltaAbsMape < -ROLLING_ORIGIN_TIE_EPSILON,
    ).length,
  };
}

/** 销量数据最后一天所在月若未结束，则退回上一个月 */
export function lastCompleteMonth(maxSaleDate: string): string {
  const [y, m, d] = maxSaleDate.slice(0, 10).split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  if (d === daysInMonth) return `${y}-${String(m).padStart(2, '0')}`;
  const prev = new Date(Date.UTC(y!, m! - 2, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthlyOrigins(from: string, to: string): string[] {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  const origins: string[] = [];
  let y = fy!;
  let m = fm!;
  while (y < ty! || (y === ty! && m <= tm!)) {
    origins.push(`${y}-${String(m).padStart(2, '0')}-01`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return origins;
}

export function rollingOriginVersionName(origin: string, label: string): string {
  return `wf-ro-${origin.slice(0, 7)}-${label}`;
}
