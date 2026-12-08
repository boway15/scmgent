/**
 * 离线回测第二轮：近 6 个月只用本编码；只补 2025-06 至 2025-11 的空月。
 * d12 封顶为近 6 个月日均的 1.15 倍，补月不计入有销月数。不写预测表。
 * 换号只根据 2025-12 至 2026-05 的已知销量判断，历史截止 2026-05-31。
 * 对外数字用 V4.2 存储值加上「补月重算 − 仅近 6 月重算」，避免月销近似替换掉原近日均。
 *
 * Usage: pnpm forecast:lineage-backtest
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import { computeAllCatV42ForecastForMonth } from '../server/lib/forecast-allcat-v42.js';
import { buildCategoryTrendContext } from '../server/lib/forecast-category-trend.js';
import { buildSeasonalIndexContext } from '../server/lib/forecast-seasonal-index.js';
import {
  buildCappedLevelBackfill,
  buildSkuLineage,
  type LineageSaleRow,
  type StitchedMonthlyRow,
} from '../server/lib/forecast-sku-lineage.js';

const ROOT = resolve(import.meta.dirname, '../../..');
config({ path: resolve(ROOT, '.env') });

const HISTORY_CAP = new Date('2026-05-31T00:00:00Z');
const MAIN_TIERS = new Set(['T1', 'T2', 'T3', 'T3P', 'T4A']);
const CAP_IDX = 2026 * 12 + 5;
const FILL_FROM = CAP_IDX - 11;
const FILL_TO = CAP_IDX - 6;

type AccRow = {
  skuId: string;
  platform: string;
  salesRegion: string;
  month: number;
  forecastDaily: number;
  actualDaily: number;
  tier: string;
  category: string | null;
  projectGroup: string | null;
  salesCountry: string | null;
  productCategory: string | null;
  recent30: number | null;
  recent90: number | null;
  peer: number | null;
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

function text(value: unknown): string {
  return value == null ? '' : String(value);
}

function summarize(rows: Array<{ forecast: number; actual: number }>): { wmape: number | null; bias: number | null; n: number } {
  let abs = 0;
  let forecast = 0;
  let actual = 0;
  for (const row of rows) {
    abs += Math.abs(row.forecast - row.actual);
    forecast += row.forecast;
    actual += row.actual;
  }
  if (actual <= 0) return { wmape: null, bias: null, n: rows.length };
  return {
    wmape: Math.round((abs / actual) * 10000) / 100,
    bias: Math.round(((forecast - actual) / actual) * 10000) / 100,
    n: rows.length,
  };
}

async function main() {
  console.log('加载月销、区域占比和 V4.2-R2 准确率行…');
  const monthlyResult = await db.execute(sql`
    SELECT m.sku_id, s.code, trim(s.name) AS name, upper(m.channel) AS channel,
           m.sale_year, m.month, sum(m.qty_sold)::int AS qty
    FROM sales_history_monthly m
    JOIN skus s ON s.id = m.sku_id
    WHERE s.is_active
      AND s.sku_kind IN ('standard', 'legacy')
      AND coalesce(trim(s.name), '') <> ''
      AND m.qty_sold > 0
      AND (m.sale_year * 12 + m.month) <= (2026 * 12 + 5)
    GROUP BY 1, 2, 3, 4, 5, 6
  `);
  const saleRows: LineageSaleRow[] = rowsOf(monthlyResult).map((row) => ({
    skuId: text(row.sku_id),
    code: text(row.code),
    name: text(row.name),
    channel: text(row.channel),
    saleYear: num(row.sale_year),
    month: num(row.month),
    qtySold: num(row.qty),
  }));

  const monthlyByKey = new Map<string, StitchedMonthlyRow[]>();
  for (const row of saleRows) {
    const key = `${row.skuId}|${row.channel}`;
    const list = monthlyByKey.get(key) ?? [];
    list.push({ saleYear: row.saleYear, month: row.month, qtySold: row.qtySold });
    monthlyByKey.set(key, list);
  }

  const lineage = buildSkuLineage({
    rows: saleRows,
    historyCapEnd: HISTORY_CAP,
    windowStart: { year: 2025, month: 12 },
    windowEnd: { year: 2026, month: 5 },
  });

  const shareResult = await db.execute(sql`
    SELECT sku_id,
           upper(coalesce(channel, 'UNKNOWN')) AS channel,
           coalesce(nullif(sales_region, ''), 'UNMAPPED') AS sales_region,
           sum(qty_sold)::float AS qty
    FROM sales_history
    WHERE sale_date >= '2025-12-05'
      AND sale_date <= '2026-05-31'
      AND qty_sold > 0
    GROUP BY 1, 2, 3
  `);
  const shareQty = new Map<string, Map<string, number>>();
  for (const row of rowsOf(shareResult)) {
    const key = `${text(row.sku_id)}|${text(row.channel)}`;
    const regions = shareQty.get(key) ?? new Map<string, number>();
    regions.set(text(row.sales_region), num(row.qty));
    shareQty.set(key, regions);
  }

  const accResult = await db.execute(sql`
    SELECT a.sku_id,
           upper(a.platform) AS platform,
           a.sales_region,
           a.month,
           a.forecast_daily_avg::float AS forecast_daily,
           a.actual_daily_avg::float AS actual_daily,
           f.profile_segment AS tier,
           s.category,
           s.project_group,
           s.sales_country,
           s.product_category,
           NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'recent30DailyAvg'), '')::float AS recent30,
           NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'recent90DailyAvg'), '')::float AS recent90,
           NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'peerPlatformRecentDaily'), '')::float AS peer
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
      AND a.actual_daily_avg > 0
      AND s.sku_kind IN ('standard', 'legacy')
  `);
  const accuracy: AccRow[] = rowsOf(accResult).map((row) => ({
    skuId: text(row.sku_id),
    platform: text(row.platform),
    salesRegion: text(row.sales_region),
    month: num(row.month),
    forecastDaily: num(row.forecast_daily),
    actualDaily: num(row.actual_daily),
    tier: text(row.tier),
    category: row.category == null ? null : text(row.category),
    projectGroup: row.project_group == null ? null : text(row.project_group),
    salesCountry: row.sales_country == null ? null : text(row.sales_country),
    productCategory: row.product_category == null ? null : text(row.product_category),
    recent30: row.recent30 == null ? null : num(row.recent30),
    recent90: row.recent90 == null ? null : num(row.recent90),
    peer: row.peer == null ? null : num(row.peer),
  }));
  console.log(`准确率行 ${accuracy.length}，月销行 ${saleRows.length}`);

  console.log('构建截止 2026-05 的季节指数和类目趋势…');
  const [seasonal, categoryTrend] = await Promise.all([
    buildSeasonalIndexContext({ historyCapEnd: HISTORY_CAP }),
    buildCategoryTrendContext({ historyCapEnd: HISTORY_CAP }),
  ]);

  type SeriesMode = 'both' | 'history' | 'handoff';
  type PreparedSeries = { control: StitchedMonthlyRow[]; treated: StitchedMonthlyRow[] };
  const seriesCache = new Map<string, PreparedSeries | null>();
  const monthIdx = (year: number, month: number) => year * 12 + month;
  const prepared = (row: AccRow, mode: SeriesMode): PreparedSeries | null => {
    const key = `${mode}|${row.skuId}|${row.platform}|${row.salesRegion}`;
    if (seriesCache.has(key)) return seriesCache.get(key) ?? null;
    const channelKey = `${row.skuId}|${row.platform}`;
    const regions = shareQty.get(channelKey);
    const total = [...(regions?.values() ?? [])].reduce((sum, qty) => sum + qty, 0);
    const share = total > 0 ? (regions?.get(row.salesRegion) ?? 0) / total : 0;
    if (!(share > 0)) {
      seriesCache.set(key, null);
      return null;
    }
    const own = (monthlyByKey.get(channelKey) ?? []).map((item) => ({
      saleYear: item.saleYear,
      month: item.month,
      qtySold: Math.round(item.qtySold * share),
    }));
    const ownByIdx = new Map(own.map((item) => [monthIdx(item.saleYear, item.month), item.qtySold]));
    const note = lineage.noteFor({ skuId: row.skuId, channel: row.platform });
    const successor = note?.role === 'successor' ? note : null;
    const includeHistory = mode !== 'handoff';
    const includeHandoff = mode !== 'history' && successor != null;
    const fillByIdx = new Map<number, { saleYear: number; month: number; qtySold: number }>();
    if (includeHistory) {
      for (const item of own) {
        const idx = monthIdx(item.saleYear, item.month);
        if (idx < FILL_FROM || idx > FILL_TO || item.qtySold === 0) continue;
        fillByIdx.set(idx, item);
      }
    }
    const donor = includeHandoff ? successor?.related[0] : undefined;
    if (donor) {
      for (const item of monthlyByKey.get(`${donor.skuId}|${row.platform}`) ?? []) {
        const idx = monthIdx(item.saleYear, item.month);
        if (idx < FILL_FROM || idx > FILL_TO || (ownByIdx.get(idx) ?? 0) > 0) continue;
        const qty = Math.round(item.qtySold * share);
        if (qty === 0) continue;
        const existing = fillByIdx.get(idx);
        if (existing) existing.qtySold += qty;
        else fillByIdx.set(idx, { saleYear: item.saleYear, month: item.month, qtySold: qty });
      }
    }
    const treated = buildCappedLevelBackfill({
      ownRows: own,
      fillRows: [...fillByIdx.values()],
      historyCapEnd: HISTORY_CAP,
    });
    if (treated.fillQty <= 0) {
      seriesCache.set(key, null);
      return null;
    }
    const control = buildCappedLevelBackfill({
      ownRows: own,
      fillRows: [],
      historyCapEnd: HISTORY_CAP,
    });
    const series = { control: control.rows, treated: treated.rows };
    seriesCache.set(key, series);
    return series;
  };

  const forecastDaily = (row: AccRow, monthlyRows: StitchedMonthlyRow[]) => {
    const season = seasonal.resolve({
      category: row.category,
      projectGroup: row.projectGroup,
      salesCountry: row.salesCountry,
      station: row.salesRegion,
    });
    const trend = categoryTrend.resolve({
      category: row.category,
      projectGroup: row.projectGroup,
      salesCountry: row.salesCountry,
      station: row.salesRegion,
    });
    return computeAllCatV42ForecastForMonth({
      productCategory: row.productCategory || row.category || '',
      platform: row.platform,
      forecastYear: 2026,
      forecastMonth: row.month,
      horizonIndex: row.month - 6,
      monthlyRows,
      recent30DailyAvg: row.recent30,
      recent90DailyAvg: row.recent90,
      peerPlatformRecentDaily: row.peer,
      historyCapEnd: HISTORY_CAP,
      seasonalIndex: {
        byMonth: season.byMonth,
        sampleQty: season.sampleQty,
        level: season.level,
        k: seasonal.k,
      },
      categoryTrend: trend,
    }).forecastDaily;
  };

  const modes: SeriesMode[] = ['both', 'history', 'handoff'];
  const modeLabel: Record<SeriesMode, string> = {
    both: '封顶补月+接换号',
    history: '只封顶补历史',
    handoff: '只封顶接换号',
  };
  let officialPass = false;
  for (const mode of modes) {
    let recomputed = 0;
    let copied = 0;
    const scored: Array<AccRow & { nextForecast: number; successor: boolean }> = [];
    for (const row of accuracy) {
      const series = prepared(row, mode);
      const successor = lineage.noteFor({ skuId: row.skuId, channel: row.platform })?.role === 'successor';
      if (!series) {
        copied += 1;
        scored.push({ ...row, nextForecast: row.forecastDaily, successor });
        continue;
      }
      const control = forecastDaily(row, series.control);
      const treated = forecastDaily(row, series.treated);
      const nextForecast = Math.max(0, Math.round((row.forecastDaily + treated - control) * 100) / 100);
      recomputed += 1;
      scored.push({ ...row, nextForecast, successor });
    }

    const main = scored.filter((row) => MAIN_TIERS.has(row.tier));
    const baseMain = summarize(main.map((row) => ({ forecast: row.forecastDaily, actual: row.actualDaily })));
    const nextMain = summarize(main.map((row) => ({ forecast: row.nextForecast, actual: row.actualDaily })));
    const t4b = scored.filter((row) => row.successor && row.tier === 'T4B');
    const t99 = scored.filter((row) => row.successor && row.tier === 'T99');
    const baseT4b = summarize(t4b.map((row) => ({ forecast: row.forecastDaily, actual: row.actualDaily })));
    const nextT4b = summarize(t4b.map((row) => ({ forecast: row.nextForecast, actual: row.actualDaily })));
    const baseT99 = summarize(t99.map((row) => ({ forecast: row.forecastDaily, actual: row.actualDaily })));
    const nextT99 = summarize(t99.map((row) => ({ forecast: row.nextForecast, actual: row.actualDaily })));
    const reasons: string[] = [];
    if (nextMain.wmape == null || nextMain.wmape > 36.8) {
      reasons.push(`主 KPI WMAPE ${nextMain.wmape ?? '无'}% 高于 36.80%`);
    }
    if (nextMain.bias == null || nextMain.bias < -5 || nextMain.bias > 5) {
      reasons.push(`主 KPI 偏差 ${nextMain.bias ?? '无'}% 超出 -5% 到 +5%`);
    }
    if (nextT4b.wmape == null || baseT4b.wmape == null || nextT4b.wmape > baseT4b.wmape) {
      reasons.push(`接班 T4B WMAPE ${nextT4b.wmape ?? '无'}% 高于 V4.2 的 ${baseT4b.wmape ?? '无'}%`);
    }
    if (nextT4b.bias == null || baseT4b.bias == null || nextT4b.bias < baseT4b.bias) {
      reasons.push(`接班 T4B 偏差 ${nextT4b.bias ?? '无'}% 低于 V4.2 的 ${baseT4b.bias ?? '无'}%`);
    }
    if (mode === 'both') officialPass = reasons.length === 0;

    const line = (label: string, base: { n: number; wmape: number | null; bias: number | null }, next: { n: number; wmape: number | null; bias: number | null }) => {
      console.log(
        `${label}\trows=${base.n}\tV4.2 WMAPE=${base.wmape ?? '—'}% bias=${base.bias ?? '—'}%\t${modeLabel[mode]} WMAPE=${next.wmape ?? '—'}% bias=${next.bias ?? '—'}%`,
      );
    };
    console.log(`\n[${modeLabel[mode]}] 重算行 ${recomputed}，沿用 V4.2 行 ${copied}`);
    line('主KPI T1-T4A', baseMain, nextMain);
    line('接班 T4B', baseT4b, nextT4b);
    line('接班 T99', baseT99, nextT99);
    console.log(reasons.length === 0 ? '门槛：通过' : `门槛：未通过\n${reasons.join('\n')}`);
  }
  process.exit(officialPass ? 0 : 2);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
