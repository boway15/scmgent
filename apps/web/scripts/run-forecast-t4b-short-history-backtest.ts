/**
 * 离线回测：T4B 短历史在售天数基准 + 权重归一（不动 T1–T4A 主 KPI）。
 * 不写预测表，不改生产链路。
 *
 * 同时汇报：
 * 1) 有销口径（actual > 0，与 V4.1/V4.2-R2 历次对比口径一致）
 * 2) 全量含断销口径（actual >= 0，防幸存者偏差）
 * 3) 换号接班 T4B 子集顺带改善幅度
 *
 * Usage: pnpm --filter @scm/web exec tsx scripts/run-forecast-t4b-short-history-backtest.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import {
  applyPeerPlatformNearFloor,
  applyV41SecondaryChannelRunRateCap,
} from '../server/lib/forecast-allcat-v41.js';
import { buildSkuLineage, type LineageSaleRow } from '../server/lib/forecast-sku-lineage.js';

const ROOT = resolve(import.meta.dirname, '../../..');
config({ path: resolve(ROOT, '.env') });

const HISTORY_CAP = new Date('2026-05-31T00:00:00Z');
const MAIN_TIERS = new Set(['T1', 'T2', 'T3', 'T3P', 'T4A']);
const V42_SEASON_MIN = 0.6;

type Row = {
  skuId: string;
  platform: string;
  salesRegion: string;
  month: number;
  tier: string;
  forecastDaily: number;
  actualDaily: number;
  q3: number;
  q6: number;
  d3: number;
  d6: number;
  active6: number;
  active12: number;
  recent30: number | null;
  recent90: number | null;
  peer: number | null;
  seasonFactor: number;
  trendFactor: number;
  riskFactor: number;
  guardApplied: string;
  spanDays: number;
  active3: number;
  launchNew: boolean;
  isSuccessor: boolean;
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

function optNum(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown): string {
  return value == null ? '' : String(value);
}

function roundDaily(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function summarize(rows: Array<{ forecast: number; actual: number }>): {
  n: number;
  wmape: number | null;
  bias: number | null;
  actualVol: number;
  forecastVol: number;
  absErr: number;
} {
  let abs = 0;
  let forecast = 0;
  let actual = 0;
  for (const row of rows) {
    abs += Math.abs(row.forecast - row.actual);
    forecast += row.forecast;
    actual += row.actual;
  }
  if (actual <= 0) {
    return { n: rows.length, wmape: null, bias: null, actualVol: 0, forecastVol: forecast, absErr: abs };
  }
  return {
    n: rows.length,
    wmape: Math.round((abs / actual) * 10000) / 100,
    bias: Math.round(((forecast - actual) / actual) * 10000) / 100,
    actualVol: Math.round(actual * 10) / 10,
    forecastVol: Math.round(forecast * 10) / 10,
    absErr: Math.round(abs * 10) / 10,
  };
}

type T4bSpec = {
  id: string;
  label: string;
  computeBaseAndCeiling: (row: Row) => { baseDaily: number; ceilingBase: number };
};

function recomputeT4b(row: Row, spec: T4bSpec): number {
  if (row.guardApplied === 'ghost_zero') return 0;
  const { baseDaily: rawBase, ceilingBase } = spec.computeBaseAndCeiling(row);
  const baseDaily = roundDaily(rawBase);
  const s = Math.max(V42_SEASON_MIN, row.seasonFactor);
  let forecastDaily = roundDaily(baseDaily * row.seasonFactor * row.trendFactor * row.riskFactor);

  // T4B 护栏（与 forecast-allcat-v42.ts 完全同结构）
  const recent90 = Math.max(0, row.recent90 ?? 0);
  const recent30 = Math.max(0, row.recent30 ?? 0);
  const recentAnchor = Math.max(recent90, recent30 * 0.85);
  const effectiveCeilingBase = recentAnchor > 0 ? Math.min(ceilingBase, recentAnchor) : ceilingBase;
  const ceiling = roundDaily(Math.max(0, effectiveCeilingBase * s));
  if (forecastDaily > ceiling) {
    forecastDaily = ceiling;
  }

  forecastDaily = applyV41SecondaryChannelRunRateCap({
    forecastDaily,
    platform: row.platform,
    recent30DailyAvg: row.recent30,
  });

  const peer = applyPeerPlatformNearFloor({
    forecastDaily,
    horizonIndex: row.month - 6,
    peerPlatformRecentDaily: Math.max(0, row.peer ?? 0) * row.seasonFactor,
    platform: row.platform,
    recent30DailyAvg: row.recent30,
  });
  if (peer.peerPlatformFloor != null && peer.forecastDaily > forecastDaily + 1e-9) {
    forecastDaily = peer.forecastDaily;
  }

  forecastDaily = applyV41SecondaryChannelRunRateCap({
    forecastDaily,
    platform: row.platform,
    recent30DailyAvg: row.recent30,
  });

  return forecastDaily;
}

const SPECS: T4bSpec[] = [
  {
    id: 'check_v42',
    label: '0. 复现校验 (原公式 0.45*d3+0.40*d6)',
    computeBaseAndCeiling: (row) => ({
      baseDaily: 0.45 * row.d3 + 0.4 * row.d6,
      ceilingBase: Math.max(row.d6 * 1.02, row.d3 * 1.0),
    }),
  },
  {
    id: 'span_keep_w',
    label: '1. 首销在售天数分母 + 保持权重 0.45/0.40',
    computeBaseAndCeiling: (row) => {
      const eff3 = clamp(row.spanDays, 30, 91);
      const eff6 = clamp(row.spanDays, 30, 182);
      const d3Eff = row.q3 / eff3;
      const d6Eff = row.q6 / eff6;
      return {
        baseDaily: 0.45 * d3Eff + 0.4 * d6Eff,
        ceilingBase: Math.max(d6Eff * 1.02, d3Eff * 1.0),
      };
    },
  },
  {
    id: 'span_norm_w',
    label: '2. 首销在售天数分母 + 权重归一 0.55/0.45',
    computeBaseAndCeiling: (row) => {
      const eff3 = clamp(row.spanDays, 30, 91);
      const eff6 = clamp(row.spanDays, 30, 182);
      const d3Eff = row.q3 / eff3;
      const d6Eff = row.q6 / eff6;
      return {
        baseDaily: 0.55 * d3Eff + 0.45 * d6Eff,
        ceilingBase: Math.max(d6Eff * 1.02, d3Eff * 1.0),
      };
    },
  },
  {
    id: 'span_only_short_norm',
    label: '3. 仅 active6<6 用首销在售天数 + 权重归一（active6=6 保持原样）',
    computeBaseAndCeiling: (row) => {
      if (row.active6 >= 6) {
        return {
          baseDaily: 0.45 * row.d3 + 0.4 * row.d6,
          ceilingBase: Math.max(row.d6 * 1.02, row.d3 * 1.0),
        };
      }
      const eff3 = clamp(row.spanDays, 30, 91);
      const eff6 = clamp(row.spanDays, 30, 182);
      const d3Eff = row.q3 / eff3;
      const d6Eff = row.q6 / eff6;
      return {
        baseDaily: 0.55 * d3Eff + 0.45 * d6Eff,
        ceilingBase: Math.max(d6Eff * 1.02, d3Eff * 1.0),
      };
    },
  },
  {
    id: 'active_m_keep_w',
    label: '4. 有销月数分母 (active*30.4) + 保持权重 0.45/0.40',
    computeBaseAndCeiling: (row) => {
      const d3Act = row.active3 > 0 ? row.q3 / (clamp(row.active3, 1, 3) * 30.333) : row.d3;
      const d6Act = row.active6 > 0 ? row.q6 / (clamp(row.active6, 1, 6) * 30.333) : row.d6;
      return {
        baseDaily: 0.45 * d3Act + 0.4 * d6Act,
        ceilingBase: Math.max(d6Act * 1.02, d3Act * 1.0),
      };
    },
  },
  {
    id: 'active_m_norm_w',
    label: '5. 有销月数分母 (active*30.4) + 权重归一 0.55/0.45',
    computeBaseAndCeiling: (row) => {
      const d3Act = row.active3 > 0 ? row.q3 / (clamp(row.active3, 1, 3) * 30.333) : row.d3;
      const d6Act = row.active6 > 0 ? row.q6 / (clamp(row.active6, 1, 6) * 30.333) : row.d6;
      return {
        baseDaily: 0.55 * d3Act + 0.45 * d6Act,
        ceilingBase: Math.max(d6Act * 1.02, d3Act * 1.0),
      };
    },
  },
  {
    id: 'span_shrink_keep_w',
    label: '6. 首销在售天数（新品下限 45 天阻尼）+ 保持权重 0.45/0.40',
    computeBaseAndCeiling: (row) => {
      const eff3 = clamp(row.spanDays, 45, 91);
      const eff6 = clamp(row.spanDays, 45, 182);
      const d3Eff = row.q3 / eff3;
      const d6Eff = row.q6 / eff6;
      return {
        baseDaily: 0.45 * d3Eff + 0.4 * d6Eff,
        ceilingBase: Math.max(d6Eff * 1.02, d3Eff * 1.0),
      };
    },
  },
  {
    id: 'active_m_blend_keep_w',
    label: '7. 日历日均与有销月均各半 (0.5*d + 0.5*dAct) + 保持权重 0.45/0.40',
    computeBaseAndCeiling: (row) => {
      const d3Act = row.active3 > 0 ? row.q3 / (clamp(row.active3, 1, 3) * 30.333) : row.d3;
      const d6Act = row.active6 > 0 ? row.q6 / (clamp(row.active6, 1, 6) * 30.333) : row.d6;
      const d3Mix = 0.5 * row.d3 + 0.5 * d3Act;
      const d6Mix = 0.5 * row.d6 + 0.5 * d6Act;
      return {
        baseDaily: 0.45 * d3Mix + 0.4 * d6Mix,
        ceilingBase: Math.max(d6Mix * 1.02, d3Mix * 1.0),
      };
    },
  },
  {
    id: 'span_only_lt6_keep_w',
    label: '8. 仅 active6<6 用首销在售天数分母 + 保持权重 0.45/0.40（active6=6 不动）',
    computeBaseAndCeiling: (row) => {
      if (row.active6 >= 6) {
        return {
          baseDaily: 0.45 * row.d3 + 0.4 * row.d6,
          ceilingBase: Math.max(row.d6 * 1.02, row.d3 * 1.0),
        };
      }
      const eff3 = clamp(row.spanDays, 30, 91);
      const eff6 = clamp(row.spanDays, 30, 182);
      const d3Eff = row.q3 / eff3;
      const d6Eff = row.q6 / eff6;
      return {
        baseDaily: 0.45 * d3Eff + 0.4 * d6Eff,
        ceilingBase: Math.max(d6Eff * 1.02, d3Eff * 1.0),
      };
    },
  },
  {
    id: 'min_span_active_keep_w',
    label: '9. 仅 active6<6 取 min(首销天数, 有销月*30.3) + 保持权重 0.45/0.40（active6=6 不动）',
    computeBaseAndCeiling: (row) => {
      if (row.active6 >= 6) {
        return {
          baseDaily: 0.45 * row.d3 + 0.4 * row.d6,
          ceilingBase: Math.max(row.d6 * 1.02, row.d3 * 1.0),
        };
      }
      const eff3 = clamp(Math.min(row.spanDays, clamp(row.active3, 1, 3) * 30.333), 30, 91);
      const eff6 = clamp(Math.min(row.spanDays, clamp(row.active6, 1, 6) * 30.333), 30, 182);
      const d3Eff = row.q3 / eff3;
      const d6Eff = row.q6 / eff6;
      return {
        baseDaily: 0.45 * d3Eff + 0.4 * d6Eff,
        ceilingBase: Math.max(d6Eff * 1.02, d3Eff * 1.0),
      };
    },
  },
];

async function main() {
  console.log('加载全量 V4.2-R2 准确率行（含 0 实销）、首销日期及无泄漏换号关系…');

  const [monthlyResult, spanResult, accResult] = await Promise.all([
    db.execute(sql`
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
    `),
    db.execute(sql`
      SELECT sku_id,
             upper(coalesce(channel, 'UNKNOWN')) AS platform,
             coalesce(nullif(sales_region, ''), 'UNMAPPED') AS sales_region,
             min(sale_date)::date AS first_dt,
             count(DISTINCT CASE WHEN sale_date >= '2026-03-01' THEN date_trunc('month', sale_date) END)::int AS active3
      FROM sales_history
      WHERE sale_date >= '2025-12-05'
        AND sale_date <= '2026-05-31'
        AND qty_sold > 0
      GROUP BY 1, 2, 3
    `),
    db.execute(sql`
      SELECT a.sku_id,
             upper(a.platform) AS platform,
             a.sales_region,
             a.month,
             f.profile_segment AS tier,
             a.forecast_daily_avg::float AS forecast_daily,
             a.actual_daily_avg::float AS actual_daily,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'q3'), '')::float, 0) AS q3,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'q6'), '')::float, 0) AS q6,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'd3'), '')::float, 0) AS d3,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'd6'), '')::float, 0) AS d6,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'active6'), '')::int, 0) AS active6,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'active12'), '')::int, 0) AS active12,
             NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'recent30DailyAvg'), '')::float AS recent30,
             NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'recent90DailyAvg'), '')::float AS recent90,
             NULLIF(((f.horizon_factors #>> '{}')::jsonb ->> 'peerPlatformRecentDaily'), '')::float AS peer,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb -> 'v42' ->> 'seasonFactor'), '')::float, 1) AS season_factor,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb -> 'v42' ->> 'trendFactor'), '')::float, 1) AS trend_factor,
             coalesce(NULLIF(((f.horizon_factors #>> '{}')::jsonb -> 'v42' ->> 'riskFactor'), '')::float, 1) AS risk_factor,
             coalesce(((f.horizon_factors #>> '{}')::jsonb -> 'v42' ->> 'guardApplied'), 'none') AS guard_applied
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
    `),
  ]);

  const saleRows: LineageSaleRow[] = rowsOf(monthlyResult).map((r) => ({
    skuId: text(r.sku_id),
    code: text(r.code),
    name: text(r.name),
    channel: text(r.channel),
    saleYear: num(r.sale_year),
    month: num(r.month),
    qtySold: num(r.qty),
  }));
  const lineage = buildSkuLineage({
    rows: saleRows,
    historyCapEnd: HISTORY_CAP,
    windowStart: { year: 2025, month: 12 },
    windowEnd: { year: 2026, month: 5 },
  });

  const spanMap = new Map<string, { spanDays: number; active3: number; launchNew: boolean }>();
  const capMs = Date.UTC(2026, 4, 31);
  const newCutMs = Date.UTC(2026, 0, 1);
  for (const r of rowsOf(spanResult)) {
    const key = `${text(r.sku_id)}|${text(r.platform)}|${text(r.sales_region)}`;
    const firstStr = text(r.first_dt).slice(0, 10);
    const firstMs = firstStr ? Date.parse(`${firstStr}T00:00:00Z`) : Number.NaN;
    const spanDays = Number.isFinite(firstMs)
      ? Math.max(1, Math.round((capMs - firstMs) / 86400000) + 1)
      : 182;
    spanMap.set(key, {
      spanDays,
      active3: num(r.active3),
      launchNew: Number.isFinite(firstMs) && firstMs >= newCutMs,
    });
  }

  const allRows: Row[] = rowsOf(accResult).map((r) => {
    const skuId = text(r.sku_id);
    const platform = text(r.platform);
    const salesRegion = text(r.sales_region);
    const span = spanMap.get(`${skuId}|${platform}|${salesRegion}`);
    const note = lineage.noteFor({ skuId, channel: platform });
    const active6 = num(r.active6);
    return {
      skuId,
      platform,
      salesRegion,
      month: num(r.month),
      tier: text(r.tier),
      forecastDaily: num(r.forecast_daily),
      actualDaily: num(r.actual_daily),
      q3: num(r.q3),
      q6: num(r.q6),
      d3: num(r.d3),
      d6: num(r.d6),
      active6,
      active12: num(r.active12),
      recent30: optNum(r.recent30),
      recent90: optNum(r.recent90),
      peer: optNum(r.peer),
      seasonFactor: num(r.season_factor),
      trendFactor: num(r.trend_factor),
      riskFactor: num(r.risk_factor),
      guardApplied: text(r.guard_applied),
      spanDays: span?.spanDays ?? 182,
      active3: span?.active3 ?? Math.min(active6, 3),
      launchNew: span?.launchNew ?? false,
      isSuccessor: note?.role === 'successor',
    };
  });

  const posRows = allRows.filter((r) => r.actualDaily > 0);
  const t4bPosBase = summarize(posRows.filter((r) => r.tier === 'T4B').map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));
  const t4bAllBase = summarize(allRows.filter((r) => r.tier === 'T4B').map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));
  const fcstPosBase = summarize(posRows.filter((r) => r.tier !== 'T99').map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));
  const fcstAllBase = summarize(allRows.filter((r) => r.tier !== 'T99').map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));
  const succT4bPosBase = summarize(posRows.filter((r) => r.tier === 'T4B' && r.isSuccessor).map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));
  const mainPosBase = summarize(posRows.filter((r) => MAIN_TIERS.has(r.tier)).map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));

  const grandPosBase = summarize(posRows.map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));
  const grandAllBase = summarize(allRows.map((r) => ({ forecast: r.forecastDaily, actual: r.actualDaily })));
  console.log(`\n全量行=${allRows.length}（有销=${posRows.length}），T4B全量=${t4bAllBase.n}（有销=${t4bPosBase.n}），主KPI有销=${mainPosBase.n}`);
  console.log(
    `[基线 V4.2-R2] 主KPI(有销) ${mainPosBase.wmape}%/${mainPosBase.bias}% | ` +
      `T4B(有销) ${t4bPosBase.wmape}%/${t4bPosBase.bias}% | T4B(含0) ${t4bAllBase.wmape}%/${t4bAllBase.bias}% | ` +
      `全体可预测(有销) ${fcstPosBase.wmape}%/${fcstPosBase.bias}% | 全体可预测(含0) ${fcstAllBase.wmape}%/${fcstAllBase.bias}% | ` +
      `总计含T99(有销) ${grandPosBase.wmape}%/${grandPosBase.bias}% | 总计含T99(含0) ${grandAllBase.wmape}%/${grandAllBase.bias}% | ` +
      `接班T4B(有销) ${succT4bPosBase.wmape}%/${succT4bPosBase.bias}%`,
  );

  for (const spec of SPECS) {
    let maxDiffOnCheck = 0;
    const nextMap = new Map<Row, number>();
    for (const r of allRows) {
      if (r.tier !== 'T4B') {
        nextMap.set(r, r.forecastDaily);
      } else {
        const next = recomputeT4b(r, spec);
        nextMap.set(r, next);
        if (spec.id === 'check_v42') {
          maxDiffOnCheck = Math.max(maxDiffOnCheck, Math.abs(next - r.forecastDaily));
        }
      }
    }
    const pair = (list: Row[]) => list.map((r) => ({ forecast: nextMap.get(r)!, actual: r.actualDaily }));
    const t4bPos = summarize(pair(posRows.filter((r) => r.tier === 'T4B')));
    const t4bAll = summarize(pair(allRows.filter((r) => r.tier === 'T4B')));
    const fcstPos = summarize(pair(posRows.filter((r) => r.tier !== 'T99')));
    const fcstAll = summarize(pair(allRows.filter((r) => r.tier !== 'T99')));
    const succT4bPos = summarize(pair(posRows.filter((r) => r.tier === 'T4B' && r.isSuccessor)));

    const dPos = (t4bPos.wmape! - t4bPosBase.wmape!).toFixed(2);
    const dAll = (t4bAll.wmape! - t4bAllBase.wmape!).toFixed(2);
    console.log(`\n[${spec.label}]`);
    if (spec.id === 'check_v42') {
      console.log(`  复现最大单行差=${maxDiffOnCheck.toFixed(4)}`);
    }
    console.log(
      `  T4B(有销)     WMAPE=${t4bPos.wmape}% (${Number(dPos) >= 0 ? '+' : ''}${dPos}pp) bias=${t4bPos.bias}%`,
    );
    console.log(
      `  T4B(含0实销)  WMAPE=${t4bAll.wmape}% (${Number(dAll) >= 0 ? '+' : ''}${dAll}pp) bias=${t4bAll.bias}%`,
    );
    console.log(
      `  全体T1-T4B    有销=${fcstPos.wmape}%/${fcstPos.bias}%  含0=${fcstAll.wmape}%/${fcstAll.bias}%`,
    );
    console.log(
      `  接班T4B(有销) WMAPE=${succT4bPos.wmape}% bias=${succT4bPos.bias}%`,
    );

    if (spec.id === 'span_keep_w' || spec.id === 'active_m_keep_w' || spec.id === 'min_span_active_keep_w') {
      const grandPos = summarize(pair(posRows));
      const grandAll = summarize(pair(allRows));
      console.log(
        `  总计含T99     有销=${grandPos.wmape}%/${grandPos.bias}%  含0=${grandAll.wmape}%/${grandAll.bias}%`,
      );
      console.log('  按 active6 拆解 (有销 WMAPE/bias | 含0 WMAPE/bias):');
      for (const a6 of [2, 3, 4, 5, 6]) {
        const subPos = summarize(pair(posRows.filter((r) => r.tier === 'T4B' && r.active6 === a6)));
        const subAll = summarize(pair(allRows.filter((r) => r.tier === 'T4B' && r.active6 === a6)));
        console.log(
          `    active6=${a6}: 有销 ${subPos.wmape}% / ${subPos.bias}% | 含0 ${subAll.wmape}% / ${subAll.bias}%`,
        );
      }
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
