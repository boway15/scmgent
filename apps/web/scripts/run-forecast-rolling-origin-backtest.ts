/**
 * 多起点走步回测：依次在多个 as-of 跑走步版本，按官方口径（实际>0 且预测>0，先按月再平均）
 * 汇总每个起点的主 KPI（T1–T4A）与各层，并给出跨起点均值；可与另一标签逐起点对比。
 * 只统计已结束的完整月份。
 *
 * Usage:
 *   pnpm forecast:rolling-origin -- --label cur
 *   pnpm forecast:rolling-origin -- --label cur --from 2026-06 --to 2026-11
 *   pnpm forecast:rolling-origin -- --label cur --version-map 2026-06-01=wf-cmp-2026-06-v42-c
 *   pnpm forecast:rolling-origin -- --label cand --compare cur --skip-run
 */
import { config } from 'dotenv';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import { runWalkForwardAccuracyBacktest } from '../server/lib/forecast-walkforward-backtest.js';
import { resolveForecastAlgoMode } from '../server/lib/forecast-algo-mode.js';
import {
  aggregateRollingOrigins,
  compareRollingOrigins,
  lastCompleteMonth,
  monthlyOrigins,
  rollingOriginVersionName,
  summarizeRollingOrigin,
  ROLLING_ORIGIN_GROUPS,
  type RollingGroupStats,
  type RollingOriginGroup,
  type RollingOriginRow,
  type RollingOriginSummary,
} from '../server/lib/forecast-rolling-origin.js';

const ROOT = resolve(import.meta.dirname, '../../..');
config({ path: resolve(ROOT, '.env') });
const OUTPUT_DIR = resolve(ROOT, 'docs/samples/forecast-backtest/rolling');

function readArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Array<Record<string, unknown>> }).rows;
  }
  return [];
}

function optionalNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function pct(value: number | null, digits = 2): string {
  return value == null ? '—' : `${(value * 100).toFixed(digits)}%`;
}

function pp(value: number | null): string {
  if (value == null) return '—';
  const v = value * 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}pp`;
}

function parseVersionMap(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [origin, name] = pair.split('=');
    if (origin && name) map.set(origin.trim(), name.trim());
  }
  return map;
}

async function resolveThroughMonth(override: string | undefined): Promise<string> {
  if (override) return override;
  const result = await db.execute(sql`SELECT max(sale_date)::text AS max_date FROM sales_history`);
  const maxDate = String(rowsOf(result)[0]?.max_date ?? '');
  if (!maxDate) throw new Error('sales_history 无数据，无法确定完整月份');
  return lastCompleteMonth(maxDate);
}

async function versionHasAccuracy(versionName: string): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT count(a.id)::int AS n
    FROM sales_forecast_versions v
    LEFT JOIN forecast_accuracy_monthly a ON a.version_id = v.id
    WHERE v.version_name = ${versionName}
  `);
  return Number(rowsOf(result)[0]?.n ?? 0) > 0;
}

async function loadOriginRows(input: {
  versionName: string;
  origin: string;
  throughMonth: string;
}): Promise<RollingOriginRow[]> {
  const fromDate = input.origin.slice(0, 10);
  const throughDate = `${input.throughMonth}-01`;
  const result = await db.execute(sql`
    SELECT a.forecast_year AS forecast_year,
           a.month AS month,
           coalesce(nullif(f.profile_segment, ''), 'unclassified') AS tier,
           a.forecast_daily_avg::float8 AS forecast_daily,
           a.actual_daily_avg::float8 AS actual_daily,
           nullif((f.horizon_factors #>> '{}')::jsonb ->> 'recent30DailyAvg', '')::float8 AS recent30,
           nullif((f.horizon_factors #>> '{}')::jsonb ->> 'recent90DailyAvg', '')::float8 AS recent90,
           f.forecast_daily_p10::float8 AS p10,
           f.forecast_daily_p90::float8 AS p90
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
    WHERE v.version_name = ${input.versionName}
      AND s.sku_kind IN ('standard', 'legacy')
      AND make_date(a.forecast_year, a.month, 1) >= ${fromDate}::date
      AND make_date(a.forecast_year, a.month, 1) <= ${throughDate}::date
  `);
  return rowsOf(result).map((r) => ({
    monthKey: `${r.forecast_year}-${String(r.month).padStart(2, '0')}`,
    tier: String(r.tier),
    forecast: Number(r.forecast_daily) || 0,
    actual: Number(r.actual_daily) || 0,
    recent30: optionalNumber(r.recent30),
    recent90: optionalNumber(r.recent90),
    p10: optionalNumber(r.p10),
    p90: optionalNumber(r.p90),
  }));
}

function groupLabel(group: RollingOriginGroup): string {
  return group === 'MAIN' ? '主KPI(T1–T4A)' : group;
}

function printOriginTable(summary: RollingOriginSummary) {
  console.log(`\n=== 起点 ${summary.origin}（${summary.versionName}；月份 ${summary.months.join('、') || '无'}）===`);
  console.log('分组\t行数\t月均WMAPE\t月均MAPE\t近30天WMAPE\t近90天WMAPE\tP10–P90覆盖\t>P90\t漏报行');
  for (const group of ROLLING_ORIGIN_GROUPS) {
    const g: RollingGroupStats = summary.groups[group];
    if (g.rows === 0 && g.missRows === 0) continue;
    console.log(
      [
        groupLabel(group),
        g.rows,
        pct(g.monthlyWmape),
        pct(g.monthlyMape),
        pct(g.naiveRecent30Wmape),
        pct(g.naiveRecent90Wmape),
        pct(g.intervalCoverage, 1),
        pct(g.aboveP90Rate, 1),
        g.missRows,
      ].join('\t'),
    );
  }
}

function printAggregate(label: string, summaries: RollingOriginSummary[]) {
  console.log(`\n=== 跨起点汇总（${label}，每个起点一票）===`);
  console.log('分组\t起点数\t平均月均WMAPE\t最好\t最差\t平均月均MAPE\t平均近30天WMAPE\t平均覆盖\t平均>P90');
  for (const group of ROLLING_ORIGIN_GROUPS) {
    const agg = aggregateRollingOrigins(summaries, group);
    if (agg.origins === 0) continue;
    console.log(
      [
        groupLabel(group),
        agg.origins,
        pct(agg.meanMonthlyWmape),
        pct(agg.minMonthlyWmape),
        pct(agg.maxMonthlyWmape),
        pct(agg.meanMonthlyMape),
        pct(agg.meanNaiveRecent30Wmape),
        pct(agg.meanIntervalCoverage, 1),
        pct(agg.meanAboveP90Rate, 1),
      ].join('\t'),
    );
  }
}

function printComparison(
  baseLabel: string,
  candidateLabel: string,
  base: RollingOriginSummary[],
  candidate: RollingOriginSummary[],
) {
  console.log(`\n=== 对比：${candidateLabel} 相对 ${baseLabel} ===`);
  for (const group of ROLLING_ORIGIN_GROUPS) {
    const cmp = compareRollingOrigins(base, candidate, group);
    if (cmp.comparedOrigins === 0) continue;
    console.log(
      `\n[${groupLabel(group)}] WMAPE 改善 ${cmp.improvedWmapeOrigins}/${cmp.comparedOrigins} 个起点 · |MAPE| 改善 ${cmp.improvedAbsMapeOrigins}/${cmp.comparedOrigins}`,
    );
    for (const row of cmp.rows) {
      console.log(
        `  ${row.origin}\tWMAPE ${pct(row.baseWmape)} → ${pct(row.candidateWmape)}（${pp(row.deltaWmape)}）\tMAPE ${pct(row.baseMape)} → ${pct(row.candidateMape)}`,
      );
    }
  }
}

async function loadSummaries(input: {
  label: string;
  origins: string[];
  throughMonth: string;
  versionMap: Map<string, string>;
}): Promise<RollingOriginSummary[]> {
  const summaries: RollingOriginSummary[] = [];
  for (const origin of input.origins) {
    const versionName = input.versionMap.get(origin) ?? rollingOriginVersionName(origin, input.label);
    const rows = await loadOriginRows({ versionName, origin, throughMonth: input.throughMonth });
    if (!rows.length) {
      console.warn(`[rolling] ${versionName} 无准确率行，跳过`);
      continue;
    }
    summaries.push(summarizeRollingOrigin({ origin, versionName, rows }));
  }
  return summaries;
}

async function main() {
  const label = readArg('--label') ?? 'cur';
  const compareLabel = readArg('--compare');
  const algoMode = resolveForecastAlgoMode(readArg('--algo'));
  const skipRun = process.argv.includes('--skip-run');
  const skipExisting = process.argv.includes('--skip-existing');
  const versionMap = parseVersionMap(readArg('--version-map'));
  const compareVersionMap = parseVersionMap(readArg('--compare-version-map'));

  const throughMonth = await resolveThroughMonth(readArg('--through'));
  const from = readArg('--from') ?? '2026-06';
  const to = readArg('--to') ?? throughMonth;
  const origins = monthlyOrigins(from, to).filter((origin) => origin.slice(0, 7) <= throughMonth);
  if (!origins.length) throw new Error(`没有可评估的起点（from=${from} to=${to} 完整月截至 ${throughMonth}）`);

  console.log(`多起点走步回测 label=${label} algo=${algoMode} 起点=${origins.join('、')} 完整月截至=${throughMonth}`);

  if (!skipRun) {
    for (const origin of origins) {
      if (versionMap.has(origin)) {
        console.log(`[rolling] ${origin} 复用版本 ${versionMap.get(origin)}`);
        continue;
      }
      const versionName = rollingOriginVersionName(origin, label);
      if (skipExisting && (await versionHasAccuracy(versionName))) {
        console.log(`[rolling] ${origin} 已有 ${versionName}，跳过生成`);
        continue;
      }
      const started = Date.now();
      console.log(`[rolling] ${origin} 生成 ${versionName} …`);
      await runWalkForwardAccuracyBacktest({
        asOf: origin,
        station: 'ALL',
        platform: 'ALL',
        versionName,
        replaceVersion: true,
        exportCsvPath: resolve(OUTPUT_DIR, `${versionName}.csv`),
        createReviewItems: false,
        algoMode,
      });
      console.log(`[rolling] ${origin} 完成，用时 ${Math.round((Date.now() - started) / 1000)}s`);
    }
  }

  const summaries = await loadSummaries({ label, origins, throughMonth, versionMap });
  for (const summary of summaries) printOriginTable(summary);
  printAggregate(label, summaries);

  let comparison: RollingOriginSummary[] | null = null;
  if (compareLabel) {
    comparison = await loadSummaries({
      label: compareLabel,
      origins,
      throughMonth,
      versionMap: compareVersionMap,
    });
    printComparison(compareLabel, label, comparison, summaries);
  }

  await mkdir(OUTPUT_DIR, { recursive: true });
  const outPath = resolve(OUTPUT_DIR, `summary-${label}.json`);
  await writeFile(
    outPath,
    `${JSON.stringify(
      {
        label,
        algoMode,
        throughMonth,
        origins,
        summaries,
        aggregate: Object.fromEntries(
          ROLLING_ORIGIN_GROUPS.map((group) => [group, aggregateRollingOrigins(summaries, group)]),
        ),
        comparison: compareLabel && comparison
          ? {
              baseLabel: compareLabel,
              groups: ROLLING_ORIGIN_GROUPS.map((group) => compareRollingOrigins(comparison!, summaries, group)),
            }
          : null,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  console.log(`\n汇总已写入 ${outPath}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
