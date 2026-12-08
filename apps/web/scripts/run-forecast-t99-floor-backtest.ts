/**
 * 离线回测：只改 T99 地板，不动 T1–T4B。不写预测表。
 * 同时报有销口径和含 0 实销口径。
 *
 * Usage: pnpm --filter @scm/web exec tsx scripts/run-forecast-t99-floor-backtest.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import { resolveT99SystemFloorDaily } from '../server/lib/forecast-demand.js';

const ROOT = resolve(import.meta.dirname, '../../..');
config({ path: resolve(ROOT, '.env') });

type Row = {
  tier: string;
  month: number;
  forecast: number;
  actual: number;
  r30: number;
  r90: number;
  d3: number;
};

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Array<Record<string, unknown>> }).rows;
  }
  return [];
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function round4(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 10000) / 10000;
}

function summarize(rows: Array<{ forecast: number; actual: number }>): {
  n: number;
  wmape: number | null;
  bias: number | null;
} {
  let abs = 0;
  let forecast = 0;
  let actual = 0;
  for (const row of rows) {
    abs += Math.abs(row.forecast - row.actual);
    forecast += row.forecast;
    actual += row.actual;
  }
  if (actual <= 0) return { n: rows.length, wmape: null, bias: null };
  return {
    n: rows.length,
    wmape: Math.round((abs / actual) * 10000) / 100,
    bias: Math.round(((forecast - actual) / actual) * 10000) / 100,
  };
}

function currentFloor(row: Row): number {
  return resolveT99SystemFloorDaily({
    recent30DailyAvg: row.r30,
    recent90DailyAvg: row.r90,
    d3DailyAvg: row.d3,
    horizonIndex: row.month - 6,
  }).daily;
}

/** 近 30 天为 0、近 90 天仍有量时，用近 90 天的一小部分，不再直接归零。 */
function r90Fallback(row: Row, nearFactor: number, farFactor: number): number {
  if (row.r30 > 0) return currentFloor(row);
  if (!(row.r90 > 0)) return 0;
  const k = row.month - 6;
  return round4(row.r90 * (k < 3 ? nearFactor : farFactor));
}

/** 有近 30 天时取消远月 0.72 折扣，仍用 max(r30,r90,d3)。 */
function noFarCut(row: Row): number {
  if (!(row.r30 > 0)) return 0;
  return round4(Math.max(row.r30, row.r90, row.d3));
}

type Spec = { id: string; label: string; next: (row: Row) => number };

const SPECS: Spec[] = [
  { id: 'replay', label: '0. 复现现有地板', next: currentFloor },
  { id: 'r90_035', label: '1. 近30天为0时，近90天×0.35（远月×0.25）', next: (row) => r90Fallback(row, 0.35, 0.25) },
  { id: 'r90_050', label: '2. 近30天为0时，近90天×0.50（远月×0.35）', next: (row) => r90Fallback(row, 0.5, 0.35) },
  { id: 'r90_070', label: '3. 近30天为0时，近90天×0.70（远月×0.50）', next: (row) => r90Fallback(row, 0.7, 0.5) },
  { id: 'nofar', label: '4. 有近30天时取消远月折扣', next: noFarCut },
  {
    id: 'both_mild',
    label: '5. 取消远月折扣，且近30天为0时用近90天×0.35',
    next: (row) => (row.r30 > 0 ? noFarCut(row) : r90Fallback(row, 0.35, 0.25)),
  },
  {
    id: 'both_mid',
    label: '6. 取消远月折扣，且近30天为0时用近90天×0.50',
    next: (row) => (row.r30 > 0 ? noFarCut(row) : r90Fallback(row, 0.5, 0.35)),
  },
];

async function main() {
  console.log('加载 V4.2-R2 全量准确率行…');
  const result = await db.execute(sql`
    SELECT f.profile_segment AS tier,
           a.month,
           a.forecast_daily_avg::float AS forecast_daily,
           a.actual_daily_avg::float AS actual_daily,
           coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'recent30DailyAvg'), '')::float, 0) AS r30,
           coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'recent90DailyAvg'), '')::float, 0) AS r90,
           coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'd3'), '')::float, 0) AS d3
    FROM forecast_accuracy_monthly a
    JOIN sales_forecast_versions v ON v.id = a.version_id
    JOIN sales_forecast_monthly f
      ON f.version_id = a.version_id
     AND f.sku_id = a.sku_id
     AND f.station = a.station
     AND f.sales_region = a.sales_region
     AND f.platform = a.platform
     AND f.forecast_year = a.forecast_year
     AND f.month = a.month
    JOIN skus s ON s.id = a.sku_id
    WHERE v.version_name = 'wf-cmp-2026-06-v42-r2'
      AND a.forecast_year = 2026
      AND a.month BETWEEN 6 AND 11
      AND s.sku_kind IN ('standard', 'legacy')
  `);

  const rows: Row[] = rowsOf(result).map((row) => ({
    tier: String(row.tier ?? ''),
    month: num(row.month),
    forecast: num(row.forecast_daily),
    actual: num(row.actual_daily),
    r30: num(row.r30),
    r90: num(row.r90),
    d3: num(row.d3),
  }));

  const t99 = rows.filter((row) => row.tier === 'T99');
  const pos = (list: Row[]) => list.filter((row) => row.actual > 0);
  const baseT99Pos = summarize(pos(t99).map((row) => ({ forecast: row.forecast, actual: row.actual })));
  const baseT99All = summarize(t99.map((row) => ({ forecast: row.forecast, actual: row.actual })));
  const baseGrandPos = summarize(pos(rows).map((row) => ({ forecast: row.forecast, actual: row.actual })));
  const baseGrandAll = summarize(rows.map((row) => ({ forecast: row.forecast, actual: row.actual })));

  const bucket = (label: string, list: Row[]) => {
    const s = summarize(list.map((row) => ({ forecast: row.forecast, actual: row.actual })));
    console.log(`  ${label}\trows=${s.n}\tWMAPE=${s.wmape ?? '—'}%\tbias=${s.bias ?? '—'}%`);
  };
  console.log(`全量 ${rows.length}，T99 ${t99.length}`);
  console.log(
    `基线 T99有销 ${baseT99Pos.wmape}%/${baseT99Pos.bias}% | T99含0 ${baseT99All.wmape}%/${baseT99All.bias}% | 全库有销 ${baseGrandPos.wmape}%/${baseGrandPos.bias}% | 全库含0 ${baseGrandAll.wmape}%/${baseGrandAll.bias}%`,
  );
  console.log('T99 现况：');
  bucket('近30天有销且后来有实销', pos(t99).filter((row) => row.r30 > 0));
  bucket('仅近90天有销且后来有实销', pos(t99).filter((row) => row.r30 <= 0 && row.r90 > 0));
  bucket('近30/90都没有且后来有实销', pos(t99).filter((row) => row.r30 <= 0 && row.r90 <= 0));
  bucket('近30天有销但后来断销', t99.filter((row) => row.actual <= 0 && row.r30 > 0));

  for (const spec of SPECS) {
    let maxDiff = 0;
    const nextOf = new Map<Row, number>();
    for (const row of rows) {
      if (row.tier !== 'T99') {
        nextOf.set(row, row.forecast);
        continue;
      }
      const next = spec.next(row);
      nextOf.set(row, next);
      if (spec.id === 'replay') maxDiff = Math.max(maxDiff, Math.abs(next - row.forecast));
    }
    const scored = (list: Row[]) =>
      summarize(list.map((row) => ({ forecast: nextOf.get(row) ?? row.forecast, actual: row.actual })));
    const t99Pos = scored(pos(t99));
    const t99All = scored(t99);
    const grandPos = scored(pos(rows));
    const grandAll = scored(rows);
    const dGrand = grandPos.wmape != null && baseGrandPos.wmape != null ? (grandPos.wmape - baseGrandPos.wmape).toFixed(2) : '—';
    console.log(`\n[${spec.label}]`);
    if (spec.id === 'replay') console.log(`  复现最大单行差=${maxDiff.toFixed(4)}`);
    console.log(`  T99有销 ${t99Pos.wmape}%/${t99Pos.bias}% | T99含0 ${t99All.wmape}%/${t99All.bias}%`);
    console.log(`  全库有销 ${grandPos.wmape}%/${grandPos.bias}%（${Number(dGrand) > 0 ? '+' : ''}${dGrand}pp）| 全库含0 ${grandAll.wmape}%/${grandAll.bias}%`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
