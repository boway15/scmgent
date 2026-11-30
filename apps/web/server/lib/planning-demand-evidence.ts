export type PlanningDemandEvidence = {
  recentAvgDaily7: number | null;
  recentAvgDaily14: number | null;
  recentAvgDaily30: number | null;
  recentDailySeries: Array<{ date: string; qty: number }>;
  planningDemandSeries: Array<{ date: string; qty: number }>;
  recentWmape?: number | null;
};

function addDaysIso(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00.000Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function roundAvg(value: number): number {
  return Number(value.toFixed(4));
}

function windowAvg(
  byDate: Map<string, number>,
  today: string,
  windowDays: number,
): number | null {
  const start = addDaysIso(today, -(windowDays - 1));
  let total = 0;
  let hasRow = false;
  for (const [date, qty] of byDate) {
    if (date < start || date > today) continue;
    hasRow = true;
    total += qty;
  }
  if (!hasRow) return null;
  return roundAvg(total / windowDays);
}

function buildDailySeries(
  byDate: Map<string, number>,
  today: string,
  days: number,
): Array<{ date: string; qty: number }> {
  const series: Array<{ date: string; qty: number }> = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = addDaysIso(today, -offset);
    series.push({ date, qty: byDate.get(date) ?? 0 });
  }
  return series;
}

function buildPlanningSeries(
  today: string,
  planningAvgDaily: number,
  horizonDays: number,
): Array<{ date: string; qty: number }> {
  const series: Array<{ date: string; qty: number }> = [];
  for (let offset = 0; offset < horizonDays; offset += 1) {
    series.push({ date: addDaysIso(today, offset), qty: planningAvgDaily });
  }
  return series;
}

/** 从日销与规划日均生成规划页需求证据（纯函数，不读库）。 */
export function buildDemandEvidence(input: {
  today: string;
  salesRows: Array<{ saleDate: string; qtySold: number }>;
  planningAvgDaily: number;
  planningHorizonDays?: number;
  recentSeriesDays?: number;
  recentWmape?: number | null;
}): PlanningDemandEvidence {
  const planningHorizonDays = input.planningHorizonDays ?? 14;
  const recentSeriesDays = input.recentSeriesDays ?? 30;
  const byDate = new Map<string, number>();
  for (const row of input.salesRows) {
    const date = String(row.saleDate).slice(0, 10);
    byDate.set(date, (byDate.get(date) ?? 0) + Number(row.qtySold || 0));
  }

  return {
    recentAvgDaily7: windowAvg(byDate, input.today, 7),
    recentAvgDaily14: windowAvg(byDate, input.today, 14),
    recentAvgDaily30: windowAvg(byDate, input.today, 30),
    recentDailySeries: buildDailySeries(byDate, input.today, recentSeriesDays),
    planningDemandSeries: buildPlanningSeries(
      input.today,
      input.planningAvgDaily,
      planningHorizonDays,
    ),
    ...(input.recentWmape !== undefined ? { recentWmape: input.recentWmape } : {}),
  };
}
