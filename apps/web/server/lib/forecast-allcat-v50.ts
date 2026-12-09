/**
 * AllCategory V5.0 — 严格无泄漏 WMAPE-GBDT + 日级信号残差 + 样本外在线校准 + V4.2 分步长几何融合。
 *
 * 设计原则：
 *   1. 严格零未来泄漏：仅读取 `<= historyCapEnd` 的日销与 `<= lastCompleteMonth(historyCapEnd)` 的月销。
 *   2. 一次训练、全盘复用：单次 `generateBaselineForecastVersion` 在入口处训练一次上下文（约 12–20s），
 *      所有平台×区域叶子共享 O(1) 推理，且历史不足时优雅退化到 V4.2。
 *   3. 零分层漂移：沿用 V4.2 的分层（T1/T2/T3/T3P/T4A/T4B/T99）与 ghost 防控口径，仅优化预测数值与区间。
 *   4. 单品可审计：每行在 `horizonFactors.v50` 写入 V4.2 基线、月级 GBDT、日级残差、在线校准因子与融合权重。
 */
import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import { daysInCalendarMonth, roundDaily } from './forecast-baseline.js';
import type { AllCatV41ForecastResult, AllCatV41Tier } from './forecast-allcat-v41.js';
import {
  loadRegionMappingTables,
  resolveSalesRowRegion,
  type RegionMappingTables,
} from './region-mapping.js';
import {
  predictWmapeGbdtBatch,
  predictWmapeGbdtSingle,
  trainWmapeGbdt,
  weightedQuantile,
  type WmapeGbdtModel,
} from './forecast-wmape-gbdt.js';
import { buildSkuLineage, type LineageSaleRow } from './forecast-sku-lineage.js';

export const ALLCAT_V50_MODEL = 'allcat_v50_wmape_gbdt';
export const ALLCAT_V50_TIER_SYSTEM = 'AllCategory-WMAPE-GBDT-V50';

/** 分步长 V4.2 几何融合权重（近月更信任 V5 日级信号，中远月加大 V4.2 稳健锚定） */
export const V50_V42_BLEND_WEIGHTS = [0.15, 0.30, 0.40, 0.50, 0.50, 0.50] as const;

/** 分步长日级残差模型权重（仅作用于近端 k=0..2，彻底避免远月外推偏差） */
export const V50_DAILY_BLEND_WEIGHTS = [0.80, 0.55, 0.25, 0.0, 0.0, 0.0] as const;

const MAIN_TIERS = new Set<string>(['T1', 'T2', 'T3', 'T3P', 'T4A']);
const TIER_CODE: Record<string, number> = {
  T1: 1,
  T2: 2,
  T3: 3,
  T3P: 4,
  T4A: 5,
  T4B: 6,
  T99: 7,
};
const PLATFORM_CODES: Record<string, number> = {
  AMAZON: 1,
  WAYFAIR: 2,
  WALMART: 3,
  TIKTOK: 4,
  SHOPIFY: 5,
  TEMU: 6,
  OTTO: 7,
  EBAY: 8,
};

export const V50_FEATURES_STAGE1 = [
  'k',
  'targetMonth',
  'monthSin',
  'monthCos',
  'isQ4Peak',
  'tierCode',
  'isMainTier',
  'logRecencyAnchor',
  'logD6Fixed',
  'logMonthlyRev',
  'r_m1',
  'r_m2',
  'r_m3',
  'r_d2',
  'r_d3',
  'r_d6',
  'r_d12',
  'r_ewmaFast',
  'r_ewmaSlow',
  'r_med3',
  'r_med6',
  'm1_over_m2',
  'm1_over_d3',
  'm1_over_d6',
  'd3_over_d6',
  'd3_over_prev3',
  'd6_over_d12',
  'm1_over_peak12',
  'd3_over_peak12',
  'monthsSincePeak12',
  'declineStreak',
  'logSlope6m',
  'active3',
  'active6',
  'active12',
  'skuAgeMonths',
  'cv6',
  'zeroTailMonths',
  'maxOverMed6',
  'hasYoy',
  'r_yoyM0',
  'r_yoy3m',
  'skuYoyGrowth',
  'r_yoyScaled',
  'skuLastYearJump',
  'catSiRatio',
  'catSiM1Ratio',
  'pgSiRatio',
  'platSiRatio',
  'globalSiRatio',
  'catLastYearJump',
  'pgLastYearJump',
  'spuTrend3_6',
  'spuYoyGrowth',
  'skuShareInSpu',
  'skuShareDelta',
  'pgTrend3_6',
  'catTrend3_6',
  'peerPlatRatio',
  'isAmazon',
  'platformCode',
  'prodCatCode',
  'logUnitCost',
] as const;

export const V50_FEATURES_DAILY_EXTRA = [
  'r_d7',
  'r_d14',
  'r_d30',
  'r_d60',
  'r_d90',
  'r_unconstrained30',
  'r_unconstrained90',
  'r_trimmed30',
  'tailZeroDays',
  'zeroRunDays30',
  'zeroRunDays90',
  'activeDayRate30',
  'activeDayRate90',
  'last15OverPrev15',
  'maxDayRatio30',
  'dailyCv30',
  'd7_over_d14',
  'd14_over_d30',
  'd30_over_d90',
  'isTailStockout',
  'isRecoveredStockout',
  'stockoutRecoveryBoost',
] as const;

export const V50_FEATURES_STAGE2 = [
  ...V50_FEATURES_STAGE1,
  ...V50_FEATURES_DAILY_EXTRA,
  'stage1OverAnchor',
] as const;

export type V50SkuMeta = {
  id: string;
  code: string;
  name: string;
  spuId: string;
  topCat: string;
  projectGroup: string;
  prodCatCode: number;
  unitCost: number;
  logUnitCost: number;
};

export type V50DailyMetrics = {
  d7: number;
  d14: number;
  d30: number;
  d60: number;
  d90: number;
  unconstrained30: number;
  unconstrained90: number;
  trimmed30: number;
  tailZeroDays: number;
  zeroRunDays30: number;
  zeroRunDays90: number;
  activeDayRate30: number;
  activeDayRate90: number;
  last15OverPrev15: number;
  maxDayRatio30: number;
  dailyCv30: number;
  d7OverD14: number;
};

export type AllCatV50Factors = {
  model: typeof ALLCAT_V50_MODEL;
  ready: boolean;
  v42Daily: number;
  v5MonthlyRawDaily: number;
  v5MonthlyCalDaily: number;
  v5DailySignalDaily: number | null;
  v5PureDaily: number;
  calFactor: number;
  dailyBlendWeight: number;
  v42BlendWeight: number;
  multiplierVsV42: number;
  finalDaily: number;
};

export type AllCatV50Context = {
  ready: boolean;
  capMonthlyYmIdx: number;
  minYmIdx: number;
  totalMonths: number;
  daysByOff: Float64Array;
  dailyEpochMs: number;
  dailyCutoffDay: number;
  trainElapsedMs: number;
  trainRowsMain: number;
  trainRowsAll: number;
  trainRowsDaily: number;
  calMainByBand: [number, number]; // [k=0..1, k=2..5]
  calAllByBand: [number, number];
  /** 分步长 k=0..5 样本外校准系数（避免远月 k=4..5 共享 k=2 因子导致正偏） */
  calMainByK: [number, number, number, number, number, number];
  calAllByK: [number, number, number, number, number, number];
  /** Stage-2 日级残差模型样本外校准（[main, all] × k=0..2） */
  calDailyMainByK: [number, number, number];
  calDailyAllByK: [number, number, number];
  /** 样本外残差分位数区间比 [p10Ratio, p90Ratio]（key=`${tierCode}:${band}` 与 `main:${band}` / `all:${band}`） */
  intervalRatiosByKey: Map<string, [number, number]>;
  /** 同平台换号映射（successor `skuId|platform` -> predecessor `skuId`），仅做封顶历史补全 */
  lineageDonorBySkuPlat: Map<string, string>;
  modelMain: WmapeGbdtModel | null;
  modelAll: WmapeGbdtModel | null;
  modelDaily: WmapeGbdtModel | null;
  skuMeta: Map<string, V50SkuMeta>;
  monthlyBySkuPlat: Map<string, Float64Array>;
  monthlyBySkuAll: Map<string, Float64Array>;
  monthlyBySpu: Map<string, Float64Array>;
  monthlyByCat: Map<string, Float64Array>;
  monthlyByPg: Map<string, Float64Array>;
  monthlyByPlat: Map<string, Float64Array>;
  monthlyGlobal: Float64Array;
  regMonthlyByKey: Map<string, Float64Array>;
  skuPlatRegions: Map<string, Set<string>>;
  dailyByKey: Map<string, Int32Array>;
  firstDayByKey: Map<string, number>;
  firstFullDailyYmIdx: number;
  // Eval-time memoized caches (all strictly for capMonthlyYmIdx / dailyCutoffDay)
  stitchedCache: Map<string, Float64Array>;
  dailyMetricsCache: Map<string, V50DailyMetrics | null>;
  siTableCache: Map<string, Float64Array>;
  trendCache: Map<string, { trend3_6: number; yoyGrowth: number }>;
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Array<Record<string, unknown>> }).rows;
  }
  return [];
}

export function ymToIdx(year: number, month: number): number {
  return year * 12 + (month - 1);
}

export function idxToYm(idx: number): { year: number; month: number } {
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

/**
 * 确定截至 historyCapEnd 的最后一个**完整自然月**索引。
 * 若 historyCapEnd 是当月最后一天（如 2026-05-31），则包含当月；否则退回上一完整月（避免月中残缺月拉低月均）。
 */
export function resolveLastCompleteMonthlyYmIdx(historyCapEnd: Date): number {
  const y = historyCapEnd.getUTCFullYear();
  const m = historyCapEnd.getUTCMonth() + 1;
  const d = historyCapEnd.getUTCDate();
  const lastDay = daysInCalendarMonth(y, m);
  return d >= lastDay ? ymToIdx(y, m) : ymToIdx(y, m) - 1;
}

function toDateOnlyUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function prodCatCode(prodCat: string | null, category: string | null): number {
  const ch = (prodCat?.trim() || category?.trim() || '').charAt(0).toUpperCase();
  if (ch === 'A') return 1;
  if (ch === 'B') return 2;
  if (ch === 'C') return 3;
  if (ch === 'D') return 4;
  return 0;
}

function topCategory(category: string | null): string {
  if (!category) return '(none)';
  const parts = category
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return '(none)';
  return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0]!;
}

function fastTierCode(
  pCat: number,
  isAmazon: boolean,
  d6: number,
  active6: number,
  active2: number,
  cv6: number,
  trendRatio: number,
  m1: number,
): number {
  if (isAmazon && active2 === 2) {
    if (pCat === 1) {
      if (d6 >= 20 && active6 >= 6 && cv6 <= 0.65) return 1;
      if (d6 >= 10 && active6 >= 5 && cv6 <= 0.8) return 2;
      if (d6 >= 5 && active6 >= 5 && cv6 <= 0.95) return 3;
      if (d6 >= 3 && trendRatio >= 0.8 && cv6 <= 1.0 && m1 >= 0.35) return 5;
    } else if (pCat === 2) {
      if (d6 >= 18 && active6 >= 6 && cv6 <= 0.7) return 1;
      if (d6 >= 8 && active6 >= 5 && cv6 <= 0.9) return 2;
      if (d6 >= 3.5 && active6 >= 5 && cv6 <= 1.05) return 3;
      if (d6 >= 1.8 && trendRatio >= 0.8 && cv6 <= 1.0 && m1 >= 0.35) return 5;
    } else if (pCat === 3) {
      if (d6 >= 20 && active6 >= 6 && cv6 <= 0.65) return 1;
      if (d6 >= 8 && active6 >= 5 && cv6 <= 0.85) return 2;
      if (d6 >= 4 && active6 >= 5 && cv6 <= 0.95) return 3;
      if (d6 >= 2.2 && trendRatio >= 0.8 && cv6 <= 1.0 && m1 >= 0.35) return 5;
    } else if (pCat === 4) {
      if (d6 >= 2 && active6 >= 5 && cv6 <= 0.7 && trendRatio >= 0.8 && m1 >= 0.35) return 5;
    }
  } else if (!isAmazon && active2 === 2 && active6 >= 6) {
    if (pCat === 2 && d6 >= 6 && cv6 <= 0.55) return 4;
    if (pCat === 3 && d6 >= 8 && cv6 <= 0.5) return 4;
  }
  if ((active2 === 2 && active6 >= 2 && cv6 <= 1.25) || m1 >= 0.2) return 6;
  return 7;
}

/**
 * 去趋势环比链式季节指数（严格只使用 <= capYmIdx 的月销）。
 */
export function buildV50DetrendedSeasonalIndex(
  monthlyQty: Float64Array | undefined,
  minYmIdx: number,
  daysByOff: Float64Array,
  capYmIdx: number,
  shrinkK = 3000,
): Float64Array {
  const flat = new Float64Array(13);
  flat.fill(1);
  if (!monthlyQty) return flat;
  const capOff = Math.min(monthlyQty.length - 1, capYmIdx - minYmIdx);
  if (capOff < 10) return flat;
  const stepSum = new Float64Array(13);
  const stepN = new Int32Array(13);
  let sampleQty = 0;
  for (let off = 0; off <= capOff; off += 1) {
    sampleQty += monthlyQty[off]!;
    if (off === 0) continue;
    const curQ = monthlyQty[off]!;
    const prevQ = monthlyQty[off - 1]!;
    if (curQ <= 0 || prevQ <= 0) continue;
    const curDaily = curQ / daysByOff[off]!;
    const prevDaily = prevQ / daysByOff[off - 1]!;
    const month = ((minYmIdx + off) % 12) + 1;
    stepSum[month] = stepSum[month]! + clamp(Math.log(curDaily / prevDaily), -1.2, 1.2);
    stepN[month] = stepN[month]! + 1;
  }
  let covered = 0;
  const meanStep = new Float64Array(13);
  let annualDrift = 0;
  for (let m = 1; m <= 12; m += 1) {
    if (stepN[m]! > 0) {
      meanStep[m] = stepSum[m]! / stepN[m]!;
      covered += 1;
    }
    annualDrift += meanStep[m]!;
  }
  if (covered < 10) return flat;
  const monthlyDrift = annualDrift / 12;
  const logLevel = new Float64Array(13);
  logLevel[1] = 0;
  for (let m = 2; m <= 12; m += 1) {
    logLevel[m] = logLevel[m - 1]! + (meanStep[m]! - monthlyDrift);
  }
  let avgLog = 0;
  for (let m = 1; m <= 12; m += 1) avgLog += logLevel[m]!;
  avgLog /= 12;
  const w = sampleQty / (sampleQty + shrinkK);
  const byMonth = new Float64Array(13);
  byMonth[0] = 1;
  for (let m = 1; m <= 12; m += 1) {
    byMonth[m] = w * clamp(Math.exp(logLevel[m]! - avgLog), 0.55, 1.85) + (1 - w);
  }
  return byMonth;
}

function siRatio3m(byMonth: Float64Array, minYmIdx: number, capYmIdx: number, targetMonth: number): number {
  let s = 0;
  let n = 0;
  for (let lag = 0; lag < 3; lag += 1) {
    const ym = capYmIdx - lag;
    if (ym < minYmIdx) continue;
    s += byMonth[(ym % 12) + 1]!;
    n += 1;
  }
  const a = n > 0 ? s / n : 1;
  return clamp(a > 0 ? byMonth[targetMonth]! / a : 1, 0.55, 1.85);
}

function siRatio1m(byMonth: Float64Array, capYmIdx: number, targetMonth: number): number {
  const a = byMonth[(capYmIdx % 12) + 1]!;
  return clamp(a > 0 ? byMonth[targetMonth]! / a : 1, 0.55, 1.9);
}

function groupLastYearJump(
  monthlyQty: Float64Array | undefined,
  minYmIdx: number,
  daysByOff: Float64Array,
  capYmIdx: number,
  targetYmIdx: number,
): number {
  if (!monthlyQty) return 1;
  const yoyTgtOff = targetYmIdx - 12 - minYmIdx;
  const yoyCapOff = capYmIdx - 12 - minYmIdx;
  if (
    yoyTgtOff < 0 ||
    yoyCapOff < 0 ||
    yoyTgtOff >= monthlyQty.length ||
    yoyCapOff >= monthlyQty.length
  ) {
    return 1;
  }
  const qTgt = monthlyQty[yoyTgtOff]!;
  const qCap = monthlyQty[yoyCapOff]!;
  if (qTgt < 30 || qCap < 30) return 1;
  return clamp((qTgt / daysByOff[yoyTgtOff]!) / (qCap / daysByOff[yoyCapOff]!), 0.4, 2.5);
}

function computeGroupTrend(
  monthlyQty: Float64Array | undefined,
  minYmIdx: number,
  capYmIdx: number,
): { trend3_6: number; yoyGrowth: number } {
  if (!monthlyQty) return { trend3_6: 1, yoyGrowth: 1 };
  let q3 = 0;
  let q6 = 0;
  let qYoy3 = 0;
  for (let lag = 0; lag < 6; lag += 1) {
    const off = capYmIdx - lag - minYmIdx;
    if (off >= 0 && off < monthlyQty.length) {
      const q = monthlyQty[off]!;
      q6 += q;
      if (lag < 3) q3 += q;
    }
    if (lag < 3) {
      const yoyOff = capYmIdx - 12 - lag - minYmIdx;
      if (yoyOff >= 0 && yoyOff < monthlyQty.length) qYoy3 += monthlyQty[yoyOff]!;
    }
  }
  const d3 = q3 / 91;
  const d6 = q6 / 182;
  return {
    trend3_6: d6 > 0 ? clamp((d3 + 0.5) / (d6 + 0.5), 0.4, 2.5) : 1,
    yoyGrowth: qYoy3 > 20 ? clamp((q3 + 10) / (qYoy3 + 10), 0.35, 2.5) : 1,
  };
}

export function computeV50DailyMetrics(
  dailyMap: Int32Array | undefined,
  cutoffDay: number,
  firstSaleDay: number,
): V50DailyMetrics | null {
  if (!dailyMap || cutoffDay < 25) return null;
  const safeCut = Math.min(cutoffDay, dailyMap.length - 1);
  if (safeCut < 25) return null;
  const start90 = Math.max(0, safeCut - 89);
  const start60 = Math.max(0, safeCut - 59);
  const start30 = Math.max(0, safeCut - 29);
  const start15 = Math.max(0, safeCut - 14);
  const start14 = Math.max(0, safeCut - 13);
  const start7 = Math.max(0, safeCut - 6);

  let q7 = 0;
  let q14 = 0;
  let q30 = 0;
  let q60 = 0;
  let q90 = 0;
  let qLast15 = 0;
  let qPrev15 = 0;
  let active30 = 0;
  let active90 = 0;
  let maxDay30 = 0;
  let sumSq30 = 0;
  const effStart90 = Math.max(start90, firstSaleDay);
  const effStart30 = Math.max(start30, firstSaleDay);
  let curRun90 = 0;
  let zeroRunDays90 = 0;
  let curRun30 = 0;
  let zeroRunDays30 = 0;
  const vals30: number[] = [];

  for (let d = start90; d <= safeCut; d += 1) {
    const q = dailyMap[d] ?? 0;
    q90 += q;
    if (q > 0) active90 += 1;
    if (d >= start60) q60 += q;
    if (d >= start30) {
      q30 += q;
      vals30.push(q);
      sumSq30 += q * q;
      if (q > 0) active30 += 1;
      if (q > maxDay30) maxDay30 = q;
    }
    if (d >= start15) qLast15 += q;
    else if (d >= start30) qPrev15 += q;
    if (d >= start14) q14 += q;
    if (d >= start7) q7 += q;

    if (d >= effStart90) {
      if (q <= 0) curRun90 += 1;
      else {
        if (curRun90 >= 5) zeroRunDays90 += curRun90;
        curRun90 = 0;
      }
    }
    if (d >= effStart30) {
      if (q <= 0) curRun30 += 1;
      else {
        if (curRun30 >= 5) zeroRunDays30 += curRun30;
        curRun30 = 0;
      }
    }
  }
  if (curRun90 >= 5) zeroRunDays90 += curRun90;
  if (curRun30 >= 5) zeroRunDays30 += curRun30;

  let tailZeroDays = 0;
  for (let d = safeCut; d >= effStart90; d -= 1) {
    if ((dailyMap[d] ?? 0) > 0) break;
    tailZeroDays += 1;
  }

  const len90 = safeCut - start90 + 1;
  const len60 = safeCut - start60 + 1;
  const len30 = safeCut - start30 + 1;
  const d7 = q7 / Math.max(1, safeCut - start7 + 1);
  const d14 = q14 / Math.max(1, safeCut - start14 + 1);
  const d30 = q30 / Math.max(1, len30);
  const d60 = q60 / Math.max(1, len60);
  const d90 = q90 / Math.max(1, len90);

  const unconstrained30 = d30 > 0 ? Math.min(d30 * 2.0, q30 / Math.max(10, len30 - zeroRunDays30)) : 0;
  const unconstrained90 = d90 > 0 ? Math.min(d90 * 2.0, q90 / Math.max(20, len90 - zeroRunDays90)) : 0;

  vals30.sort((a, b) => a - b);
  const trimCount = vals30.length >= 20 ? 3 : 0;
  let trimSum = 0;
  for (let i = 0; i < vals30.length - trimCount; i += 1) trimSum += vals30[i]!;
  const trimmed30 = vals30.length > trimCount ? trimSum / (vals30.length - trimCount) : d30;
  const variance30 = len30 > 1 ? Math.max(0, sumSq30 / len30 - d30 * d30) : 0;

  return {
    d7,
    d14,
    d30,
    d60,
    d90,
    unconstrained30,
    unconstrained90,
    trimmed30,
    tailZeroDays,
    zeroRunDays30,
    zeroRunDays90,
    activeDayRate30: active30 / Math.max(1, len30),
    activeDayRate90: active90 / Math.max(1, len90),
    last15OverPrev15: clamp((qLast15 / 15 + 0.1) / (qPrev15 / 15 + 0.1), 0.15, 5.0),
    maxDayRatio30: d30 > 0 ? clamp(maxDay30 / d30, 0, 15) : 0,
    dailyCv30: d30 > 0 ? clamp(Math.sqrt(variance30) / d30, 0, 6) : 0,
    d7OverD14: clamp((d7 + 0.1) / (d14 + 0.1), 0.1, 5),
  };
}

export function buildV50FeatureVector(params: {
  series: Float64Array;
  minYmIdx: number;
  daysByOff: Float64Array;
  capYmIdx: number;
  targetYmIdx: number;
  k: number;
  meta: V50SkuMeta;
  platform: string;
  catSiTable: Float64Array;
  pgSiTable: Float64Array;
  platSiTable: Float64Array;
  globSiTable: Float64Array;
  catJump: number;
  pgJump: number;
  spuTrend: { trend3_6: number; yoyGrowth: number };
  spuMonthly?: Float64Array;
  pgTrend: { trend3_6: number; yoyGrowth: number };
  catTrend: { trend3_6: number; yoyGrowth: number };
  skuAllPlatMonthly?: Float64Array;
  dailyMetrics?: V50DailyMetrics | null;
  knownTierCode?: number | null;
}): { anchor: number; tierCode: number; featsA: number[]; dailyFeats: number[] | null } | null {
  const { series, minYmIdx, daysByOff, capYmIdx, targetYmIdx, k, meta, platform } = params;
  const capOff = Math.min(series.length - 1, capYmIdx - minYmIdx);
  if (capOff < 0) return null;

  let firstActiveOff = -1;
  for (let off = 0; off <= capOff; off += 1) {
    if (series[off]! > 0) {
      firstActiveOff = off;
      break;
    }
  }
  if (firstActiveOff < 0) return null;
  const skuAgeMonths = Math.min(36, capOff - firstActiveOff + 1);

  let q1 = 0;
  let q2 = 0;
  let q3 = 0;
  let q6 = 0;
  let q12 = 0;
  let prev3Q = 0;
  let d1Days = 0;
  let d2Days = 0;
  let d3Days = 0;
  let d6Days = 0;
  let d12Days = 0;
  let prev3Days = 0;
  let f6Days = 0;
  let act2 = 0;
  let act3 = 0;
  let act6 = 0;
  let act12 = 0;
  let peak12 = 0;
  let monthsSincePeak12 = 0;
  const rates6: number[] = [];

  for (let lag = 0; lag < 12; lag += 1) {
    const off = capOff - lag;
    const days = off >= 0 && off < daysByOff.length ? daysByOff[off]! : 30.4;
    if (lag < 6) f6Days += days;
    if (off < 0 || off < firstActiveOff) continue;
    const q = series[off]!;
    const rate = q / days;
    if (rate > peak12) {
      peak12 = rate;
      monthsSincePeak12 = lag;
    }
    q12 += q;
    d12Days += days;
    if (q > 0) act12 += 1;
    if (lag < 6) {
      q6 += q;
      d6Days += days;
      if (q > 0) act6 += 1;
      rates6.push(rate);
    }
    if (lag < 3) {
      q3 += q;
      d3Days += days;
      if (q > 0) act3 += 1;
    } else if (lag < 6) {
      prev3Q += q;
      prev3Days += days;
    }
    if (lag < 2) {
      q2 += q;
      d2Days += days;
      if (q > 0) act2 += 1;
    }
    if (lag === 0) {
      q1 = q;
      d1Days = days;
    }
  }

  const m1 = d1Days > 0 ? q1 / d1Days : 0;
  const m2 = rates6.length > 1 ? rates6[1]! : m1;
  const m3 = rates6.length > 2 ? rates6[2]! : m2;
  const d2 = d2Days > 0 ? q2 / d2Days : m1;
  const d3 = d3Days > 0 ? q3 / d3Days : m1;
  const d6 = d6Days > 0 ? q6 / d6Days : d3;
  const d12 = d12Days > 0 ? q12 / d12Days : d6;
  const d6Fixed = f6Days > 0 ? q6 / f6Days : 0;
  const prev3Daily = prev3Days > 0 ? prev3Q / prev3Days : d3;

  let declineStreak = 0;
  for (let i = 0; i + 1 < rates6.length; i += 1) {
    if (rates6[i]! < rates6[i + 1]! * 0.96) declineStreak += 1;
    else break;
  }

  let logSlope6m = 0;
  if (rates6.length >= 3) {
    const n = rates6.length;
    const xMean = (n - 1) / 2;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i += 1) {
      const x = i - xMean;
      const y = Math.log(rates6[n - 1 - i]! + 0.1);
      num += x * y;
      den += x * x;
    }
    logSlope6m = den > 0 ? clamp(num / den, -1.0, 1.0) : 0;
  }

  const r3Sorted = rates6.slice(0, 3).sort((a, b) => a - b);
  const med3 =
    r3Sorted.length === 0
      ? 0
      : r3Sorted.length === 2
        ? (r3Sorted[0]! + r3Sorted[1]!) * 0.5
        : r3Sorted[r3Sorted.length >>> 1]!;
  const r6Sorted = [...rates6].sort((a, b) => a - b);
  const med6 =
    r6Sorted.length === 0
      ? 0
      : r6Sorted.length % 2 === 1
        ? r6Sorted[r6Sorted.length >>> 1]!
        : (r6Sorted[(r6Sorted.length >>> 1) - 1]! + r6Sorted[r6Sorted.length >>> 1]!) * 0.5;
  const max6 = r6Sorted.length > 0 ? r6Sorted[r6Sorted.length - 1]! : 0;

  let mean6 = 0;
  for (let i = 0; i < rates6.length; i += 1) mean6 += rates6[i]!;
  mean6 = rates6.length > 0 ? mean6 / rates6.length : 0;
  let var6 = 0;
  for (let i = 0; i < rates6.length; i += 1) {
    const diff = rates6[i]! - mean6;
    var6 += diff * diff;
  }
  const cv6 =
    rates6.length >= 2 && mean6 > 0 ? clamp(Math.sqrt(var6 / (rates6.length - 1)) / mean6, 0, 5) : 0;

  const histStartOff = Math.max(firstActiveOff, capOff - 11);
  let ewmaFast = series[histStartOff]! / daysByOff[histStartOff]!;
  let ewmaSlow = ewmaFast;
  for (let off = histStartOff + 1; off <= capOff; off += 1) {
    const rate = series[off]! / daysByOff[off]!;
    ewmaFast = 0.55 * rate + 0.45 * ewmaFast;
    ewmaSlow = 0.22 * rate + 0.78 * ewmaSlow;
  }

  let zeroTailMonths = 0;
  for (let off = capOff; off >= firstActiveOff; off -= 1) {
    if (series[off]! > 0) break;
    zeroTailMonths += 1;
  }

  let anchor = 0.45 * ewmaFast + 0.30 * m1 + 0.25 * d3;
  if (anchor <= 1e-4) {
    anchor = Math.max(d6, d12, params.dailyMetrics?.d30 ?? 0, params.dailyMetrics?.d90 ?? 0);
  }
  if (anchor <= 1e-4) return null;

  const isAmazon = platform === 'AMAZON';
  const trendRatio = prev3Daily > 0 ? d3 / prev3Daily : 1;
  const tierCode =
    params.knownTierCode ??
    fastTierCode(meta.prodCatCode, isAmazon, d6Fixed, act6, act2, cv6, trendRatio, m1);
  const isMainTier = tierCode <= 5 ? 1 : 0;

  const tm = (targetYmIdx % 12) + 1;
  const yoyM0Off = targetYmIdx - 12 - minYmIdx;
  const yoyCapOff = capYmIdx - 12 - minYmIdx;
  const yoyM0 =
    yoyM0Off >= 0 && yoyM0Off <= capOff ? series[yoyM0Off]! / daysByOff[yoyM0Off]! : 0;
  const yoyCap =
    yoyCapOff >= 0 && yoyCapOff <= capOff ? series[yoyCapOff]! / daysByOff[yoyCapOff]! : 0;
  const hasYoy = yoyM0 > 0 ? 1 : 0;
  const skuLastYearJump = yoyM0 > 0.1 && yoyCap > 0.1 ? clamp(yoyM0 / yoyCap, 0.25, 3.5) : 1.0;

  let yoy3mSum = 0;
  let yoy3mN = 0;
  for (let d = -1; d <= 1; d += 1) {
    const off = yoyM0Off + d;
    if (off >= 0 && off <= capOff) {
      yoy3mSum += series[off]! / daysByOff[off]!;
      yoy3mN += 1;
    }
  }
  const yoy3m = yoy3mN > 0 ? yoy3mSum / yoy3mN : 0;

  let yoyD3Q = 0;
  let yoyD3Days = 0;
  for (let lag = 0; lag < 3; lag += 1) {
    const off = capOff - 12 - lag;
    if (off >= 0 && off <= capOff) {
      yoyD3Q += series[off]!;
      yoyD3Days += daysByOff[off]!;
    }
  }
  const yoyD3 = yoyD3Days > 0 ? yoyD3Q / yoyD3Days : 0;
  const skuYoyGrowth = yoyD3 > 0.05 ? clamp((d3 + 0.1) / (yoyD3 + 0.1), 0.25, 3.5) : 1.0;

  const catSiRatio = siRatio3m(params.catSiTable, minYmIdx, capYmIdx, tm);
  const catSiM1Ratio = siRatio1m(params.catSiTable, capYmIdx, tm);
  const pgSiRatio = siRatio3m(params.pgSiTable, minYmIdx, capYmIdx, tm);
  const platSiRatio = siRatio3m(params.platSiTable, minYmIdx, capYmIdx, tm);
  const globalSiRatio = siRatio3m(params.globSiTable, minYmIdx, capYmIdx, tm);
  const yoyScaled = hasYoy ? yoyM0 * clamp(skuYoyGrowth, 0.35, 2.5) : anchor * catSiRatio;

  let skuShareInSpu = 1;
  let skuShareDelta = 0;
  if (params.spuMonthly) {
    let spu3 = 0;
    let spuPrev3 = 0;
    for (let lag = 0; lag < 3; lag += 1) {
      if (capOff - lag >= 0 && capOff - lag < params.spuMonthly.length) {
        spu3 += params.spuMonthly[capOff - lag]!;
      }
      if (capOff - 3 - lag >= 0 && capOff - 3 - lag < params.spuMonthly.length) {
        spuPrev3 += params.spuMonthly[capOff - 3 - lag]!;
      }
    }
    if (spu3 > 0) skuShareInSpu = clamp(q3 / spu3, 0, 1);
    const prevShare = spuPrev3 > 0 ? clamp(prev3Q / spuPrev3, 0, 1) : skuShareInSpu;
    skuShareDelta = skuShareInSpu - prevShare;
  }

  let peerPlatRatio = 0;
  if (params.skuAllPlatMonthly) {
    let all3 = 0;
    for (let lag = 0; lag < 3; lag += 1) {
      if (capOff - lag >= 0 && capOff - lag < params.skuAllPlatMonthly.length) {
        all3 += params.skuAllPlatMonthly[capOff - lag]!;
      }
    }
    const peer3 = Math.max(0, all3 - q3);
    peerPlatRatio = q3 > 0 ? clamp(peer3 / q3, 0, 10) : peer3 > 0 ? 5 : 0;
  }

  const angle = (2 * Math.PI * tm) / 12;
  const isQ4Peak = tm === 11 || tm === 12 ? 1 : tm === 7 || tm === 10 ? 0.5 : 0;
  const logMonthlyRev = Math.log(anchor * 30 * (meta.unitCost + 1) + 1);

  const featsA = [
    k,
    tm,
    Math.sin(angle),
    Math.cos(angle),
    isQ4Peak,
    tierCode,
    isMainTier,
    Math.log(anchor + 0.05),
    Math.log(d6Fixed + 0.05),
    logMonthlyRev,
    clamp(m1 / anchor, 0, 5),
    clamp(m2 / anchor, 0, 5),
    clamp(m3 / anchor, 0, 5),
    clamp(d2 / anchor, 0, 5),
    clamp(d3 / anchor, 0, 5),
    clamp(d6 / anchor, 0, 5),
    clamp(d12 / anchor, 0, 5),
    clamp(ewmaFast / anchor, 0, 5),
    clamp(ewmaSlow / anchor, 0, 5),
    clamp(med3 / anchor, 0, 5),
    clamp(med6 / anchor, 0, 5),
    clamp((m1 + 0.1) / (m2 + 0.1), 0.1, 5),
    clamp((m1 + 0.1) / (d3 + 0.1), 0.1, 5),
    clamp((m1 + 0.1) / (d6 + 0.1), 0.1, 5),
    clamp((d3 + 0.1) / (d6 + 0.1), 0.1, 5),
    clamp((d3 + 0.1) / (prev3Daily + 0.1), 0.1, 5),
    clamp((d6 + 0.1) / (d12 + 0.1), 0.1, 5),
    peak12 > 0 ? clamp(m1 / peak12, 0, 1.5) : 1,
    peak12 > 0 ? clamp(d3 / peak12, 0, 1.5) : 1,
    monthsSincePeak12,
    declineStreak,
    logSlope6m,
    act3,
    act6,
    act12,
    skuAgeMonths,
    cv6,
    zeroTailMonths,
    clamp((max6 + 0.05) / (med6 + 0.05), 0.5, 10),
    hasYoy,
    clamp(yoyM0 / anchor, 0, 6),
    clamp(yoy3m / anchor, 0, 6),
    skuYoyGrowth,
    clamp(yoyScaled / anchor, 0, 6),
    skuLastYearJump,
    catSiRatio,
    catSiM1Ratio,
    pgSiRatio,
    platSiRatio,
    globalSiRatio,
    params.catJump,
    params.pgJump,
    params.spuTrend.trend3_6,
    params.spuTrend.yoyGrowth,
    skuShareInSpu,
    skuShareDelta,
    params.pgTrend.trend3_6,
    params.catTrend.trend3_6,
    peerPlatRatio,
    isAmazon ? 1 : 0,
    PLATFORM_CODES[platform] ?? 9,
    meta.prodCatCode,
    meta.logUnitCost,
  ];

  let dailyFeats: number[] | null = null;
  if (params.dailyMetrics) {
    const dm = params.dailyMetrics;
    const isTailStockout = dm.tailZeroDays >= 7 && dm.d90 >= 1 ? 1 : 0;
    const isRecoveredStockout = dm.tailZeroDays <= 3 && dm.zeroRunDays90 >= 7 && dm.d90 >= 1 ? 1 : 0;
    const stockoutRecoveryBoost =
      isRecoveredStockout && dm.d90 > 0 ? clamp(dm.unconstrained90 / dm.d90, 1, 2.0) : 1.0;
    dailyFeats = [
      clamp(dm.d7 / anchor, 0, 6),
      clamp(dm.d14 / anchor, 0, 6),
      clamp(dm.d30 / anchor, 0, 6),
      clamp(dm.d60 / anchor, 0, 6),
      clamp(dm.d90 / anchor, 0, 6),
      clamp(dm.unconstrained30 / anchor, 0, 6),
      clamp(dm.unconstrained90 / anchor, 0, 6),
      clamp(dm.trimmed30 / anchor, 0, 6),
      dm.tailZeroDays,
      dm.zeroRunDays30,
      dm.zeroRunDays90,
      dm.activeDayRate30,
      dm.activeDayRate90,
      dm.last15OverPrev15,
      dm.maxDayRatio30,
      dm.dailyCv30,
      dm.d7OverD14,
      clamp((dm.d14 + 0.1) / (dm.d30 + 0.1), 0.1, 5),
      clamp((dm.d30 + 0.1) / (dm.d90 + 0.1), 0.1, 5),
      isTailStockout,
      isRecoveredStockout,
      stockoutRecoveryBoost,
    ];
  }

  return { anchor, tierCode, featsA, dailyFeats };
}

/**
 * 确定性分层抽样，将训练集限制在 <= maxRows（100% 保留近端与核心行，控制生产训练耗时在 ~15s）。
 */
function capIndicesDeterministic(
  indices: number[],
  priorityFlag: (idx: number) => boolean,
  maxRows: number,
): number[] {
  if (indices.length <= maxRows) return indices;
  const priority: number[] = [];
  const rest: number[] = [];
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i]!;
    if (priorityFlag(idx)) priority.push(idx);
    else rest.push(idx);
  }
  const keepList: number[] = [];
  if (priority.length <= maxRows) {
    for (let i = 0; i < priority.length; i += 1) keepList.push(priority[i]!);
    const remain = maxRows - priority.length;
    if (remain > 0 && rest.length > 0) {
      const step = rest.length / remain;
      for (let i = 0; i < remain; i += 1) keepList.push(rest[Math.floor(i * step)]!);
    }
  } else {
    const step = priority.length / maxRows;
    for (let i = 0; i < maxRows; i += 1) keepList.push(priority[Math.floor(i * step)]!);
  }
  return keepList;
}

/**
 * 纯函数：将 V5 预测与 V4.2 按步长几何融合并套用护栏。
 */
export function combineV50WithV42(input: {
  v42Daily: number;
  v5MonthlyCalDaily: number;
  v5DailySignalDaily: number | null;
  horizonIndex: number;
  tier: AllCatV41Tier;
}): {
  v5PureDaily: number;
  dailyBlendWeight: number;
  v42BlendWeight: number;
  finalDaily: number;
} {
  const k = Math.max(0, Math.min(5, Math.floor(input.horizonIndex)));
  const dailyW = input.v5DailySignalDaily != null ? V50_DAILY_BLEND_WEIGHTS[k]! : 0;
  const v5Pure = Math.max(
    0,
    dailyW > 0 && input.v5DailySignalDaily != null
      ? dailyW * input.v5DailySignalDaily + (1 - dailyW) * input.v5MonthlyCalDaily
      : input.v5MonthlyCalDaily,
  );
  const wV42Base = V50_V42_BLEND_WEIGHTS[k]!;
  // T3P 非亚马逊层 V4.2 存在系统性 +50% 正偏，适度降低 V4.2 融合权重（0.65×）以兼顾偏差收敛与小样本稳定性
  const wV42 = input.tier === 'T3P' ? round4(wV42Base * 0.65) : wV42Base;
  if (input.v42Daily <= 0) {
    return {
      v5PureDaily: roundDaily(v5Pure),
      dailyBlendWeight: dailyW,
      v42BlendWeight: wV42,
      finalDaily: 0,
    };
  }
  const rawFinal =
    v5Pure > 0
      ? Math.pow(v5Pure, 1 - wV42) * Math.pow(input.v42Daily, wV42)
      : input.v42Daily * wV42;
  const isMain = MAIN_TIERS.has(input.tier);
  const lo = input.v42Daily * (isMain ? 0.25 : 0.2);
  const hi = input.v42Daily * (isMain ? 3.0 : 4.0);
  return {
    v5PureDaily: roundDaily(v5Pure),
    dailyBlendWeight: dailyW,
    v42BlendWeight: wV42,
    finalDaily: roundDaily(clamp(rawFinal, lo, hi)),
  };
}

function emptyV50Context(capMonthlyYmIdx: number, minYmIdx: number): AllCatV50Context {
  const totalMonths = Math.max(1, capMonthlyYmIdx - minYmIdx + 1);
  return {
    ready: false,
    capMonthlyYmIdx,
    minYmIdx,
    totalMonths,
    daysByOff: new Float64Array(totalMonths),
    dailyEpochMs: 0,
    dailyCutoffDay: 0,
    trainElapsedMs: 0,
    trainRowsMain: 0,
    trainRowsAll: 0,
    trainRowsDaily: 0,
    calMainByBand: [1, 1],
    calAllByBand: [1, 1],
    calMainByK: [1, 1, 1, 1, 1, 1],
    calAllByK: [1, 1, 1, 1, 1, 1],
    calDailyMainByK: [1, 1, 1],
    calDailyAllByK: [1, 1, 1],
    intervalRatiosByKey: new Map(),
    lineageDonorBySkuPlat: new Map(),
    modelMain: null,
    modelAll: null,
    modelDaily: null,
    skuMeta: new Map(),
    monthlyBySkuPlat: new Map(),
    monthlyBySkuAll: new Map(),
    monthlyBySpu: new Map(),
    monthlyByCat: new Map(),
    monthlyByPg: new Map(),
    monthlyByPlat: new Map(),
    monthlyGlobal: new Float64Array(totalMonths),
    regMonthlyByKey: new Map(),
    skuPlatRegions: new Map(),
    dailyByKey: new Map(),
    firstDayByKey: new Map(),
    firstFullDailyYmIdx: capMonthlyYmIdx + 1,
    stitchedCache: new Map(),
    dailyMetricsCache: new Map(),
    siTableCache: new Map(),
    trendCache: new Map(),
  };
}

/**
 * 构建并训练 V5.0 全局上下文（严格截止 `<= historyCapEnd`，零未来泄漏）。
 */
export async function buildAllCatV50Context(input: {
  historyCapEnd: Date;
  regionMappingTables?: RegionMappingTables;
}): Promise<AllCatV50Context> {
  const startedAt = Date.now();
  const capMonthlyYmIdx = resolveLastCompleteMonthlyYmIdx(input.historyCapEnd);
  const minYmIdx = capMonthlyYmIdx - 35; // 最多回看 36 个完整月（约 3 年）
  const totalMonths = capMonthlyYmIdx - minYmIdx + 1;
  const daysByOff = new Float64Array(totalMonths);
  for (let off = 0; off < totalMonths; off += 1) {
    const { year, month } = idxToYm(minYmIdx + off);
    daysByOff[off] = daysInCalendarMonth(year, month);
  }

  const minYm = idxToYm(minYmIdx);
  const capYm = idxToYm(capMonthlyYmIdx);
  const minYmNum = minYm.year * 100 + minYm.month;
  const capYmNum = capYm.year * 100 + capYm.month;

  const dailyLookbackStart = new Date(
    Date.UTC(
      input.historyCapEnd.getUTCFullYear(),
      input.historyCapEnd.getUTCMonth(),
      input.historyCapEnd.getUTCDate() - 365,
    ),
  );
  const dailyEpochMs = Date.UTC(
    dailyLookbackStart.getUTCFullYear(),
    dailyLookbackStart.getUTCMonth(),
    dailyLookbackStart.getUTCDate(),
  );
  const dailyCutoffMs = Date.UTC(
    input.historyCapEnd.getUTCFullYear(),
    input.historyCapEnd.getUTCMonth(),
    input.historyCapEnd.getUTCDate(),
  );
  const dailyCutoffDay = Math.max(0, Math.floor((dailyCutoffMs - dailyEpochMs) / 86_400_000));
  const dailyFromStr = toDateOnlyUtc(dailyLookbackStart);
  const dailyToStr = toDateOnlyUtc(input.historyCapEnd);

  const tables = input.regionMappingTables ?? (await loadRegionMappingTables(db));

  const [skuRes, moRes, dayRes] = await Promise.all([
    db.execute(sql`
      SELECT id,
             coalesce(code, '') AS code,
             coalesce(trim(name), '') AS name,
             coalesce(spu_id::text, id::text) AS spu_id,
             coalesce(category, '') AS category,
             coalesce(product_category, '') AS product_category,
             coalesce(project_group, '') AS project_group,
             coalesce(unit_cost::float8, 0) AS unit_cost
      FROM skus
    `),
    db.execute(sql`
      SELECT sku_id,
             upper(coalesce(nullif(trim(channel), ''), 'UNKNOWN')) AS platform,
             sale_year,
             month,
             sum(qty_sold)::int AS qty
      FROM sales_history_monthly
      WHERE sale_year * 100 + month BETWEEN ${minYmNum} AND ${capYmNum}
      GROUP BY 1, 2, 3, 4
    `),
    db.execute(sql`
      SELECT sku_id,
             upper(coalesce(nullif(trim(channel), ''), 'UNKNOWN')) AS platform,
             sales_region,
             station,
             (sale_date - ${dailyFromStr}::date)::int AS day_off,
             sum(qty_sold)::int AS qty
      FROM sales_history
      WHERE sale_date >= ${dailyFromStr}::date
        AND sale_date <= ${dailyToStr}::date
      GROUP BY 1, 2, 3, 4, 5
    `),
  ]);

  const skuMeta = new Map<string, V50SkuMeta>();
  for (const r of rowsOf(skuRes)) {
    const id = String(r.id);
    const cat = String(r.category || '');
    const cost = Math.max(0, Number(r.unit_cost) || 0);
    skuMeta.set(id, {
      id,
      code: String(r.code || ''),
      name: String(r.name || ''),
      spuId: String(r.spu_id || id),
      topCat: topCategory(cat),
      projectGroup: String(r.project_group || '(none)'),
      prodCatCode: prodCatCode(String(r.product_category || ''), cat),
      unitCost: cost,
      logUnitCost: Math.log(cost + 1),
    });
  }

  const addTo = (map: Map<string, Float64Array>, key: string, off: number, qty: number) => {
    let arr = map.get(key);
    if (!arr) {
      arr = new Float64Array(totalMonths);
      map.set(key, arr);
    }
    arr[off] = arr[off]! + qty;
  };

  const monthlyBySkuPlat = new Map<string, Float64Array>();
  const monthlyBySkuAll = new Map<string, Float64Array>();
  const monthlyBySpu = new Map<string, Float64Array>();
  const monthlyByCat = new Map<string, Float64Array>();
  const monthlyByPg = new Map<string, Float64Array>();
  const monthlyByPlat = new Map<string, Float64Array>();
  const monthlyGlobal = new Float64Array(totalMonths);

  const lineageSaleRows: LineageSaleRow[] = [];
  for (const r of rowsOf(moRes)) {
    const skuId = String(r.sku_id);
    const plat = String(r.platform);
    const saleYear = Number(r.sale_year);
    const month = Number(r.month);
    const off = ymToIdx(saleYear, month) - minYmIdx;
    const qty = Number(r.qty) || 0;
    if (off < 0 || off >= totalMonths || qty <= 0) continue;
    addTo(monthlyBySkuPlat, `${skuId}|${plat}`, off, qty);
    addTo(monthlyBySkuAll, skuId, off, qty);
    monthlyGlobal[off] = monthlyGlobal[off]! + qty;
    addTo(monthlyByPlat, plat, off, qty);
    const meta = skuMeta.get(skuId);
    if (meta) {
      addTo(monthlyBySpu, meta.spuId, off, qty);
      addTo(monthlyByCat, meta.topCat, off, qty);
      addTo(monthlyByPg, meta.projectGroup, off, qty);
      if (meta.name) {
        lineageSaleRows.push({
          skuId,
          code: meta.code,
          name: meta.name,
          channel: plat,
          saleYear,
          month,
          qtySold: qty,
        });
      }
    }
  }

  // 严格无泄漏同平台换号识别（仅依据 <= capMonthlyYmIdx 的近 6 个完整月窗口）
  const lineageWinStart = idxToYm(Math.max(minYmIdx, capMonthlyYmIdx - 5));
  const lineageIndex = buildSkuLineage({
    rows: lineageSaleRows,
    historyCapEnd: input.historyCapEnd,
    windowStart: { year: lineageWinStart.year, month: lineageWinStart.month },
    windowEnd: { year: capYm.year, month: capYm.month },
  });
  const lineageDonorBySkuPlat = new Map<string, string>();
  for (const spKey of monthlyBySkuPlat.keys()) {
    const sep = spKey.indexOf('|');
    const skuId = spKey.slice(0, sep);
    const channel = spKey.slice(sep + 1);
    const note = lineageIndex.noteFor({ skuId, channel });
    if (note?.role === 'successor' && note.related[0]?.skuId) {
      lineageDonorBySkuPlat.set(spKey, note.related[0].skuId);
    }
  }

  const dailyByKey = new Map<string, Int32Array>();
  const firstDayByKey = new Map<string, number>();
  const regMonthlyByKey = new Map<string, Float64Array>();
  const skuPlatRegions = new Map<string, Set<string>>();
  let minDailyDayOff = dailyCutoffDay;

  for (const r of rowsOf(dayRes)) {
    const skuId = String(r.sku_id);
    const plat = String(r.platform);
    const reg = resolveSalesRowRegion(
      { salesRegion: r.sales_region as string | null, station: r.station as string | null },
      tables,
    );
    const dayOff = Number(r.day_off);
    const qty = Number(r.qty) || 0;
    if (dayOff < 0 || dayOff > dailyCutoffDay || qty <= 0) continue;
    if (dayOff < minDailyDayOff) minDailyDayOff = dayOff;
    const key = `${skuId}|${reg}|${plat}`;
    let dArr = dailyByKey.get(key);
    if (!dArr) {
      dArr = new Int32Array(dailyCutoffDay + 1);
      dailyByKey.set(key, dArr);
      firstDayByKey.set(key, dayOff);
    } else if (dayOff < firstDayByKey.get(key)!) {
      firstDayByKey.set(key, dayOff);
    }
    dArr[dayOff] = dArr[dayOff]! + qty;
    const dt = new Date(dailyEpochMs + dayOff * 86_400_000);
    const ymOff = ymToIdx(dt.getUTCFullYear(), dt.getUTCMonth() + 1) - minYmIdx;
    if (ymOff >= 0 && ymOff < totalMonths) {
      addTo(regMonthlyByKey, key, ymOff, qty);
    }
    const spKey = `${skuId}|${plat}`;
    let rSet = skuPlatRegions.get(spKey);
    if (!rSet) {
      rSet = new Set();
      skuPlatRegions.set(spKey, rSet);
    }
    rSet.add(reg);
  }

  if (monthlyBySkuPlat.size < 30) {
    console.warn(`[forecast-v50] monthly history too sparse (${monthlyBySkuPlat.size} series); fallback to V4.2`);
    return emptyV50Context(capMonthlyYmIdx, minYmIdx);
  }

  // 最早完整日销月（如果首条日销不在月初 1 日，则次月才是第一个完整日销月）
  const minDailyDt = new Date(dailyEpochMs + minDailyDayOff * 86_400_000);
  const firstFullDailyYmIdx =
    minDailyDt.getUTCDate() <= 2
      ? ymToIdx(minDailyDt.getUTCFullYear(), minDailyDt.getUTCMonth() + 1)
      : ymToIdx(minDailyDt.getUTCFullYear(), minDailyDt.getUTCMonth() + 1) + 1;

  const siTableCache = new Map<string, Float64Array>();
  const trendCache = new Map<string, { trend3_6: number; yoyGrowth: number }>();

  const getSiTable = (
    prefix: string,
    map: Map<string, Float64Array> | null,
    key: string,
    cYm: number,
    shrinkK: number,
  ): Float64Array => {
    const ck = `${prefix}|${key}|${cYm}`;
    const hit = siTableCache.get(ck);
    if (hit) return hit;
    const val = buildV50DetrendedSeasonalIndex(
      map ? map.get(key) : monthlyGlobal,
      minYmIdx,
      daysByOff,
      cYm,
      shrinkK,
    );
    siTableCache.set(ck, val);
    return val;
  };

  const getTr = (prefix: string, map: Map<string, Float64Array>, key: string, cYm: number) => {
    const ck = `${prefix}|${key}|${cYm}`;
    const hit = trendCache.get(ck);
    if (hit) return hit;
    const val = computeGroupTrend(map.get(key), minYmIdx, cYm);
    trendCache.set(ck, val);
    return val;
  };

  const getStitchedRegionalSeries = (
    skuId: string,
    region: string,
    platform: string,
    cYm: number,
  ): Float64Array => {
    const out = new Float64Array(totalMonths);
    const spKey = `${skuId}|${platform}`;
    const rKey = `${skuId}|${region}|${platform}`;
    const regMo = regMonthlyByKey.get(rKey);
    const allMo = monthlyBySkuPlat.get(spKey);
    const capOff = Math.min(totalMonths - 1, cYm - minYmIdx);
    const splitOff = Math.max(0, firstFullDailyYmIdx - minYmIdx);

    let regSum = 0;
    let totalSum = 0;
    const regions = skuPlatRegions.get(spKey);
    if (regions && regions.size === 1 && regions.has(region)) {
      regSum = 1;
      totalSum = 1;
    } else if (regions && regions.size > 1) {
      const shareStartOff = Math.max(0, splitOff - 1);
      for (const r of regions) {
        const rm = regMonthlyByKey.get(`${skuId}|${r}|${platform}`);
        if (!rm) continue;
        for (let off = shareStartOff; off <= capOff; off += 1) {
          const q = rm[off]!;
          totalSum += q;
          if (r === region) regSum += q;
        }
      }
    }
    const share = totalSum > 0 ? regSum / totalSum : 1.0;
    if (allMo && share > 0) {
      const endBackfill = Math.min(splitOff - 1, capOff);
      for (let off = 0; off <= endBackfill; off += 1) {
        out[off] = allMo[off]! * share;
      }
    }
    if (regMo) {
      for (let off = splitOff; off <= capOff; off += 1) {
        out[off] = regMo[off]!;
      }
    } else if (allMo && share > 0) {
      for (let off = splitOff; off <= capOff; off += 1) {
        out[off] = allMo[off]! * share;
      }
    }
    return out;
  };

  // === 1. 构建 Stage-1 月级长历史训练集（近 18 个月 origin，严格 targetYm <= capMonthlyYmIdx） ===
  const nfA = V50_FEATURES_STAGE1.length;
  const nfD = V50_FEATURES_DAILY_EXTRA.length;
  const trainMinOrigin = Math.max(minYmIdx + 12, capMonthlyYmIdx - 17);

  const p1Feats: number[] = [];
  const p1Anchor: number[] = [];
  const p1Actual: number[] = [];
  const p1TargetYm: number[] = [];
  const p1K: number[] = [];
  const p1Tier: number[] = [];

  for (let trainOrigin = trainMinOrigin; trainOrigin <= capMonthlyYmIdx; trainOrigin += 1) {
    const trainCap = trainOrigin - 1;
    const globSi = getSiTable('glob', null, 'ALL', trainCap, 10000);
    for (const [spKey, arr] of monthlyBySkuPlat) {
      const sep = spKey.indexOf('|');
      const skuId = spKey.slice(0, sep);
      const platform = spKey.slice(sep + 1);
      const meta = skuMeta.get(skuId);
      if (!meta) continue;
      const capOff = trainCap - minYmIdx;
      let q6 = 0;
      let q2 = 0;
      for (let lag = 0; lag < 6; lag += 1) {
        if (capOff - lag >= 0) {
          const v = arr[capOff - lag]!;
          q6 += v;
          if (lag < 2) q2 += v;
        }
      }
      // 保留成熟品（q6>=40）及近期仍在售的低量/长尾品（q6>=10 且近 2 月有销），避免 T99 训练池只剩停销品
      if (q6 < 40 && !(q6 >= 10 && q2 >= 3)) continue;

      const catSi = getSiTable('cat', monthlyByCat, meta.topCat, trainCap, 3000);
      const pgSi = getSiTable('pg', monthlyByPg, meta.projectGroup, trainCap, 3000);
      const platSi = getSiTable('plat', monthlyByPlat, platform, trainCap, 5000);
      const spuTr = getTr('spu', monthlyBySpu, meta.spuId, trainCap);
      const pgTr = getTr('pg', monthlyByPg, meta.projectGroup, trainCap);
      const catTr = getTr('cat', monthlyByCat, meta.topCat, trainCap);
      const spuArr = monthlyBySpu.get(meta.spuId);
      const allPlatArr = monthlyBySkuAll.get(skuId);
      const catMo = monthlyByCat.get(meta.topCat);
      const pgMo = monthlyByPg.get(meta.projectGroup);

      for (let k = 0; k <= 5; k += 1) {
        const targetYm = trainOrigin + k;
        if (targetYm > capMonthlyYmIdx) break;
        const tgtOff = targetYm - minYmIdx;
        const actualDaily = arr[tgtOff]! / daysByOff[tgtOff]!;
        const s = buildV50FeatureVector({
          series: arr,
          minYmIdx,
          daysByOff,
          capYmIdx: trainCap,
          targetYmIdx: targetYm,
          k,
          meta,
          platform,
          catSiTable: catSi,
          pgSiTable: pgSi,
          platSiTable: platSi,
          globSiTable: globSi,
          catJump: groupLastYearJump(catMo, minYmIdx, daysByOff, trainCap, targetYm),
          pgJump: groupLastYearJump(pgMo, minYmIdx, daysByOff, trainCap, targetYm),
          spuTrend: spuTr,
          spuMonthly: spuArr,
          pgTrend: pgTr,
          catTrend: catTr,
          skuAllPlatMonthly: allPlatArr,
        });
        if (!s) continue;
        for (let f = 0; f < nfA; f += 1) p1Feats.push(s.featsA[f]!);
        p1Anchor.push(s.anchor);
        p1Actual.push(actualDaily);
        p1TargetYm.push(targetYm);
        p1K.push(k);
        p1Tier.push(s.tierCode);
      }
    }
  }

  if (p1Actual.length < 300) {
    console.warn(`[forecast-v50] training pool too small (${p1Actual.length} rows); fallback to V4.2`);
    return emptyV50Context(capMonthlyYmIdx, minYmIdx);
  }

  const packStage1 = (indices: number[], refYm: number, decayRate: number) => {
    const n = indices.length;
    const f = new Float64Array(n * nfA);
    const a = new Float64Array(n);
    const y = new Float64Array(n);
    const w = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      const src = indices[i]!;
      const sOff = src * nfA;
      const dOff = i * nfA;
      for (let j = 0; j < nfA; j += 1) f[dOff + j] = p1Feats[sOff + j]!;
      a[i] = p1Anchor[src]!;
      y[i] = p1Actual[src]!;
      w[i] = Math.exp(-decayRate * Math.max(0, refYm - p1TargetYm[src]!));
    }
    return { n, f, a, y, w };
  };

  // 训练一个 Stage-1 模型 + 用严格样本外探针计算分步长 k=0..5 校准因子 + 残差分位数区间比
  const intervalRatiosByKey = new Map<string, [number, number]>();

  const trainStage1WithCal = (
    mainOnly: boolean,
    maxRows: number,
    seed: number,
  ): {
    model: WmapeGbdtModel;
    probeModel: WmapeGbdtModel | null;
    calByBand: [number, number];
    calByK: [number, number, number, number, number, number];
    rowsUsed: number;
  } => {
    const rawIdx: number[] = [];
    const probeFitRaw: number[] = [];
    const probeCalRaw: number[] = [];
    const calStart = capMonthlyYmIdx - 2; // 最近 3 个已完结月 [cap-2..cap]

    for (let i = 0; i < p1TargetYm.length; i += 1) {
      if (mainOnly && p1Tier[i]! > 5) continue;
      rawIdx.push(i);
      if (p1TargetYm[i]! < calStart) probeFitRaw.push(i);
      else probeCalRaw.push(i);
    }

    const calByBand: [number, number] = [1.0, 1.0];
    const calByK: [number, number, number, number, number, number] = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0];
    let savedProbeModel: WmapeGbdtModel | null = null;
    if (probeFitRaw.length >= 400 && probeCalRaw.length >= 120) {
      const pfIdx = capIndicesDeterministic(
        probeFitRaw,
        (idx) => p1TargetYm[idx]! >= calStart - 6,
        24000,
      );
      const pf = packStage1(pfIdx, calStart - 1, 0.16);
      const pc = packStage1(probeCalRaw, capMonthlyYmIdx, 0.0);
      const probeModel = trainWmapeGbdt({
        features: pf.f,
        nRows: pf.n,
        anchors: pf.a,
        actuals: pf.y,
        weights: pf.w,
        options: {
          featureNames: [...V50_FEATURES_STAGE1],
          nTrees: 70,
          maxDepth: 5,
          learningRate: 0.065,
          minLeafCount: mainOnly ? 30 : 60,
          minLeafWeight: 40,
          l2Reg: 85,
          maxBins: 64,
          maxRowsPerTree: 24000,
          colSample: 0.7,
          seed: seed + 500,
        },
      });
      savedProbeModel = probeModel;
      const probePreds = predictWmapeGbdtBatch(probeModel, pc.f, pc.a, pc.n);
      const kBuckets: Array<{ ratios: number[]; weights: number[] }> = Array.from(
        { length: 6 },
        () => ({ ratios: [], weights: [] }),
      );
      for (const band of [0, 1] as const) {
        const ratios: number[] = [];
        const weights: number[] = [];
        const posRatios: number[] = [];
        const posWeights: number[] = [];
        const tierBuckets = new Map<number, { posRatios: number[]; posWeights: number[] }>();
        for (let i = 0; i < pc.n; i += 1) {
          const src = probeCalRaw[i]!;
          const kVal = p1K[src]!;
          const isNear = kVal <= 1;
          if ((band === 0 && !isNear) || (band === 1 && isNear)) continue;
          const p = probePreds[i]!;
          if (p <= 1e-4) continue;
          const r = pc.y[i]! / p;
          // 保留 y=0，反映成熟品真实衰减/停销率
          ratios.push(r);
          weights.push(p);
          if (kVal >= 0 && kVal <= 5) {
            kBuckets[kVal]!.ratios.push(r);
            kBuckets[kVal]!.weights.push(p);
          }
          if (pc.y[i]! > 0) {
            posRatios.push(r);
            posWeights.push(1.0);
            const tCode = p1Tier[src]!;
            let tb = tierBuckets.get(tCode);
            if (!tb) {
              tb = { posRatios: [], posWeights: [] };
              tierBuckets.set(tCode, tb);
            }
            tb.posRatios.push(r);
            tb.posWeights.push(1.0);
          }
        }
        if (ratios.length >= 40) {
          const rawCal = weightedQuantile(
            Float64Array.from(ratios),
            Float64Array.from(weights),
            ratios.length,
            0.5,
          );
          calByBand[band] = clamp(0.75 * rawCal + 0.25 * 1.0, 0.78, 1.18);
        }
        const baseCal = calByBand[band]!;
        let baseQ10 = 0.5;
        let baseQ90 = 1.65;
        if (posRatios.length >= 60) {
          const adj = Float64Array.from(posRatios, (x) => x / baseCal);
          const ones = Float64Array.from(posWeights);
          baseQ10 = clamp(weightedQuantile(adj, ones, adj.length, 0.1), 0.15, 0.85);
          baseQ90 = clamp(weightedQuantile(adj, ones, adj.length, 0.9), 1.25, 3.2);
          intervalRatiosByKey.set(`${mainOnly ? 'main' : 'all'}:${band}`, [baseQ10, baseQ90]);
        }
        // 分层经验区间比（不做易过拟合的分层点校准，仅校准 P10–P90 宽度，小样本向全局收缩）
        for (const [tCode, tb] of tierBuckets) {
          if (mainOnly && tCode > 5) continue;
          if (!mainOnly && tCode <= 5) continue;
          const minN = tCode === 4 ? 15 : 40; // T3P(4) 样本少，降低门槛并强收缩
          if (tb.posRatios.length >= minN) {
            const adj = Float64Array.from(tb.posRatios, (x) => x / baseCal);
            const ones = Float64Array.from(tb.posWeights);
            const maxQ10 = tCode === 7 ? 0.5 : 0.85;
            const maxQ90 = tCode === 7 ? 6.0 : 4.5;
            const rawQ10 = clamp(weightedQuantile(adj, ones, adj.length, 0.1), 0.12, maxQ10);
            const rawQ90 = clamp(weightedQuantile(adj, ones, adj.length, 0.9), 1.25, maxQ90);
            const wShrink = clamp(tb.posRatios.length / (tb.posRatios.length + 50), 0.35, 0.92);
            const q10 = clamp(wShrink * rawQ10 + (1 - wShrink) * baseQ10, 0.12, maxQ10);
            const q90 = wShrink * rawQ90 + (1 - wShrink) * baseQ90;
            intervalRatiosByKey.set(`${tCode}:${band}`, [q10, q90]);
          }
        }
      }
      // 分步长 k=0..5 样本外校准（修正远月 k=4..5 正偏，小样本向所属 band 收缩）
      for (let k = 0; k <= 5; k += 1) {
        const band: 0 | 1 = k <= 1 ? 0 : 1;
        const fallback = calByBand[band]!;
        const kb = kBuckets[k]!;
        if (kb.ratios.length >= 40) {
          const rawK = weightedQuantile(
            Float64Array.from(kb.ratios),
            Float64Array.from(kb.weights),
            kb.ratios.length,
            0.5,
          );
          const shrunkTo1 = 0.75 * rawK + 0.25 * 1.0;
          const wK = clamp(kb.ratios.length / (kb.ratios.length + 120), 0.45, 0.92);
          calByK[k] = clamp(wK * shrunkTo1 + (1 - wK) * fallback, 0.72, 1.18);
        } else {
          calByK[k] = fallback;
        }
      }
    }

    const fitIdx = capIndicesDeterministic(
      rawIdx,
      (idx) => p1TargetYm[idx]! >= capMonthlyYmIdx - 7 || p1Tier[idx]! <= 5,
      maxRows,
    );
    const full = packStage1(fitIdx, capMonthlyYmIdx, 0.16);
    const model = trainWmapeGbdt({
      features: full.f,
      nRows: full.n,
      anchors: full.a,
      actuals: full.y,
      weights: full.w,
      options: {
        featureNames: [...V50_FEATURES_STAGE1],
        nTrees: 130,
        maxDepth: 5,
        learningRate: 0.055,
        minLeafCount: mainOnly ? 30 : 60,
        minLeafWeight: 40,
        l2Reg: 85,
        maxBins: 64,
        maxRowsPerTree: 32000,
        colSample: 0.7,
        seed,
      },
    });
    return { model, probeModel: savedProbeModel, calByBand, calByK, rowsUsed: full.n };
  };

  const mainRes = trainStage1WithCal(true, 45000, 101);
  const allRes = trainStage1WithCal(false, 48000, 202);

  // === 2. 构建 Stage-2 日级信号残差模型（仅 k=0..2，严格 targetYm <= capMonthlyYmIdx） ===
  // 以 Stage-1 raw 预测为锚训练（避免反冲 Stage-1 校准），再用最近 2 月样本外探针单独校准 Stage-2
  let modelDaily: WmapeGbdtModel | null = null;
  let trainRowsDaily = 0;
  const calDailyMainByK: [number, number, number] = [1.0, 1.0, 1.0];
  const calDailyAllByK: [number, number, number] = [1.0, 1.0, 1.0];

  if (firstFullDailyYmIdx <= capMonthlyYmIdx) {
    const p2FeatsA: number[] = [];
    const p2Daily: number[] = [];
    const p2Anchor: number[] = [];
    const p2Actual: number[] = [];
    const p2TargetYm: number[] = [];
    const p2K: number[] = [];
    const p2Tier: number[] = [];

    const startDailyOrigin = Math.max(firstFullDailyYmIdx, capMonthlyYmIdx - 8);
    for (let trainOrigin = startDailyOrigin; trainOrigin <= capMonthlyYmIdx; trainOrigin += 1) {
      const trainCap = trainOrigin - 1;
      const { year: cy, month: cm } = idxToYm(trainCap);
      const cutMs = Date.UTC(cy, cm - 1, daysInCalendarMonth(cy, cm));
      const trainCutDay = Math.floor((cutMs - dailyEpochMs) / 86_400_000);
      if (trainCutDay < 25) continue;

      const globSi = getSiTable('glob', null, 'ALL', trainCap, 10000);
      for (const [rKey, dArr] of dailyByKey) {
        const p1 = rKey.indexOf('|');
        const p2 = rKey.indexOf('|', p1 + 1);
        const skuId = rKey.slice(0, p1);
        const region = rKey.slice(p1 + 1, p2);
        const platform = rKey.slice(p2 + 1);
        const meta = skuMeta.get(skuId);
        if (!meta) continue;
        const dm = computeV50DailyMetrics(dArr, trainCutDay, firstDayByKey.get(rKey) ?? 0);
        if (!dm || dm.d90 < 0.25) continue;
        const regMo = regMonthlyByKey.get(rKey);
        if (!regMo) continue;

        const stitched = getStitchedRegionalSeries(skuId, region, platform, trainCap);
        const catSi = getSiTable('cat', monthlyByCat, meta.topCat, trainCap, 3000);
        const pgSi = getSiTable('pg', monthlyByPg, meta.projectGroup, trainCap, 3000);
        const platSi = getSiTable('plat', monthlyByPlat, platform, trainCap, 5000);
        const spuTr = getTr('spu', monthlyBySpu, meta.spuId, trainCap);
        const pgTr = getTr('pg', monthlyByPg, meta.projectGroup, trainCap);
        const catTr = getTr('cat', monthlyByCat, meta.topCat, trainCap);
        const spuArr = monthlyBySpu.get(meta.spuId);
        const allPlatArr = monthlyBySkuAll.get(skuId);
        const catMo = monthlyByCat.get(meta.topCat);
        const pgMo = monthlyByPg.get(meta.projectGroup);

        for (let k = 0; k <= 2; k += 1) {
          const targetYm = trainOrigin + k;
          if (targetYm > capMonthlyYmIdx) break;
          const tgtOff = targetYm - minYmIdx;
          const actualDaily = (regMo[tgtOff] ?? 0) / daysByOff[tgtOff]!;
          const s = buildV50FeatureVector({
            series: stitched,
            minYmIdx,
            daysByOff,
            capYmIdx: trainCap,
            targetYmIdx: targetYm,
            k,
            meta,
            platform,
            catSiTable: catSi,
            pgSiTable: pgSi,
            platSiTable: platSi,
            globSiTable: globSi,
            catJump: groupLastYearJump(catMo, minYmIdx, daysByOff, trainCap, targetYm),
            pgJump: groupLastYearJump(pgMo, minYmIdx, daysByOff, trainCap, targetYm),
            spuTrend: spuTr,
            spuMonthly: spuArr,
            pgTrend: pgTr,
            catTrend: catTr,
            skuAllPlatMonthly: allPlatArr,
            dailyMetrics: dm,
          });
          if (!s || !s.dailyFeats) continue;
          for (let f = 0; f < nfA; f += 1) p2FeatsA.push(s.featsA[f]!);
          for (let f = 0; f < nfD; f += 1) p2Daily.push(s.dailyFeats[f]!);
          p2Anchor.push(s.anchor);
          p2Actual.push(actualDaily);
          p2TargetYm.push(targetYm);
          p2K.push(k);
          p2Tier.push(s.tierCode);
        }
      }
    }

    if (p2Actual.length >= 400) {
      const allDIdx = Array.from({ length: p2Actual.length }, (_, i) => i);
      const keepD = capIndicesDeterministic(
        allDIdx,
        (idx) => p2Tier[idx]! <= 5 || p2TargetYm[idx]! >= capMonthlyYmIdx - 2,
        35000,
      );
      const n2 = keepD.length;
      const f2A = new Float64Array(n2 * nfA);
      const a2 = new Float64Array(n2);
      const y2 = new Float64Array(n2);
      const w2 = new Float64Array(n2);
      for (let i = 0; i < n2; i += 1) {
        const src = keepD[i]!;
        for (let j = 0; j < nfA; j += 1) f2A[i * nfA + j] = p2FeatsA[src * nfA + j]!;
        a2[i] = p2Anchor[src]!;
        y2[i] = p2Actual[src]!;
        w2[i] = Math.exp(-0.14 * Math.max(0, capMonthlyYmIdx - p2TargetYm[src]!));
      }
      const pM = predictWmapeGbdtBatch(mainRes.model, f2A, a2, n2);
      const pA = predictWmapeGbdtBatch(allRes.model, f2A, a2, n2);
      const baseP = new Float64Array(n2);
      for (let i = 0; i < n2; i += 1) {
        const src = keepD[i]!;
        const isMain = p2Tier[src]! <= 5;
        // 直接锚定 Stage-1 raw 预测，消除树模型反冲 calFactor 的正偏泄漏
        const raw = isMain ? pM[i]! : pA[i]!;
        baseP[i] = Math.max(0.01, raw);
      }

      const nfC = V50_FEATURES_STAGE2.length;
      const fC = new Float64Array(n2 * nfC);
      for (let i = 0; i < n2; i += 1) {
        const src = keepD[i]!;
        const offC = i * nfC;
        fC.set(f2A.subarray(i * nfA, (i + 1) * nfA), offC);
        for (let j = 0; j < nfD; j += 1) fC[offC + nfA + j] = p2Daily[src * nfD + j]!;
        fC[offC + nfA + nfD] = clamp(baseP[i]! / Math.max(1e-4, a2[i]!), 0.1, 5);
      }

      // 端到端严格样本外探针计算 Stage-2 分步长校准（[cap-1..cap] 作为 OOS 校准窗）
      // 关键：Stage-1 锚必须改用仅在 < cap-2 上训练的 probeModel，避免满样本 Stage-1 的样本内拟合乐观偏差掩盖未来正偏
      const dCalStart = capMonthlyYmIdx - 1;
      const dFitPos: number[] = [];
      const dCalPos: number[] = [];
      for (let i = 0; i < n2; i += 1) {
        const src = keepD[i]!;
        if (p2TargetYm[src]! < dCalStart) dFitPos.push(i);
        else dCalPos.push(i);
      }
      if (dFitPos.length >= 400 && dCalPos.length >= 120) {
        const pMProbe = mainRes.probeModel
          ? predictWmapeGbdtBatch(mainRes.probeModel, f2A, a2, n2)
          : pM;
        const pAProbe = allRes.probeModel
          ? predictWmapeGbdtBatch(allRes.probeModel, f2A, a2, n2)
          : pA;
        const probeBaseP = new Float64Array(n2);
        for (let i = 0; i < n2; i += 1) {
          const src = keepD[i]!;
          const isMain = p2Tier[src]! <= 5;
          probeBaseP[i] = Math.max(0.01, isMain ? pMProbe[i]! : pAProbe[i]!);
        }
        const nf = dFitPos.length;
        const nc = dCalPos.length;
        const fFit = new Float64Array(nf * nfC);
        const aFit = new Float64Array(nf);
        const yFit = new Float64Array(nf);
        const wFit = new Float64Array(nf);
        for (let i = 0; i < nf; i += 1) {
          const pos = dFitPos[i]!;
          const src = keepD[pos]!;
          fFit.set(fC.subarray(pos * nfC, (pos + 1) * nfC), i * nfC);
          fFit[i * nfC + nfA + nfD] = clamp(probeBaseP[pos]! / Math.max(1e-4, a2[pos]!), 0.1, 5);
          aFit[i] = probeBaseP[pos]!;
          yFit[i] = y2[pos]!;
          wFit[i] = Math.exp(-0.14 * Math.max(0, dCalStart - 1 - p2TargetYm[src]!));
        }
        const fCal = new Float64Array(nc * nfC);
        const aCal = new Float64Array(nc);
        for (let i = 0; i < nc; i += 1) {
          const pos = dCalPos[i]!;
          fCal.set(fC.subarray(pos * nfC, (pos + 1) * nfC), i * nfC);
          fCal[i * nfC + nfA + nfD] = clamp(probeBaseP[pos]! / Math.max(1e-4, a2[pos]!), 0.1, 5);
          aCal[i] = probeBaseP[pos]!;
        }
        const probeDaily = trainWmapeGbdt({
          features: fFit,
          nRows: nf,
          anchors: aFit,
          actuals: yFit,
          weights: wFit,
          options: {
            featureNames: [...V50_FEATURES_STAGE2],
            nTrees: 55,
            maxDepth: 4,
            learningRate: 0.055,
            minLeafCount: 45,
            minLeafWeight: 45,
            l2Reg: 140,
            maxBins: 64,
            maxRowsPerTree: 20000,
            colSample: 0.7,
            maxLeafStep: 0.45,
            seed: 803,
          },
        });
        const probeDPreds = predictWmapeGbdtBatch(probeDaily, fCal, aCal, nc);
        for (const isMainGrp of [true, false]) {
          for (let k = 0; k <= 2; k += 1) {
            const ratios: number[] = [];
            const weights: number[] = [];
            for (let i = 0; i < nc; i += 1) {
              const pos = dCalPos[i]!;
              const src = keepD[pos]!;
              if (p2K[src]! !== k) continue;
              if (isMainGrp && p2Tier[src]! > 5) continue;
              if (!isMainGrp && p2Tier[src]! <= 5) continue;
              const p = probeDPreds[i]!;
              if (p <= 1e-4) continue;
              ratios.push(y2[pos]! / p);
              weights.push(p);
            }
            const targetArr = isMainGrp ? calDailyMainByK : calDailyAllByK;
            const s1Fallback = isMainGrp ? mainRes.calByK[k]! : allRes.calByK[k]!;
            if (ratios.length >= 40) {
              const rawD = weightedQuantile(
                Float64Array.from(ratios),
                Float64Array.from(weights),
                ratios.length,
                0.5,
              );
              // probeModel 比全量 Stage-1 早 2–3 个月，对 rawD 做更温和的向 1.0 收缩，避免近月（尤其 k=0/旺季）过度压低
              const wSample = clamp(ratios.length / (ratios.length + 120), 0.35, 0.60);
              const calVal = wSample * rawD + (1 - wSample) * 1.0;
              if (isMainGrp) {
                const lo = k === 0 ? 0.94 : 0.90;
                targetArr[k] = clamp(calVal, lo, 1.08);
              } else {
                // 非主层（T4B/T99）整体偏低估，避免被衰退零销行继续压低
                targetArr[k] = clamp(calVal, 0.96, 1.15);
              }
            } else {
              targetArr[k] = isMainGrp ? clamp(0.5 * s1Fallback + 0.5, 0.9, 1.08) : 1.0;
            }
          }
        }
      } else {
        for (let k = 0; k <= 2; k += 1) {
          calDailyMainByK[k] = clamp(0.5 * mainRes.calByK[k]! + 0.5, 0.9, 1.08);
          calDailyAllByK[k] = 1.0;
        }
      }

      modelDaily = trainWmapeGbdt({
        features: fC,
        nRows: n2,
        anchors: baseP,
        actuals: y2,
        weights: w2,
        options: {
          featureNames: [...V50_FEATURES_STAGE2],
          nTrees: 100,
          maxDepth: 4,
          learningRate: 0.045,
          minLeafCount: 45,
          minLeafWeight: 45,
          l2Reg: 140,
          maxBins: 64,
          maxRowsPerTree: 28000,
          colSample: 0.7,
          maxLeafStep: 0.45,
          seed: 303,
        },
      });
      trainRowsDaily = n2;
    }
  }

  const trainElapsedMs = Date.now() - startedAt;
  console.info(
    `[forecast-v50] trained context cap=${capYm.year}-${String(capYm.month).padStart(2, '0')} dailyTo=${dailyToStr} ` +
      `rows=(main=${mainRes.rowsUsed}, all=${allRes.rowsUsed}, daily=${trainRowsDaily}) ` +
      `calMainK=[${mainRes.calByK.map((x) => x.toFixed(2)).join(',')}] ` +
      `calAllK=[${allRes.calByK.map((x) => x.toFixed(2)).join(',')}] ` +
      `calDlyM=[${calDailyMainByK.map((x) => x.toFixed(2)).join(',')}] ` +
      `lineageDonors=${lineageDonorBySkuPlat.size} in ${(trainElapsedMs / 1000).toFixed(1)}s`,
  );

  // 清空训练阶段旧 cap 缓存，仅保留最新 capMonthlyYmIdx 给推理用
  siTableCache.clear();
  trendCache.clear();

  return {
    ready: true,
    capMonthlyYmIdx,
    minYmIdx,
    totalMonths,
    daysByOff,
    dailyEpochMs,
    dailyCutoffDay,
    trainElapsedMs,
    trainRowsMain: mainRes.rowsUsed,
    trainRowsAll: allRes.rowsUsed,
    trainRowsDaily,
    calMainByBand: mainRes.calByBand,
    calAllByBand: allRes.calByBand,
    calMainByK: mainRes.calByK,
    calAllByK: allRes.calByK,
    calDailyMainByK,
    calDailyAllByK,
    intervalRatiosByKey,
    lineageDonorBySkuPlat,
    modelMain: mainRes.model,
    modelAll: allRes.model,
    modelDaily,
    skuMeta,
    monthlyBySkuPlat,
    monthlyBySkuAll,
    monthlyBySpu,
    monthlyByCat,
    monthlyByPg,
    monthlyByPlat,
    monthlyGlobal,
    regMonthlyByKey,
    skuPlatRegions,
    dailyByKey,
    firstDayByKey,
    firstFullDailyYmIdx,
    stitchedCache: new Map(),
    dailyMetricsCache: new Map(),
    siTableCache,
    trendCache,
  };
}

function getEvalStitchedSeries(
  ctx: AllCatV50Context,
  skuId: string,
  region: string,
  platform: string,
): Float64Array {
  const rKey = `${skuId}|${region}|${platform}`;
  const hit = ctx.stitchedCache.get(rKey);
  if (hit) return hit;

  const out = new Float64Array(ctx.totalMonths);
  const spKey = `${skuId}|${platform}`;
  const regMo = ctx.regMonthlyByKey.get(rKey);
  const allMo = ctx.monthlyBySkuPlat.get(spKey);
  const capOff = ctx.totalMonths - 1;
  const splitOff = Math.max(0, ctx.firstFullDailyYmIdx - ctx.minYmIdx);

  let regSum = 0;
  let totalSum = 0;
  const regions = ctx.skuPlatRegions.get(spKey);
  if (regions && regions.size === 1 && regions.has(region)) {
    regSum = 1;
    totalSum = 1;
  } else if (regions && regions.size > 1) {
    const shareStartOff = Math.max(0, splitOff - 1);
    for (const r of regions) {
      const rm = ctx.regMonthlyByKey.get(`${skuId}|${r}|${platform}`);
      if (!rm) continue;
      for (let off = shareStartOff; off <= capOff; off += 1) {
        const q = rm[off]!;
        totalSum += q;
        if (r === region) regSum += q;
      }
    }
  }
  const share = totalSum > 0 ? regSum / totalSum : 1.0;
  if (allMo && share > 0) {
    const endBackfill = Math.min(splitOff - 1, capOff);
    for (let off = 0; off <= endBackfill; off += 1) {
      out[off] = allMo[off]! * share;
    }
  }
  if (regMo) {
    for (let off = splitOff; off <= capOff; off += 1) {
      out[off] = regMo[off]!;
    }
  } else if (allMo && share > 0) {
    for (let off = splitOff; off <= capOff; off += 1) {
      out[off] = allMo[off]! * share;
    }
  }

  // 同平台换号旧码历史回填：仅补 capOff-5 之前的远期空月（提供同比/12月水位，绝不改写近 6 月动量/斜率）
  const donorSkuId = ctx.lineageDonorBySkuPlat.get(spKey);
  if (donorSkuId) {
    const donorAllMo = ctx.monthlyBySkuPlat.get(`${donorSkuId}|${platform}`);
    if (donorAllMo) {
      let ownRecent6Q = 0;
      let ownRecent6Days = 0;
      let ownFirstOff = -1;
      for (let off = 0; off <= capOff; off += 1) {
        if (out[off]! > 0 && ownFirstOff < 0) ownFirstOff = off;
        if (off >= capOff - 5) {
          ownRecent6Q += out[off]!;
          ownRecent6Days += ctx.daysByOff[off]!;
        }
      }
      const ownDailyCap = ownRecent6Days > 0 ? (ownRecent6Q / ownRecent6Days) * 1.15 : 0;
      const fillUntil = Math.min(capOff - 6, ownFirstOff > 0 ? ownFirstOff - 1 : capOff - 6);
      if (fillUntil >= 0 && ownDailyCap > 0) {
        for (let off = 0; off <= fillUntil; off += 1) {
          const dq = donorAllMo[off]! * share;
          if (dq > 0 && out[off]! <= 0) {
            out[off] = Math.min(dq, ownDailyCap * ctx.daysByOff[off]!);
          }
        }
      }
    }
  }

  ctx.stitchedCache.set(rKey, out);
  return out;
}

function getEvalDailyMetrics(
  ctx: AllCatV50Context,
  skuId: string,
  region: string,
  platform: string,
): V50DailyMetrics | null {
  const rKey = `${skuId}|${region}|${platform}`;
  const hit = ctx.dailyMetricsCache.get(rKey);
  if (hit !== undefined) return hit;
  const dm = computeV50DailyMetrics(
    ctx.dailyByKey.get(rKey),
    ctx.dailyCutoffDay,
    ctx.firstDayByKey.get(rKey) ?? 0,
  );
  ctx.dailyMetricsCache.set(rKey, dm);
  return dm;
}

function getEvalSi(
  ctx: AllCatV50Context,
  prefix: string,
  map: Map<string, Float64Array> | null,
  key: string,
  shrinkK: number,
): Float64Array {
  const ck = `${prefix}|${key}`;
  const hit = ctx.siTableCache.get(ck);
  if (hit) return hit;
  const val = buildV50DetrendedSeasonalIndex(
    map ? map.get(key) : ctx.monthlyGlobal,
    ctx.minYmIdx,
    ctx.daysByOff,
    ctx.capMonthlyYmIdx,
    shrinkK,
  );
  ctx.siTableCache.set(ck, val);
  return val;
}

function getEvalTr(
  ctx: AllCatV50Context,
  prefix: string,
  map: Map<string, Float64Array>,
  key: string,
): { trend3_6: number; yoyGrowth: number } {
  const ck = `${prefix}|${key}`;
  const hit = ctx.trendCache.get(ck);
  if (hit) return hit;
  const val = computeGroupTrend(map.get(key), ctx.minYmIdx, ctx.capMonthlyYmIdx);
  ctx.trendCache.set(ck, val);
  return val;
}

/**
 * 将已训练的 V5.0 上下文应用到单行 V4.2 结果（保持 V4.2 分层、ghost 防控与字段兼容）。
 */
export function applyAllCatV50ToForecast(input: {
  v50Context: AllCatV50Context | null | undefined;
  v42Result: AllCatV41ForecastResult;
  skuId: string;
  region: string;
  platform: string;
  forecastYear: number;
  forecastMonth: number;
  horizonIndex: number;
}): AllCatV41ForecastResult {
  const { v50Context: ctx, v42Result } = input;
  if (!ctx || !ctx.ready || !ctx.modelMain || !ctx.modelAll) {
    return v42Result;
  }
  // ghost / 0 预测行保持为 0，绝不制造幽灵预测
  if (v42Result.forecastDaily <= 0 || v42Result.horizonFactors.zeroSalesGhostGate === true) {
    return v42Result;
  }

  const meta = ctx.skuMeta.get(input.skuId);
  if (!meta) return v42Result;

  const platform = input.platform.toUpperCase();
  const region = input.region.toUpperCase();
  const targetYmIdx = ymToIdx(input.forecastYear, input.forecastMonth);
  const k = Math.max(0, Math.min(5, Math.floor(input.horizonIndex)));

  const series = getEvalStitchedSeries(ctx, input.skuId, region, platform);
  const dm = getEvalDailyMetrics(ctx, input.skuId, region, platform);
  const feat = buildV50FeatureVector({
    series,
    minYmIdx: ctx.minYmIdx,
    daysByOff: ctx.daysByOff,
    capYmIdx: ctx.capMonthlyYmIdx,
    targetYmIdx,
    k,
    meta,
    platform,
    catSiTable: getEvalSi(ctx, 'cat', ctx.monthlyByCat, meta.topCat, 3000),
    pgSiTable: getEvalSi(ctx, 'pg', ctx.monthlyByPg, meta.projectGroup, 3000),
    platSiTable: getEvalSi(ctx, 'plat', ctx.monthlyByPlat, platform, 5000),
    globSiTable: getEvalSi(ctx, 'glob', null, 'ALL', 10000),
    catJump: groupLastYearJump(
      ctx.monthlyByCat.get(meta.topCat),
      ctx.minYmIdx,
      ctx.daysByOff,
      ctx.capMonthlyYmIdx,
      targetYmIdx,
    ),
    pgJump: groupLastYearJump(
      ctx.monthlyByPg.get(meta.projectGroup),
      ctx.minYmIdx,
      ctx.daysByOff,
      ctx.capMonthlyYmIdx,
      targetYmIdx,
    ),
    spuTrend: getEvalTr(ctx, 'spu', ctx.monthlyBySpu, meta.spuId),
    spuMonthly: ctx.monthlyBySpu.get(meta.spuId),
    pgTrend: getEvalTr(ctx, 'pg', ctx.monthlyByPg, meta.projectGroup),
    catTrend: getEvalTr(ctx, 'cat', ctx.monthlyByCat, meta.topCat),
    skuAllPlatMonthly: ctx.monthlyBySkuAll.get(input.skuId),
    dailyMetrics: dm,
    knownTierCode: TIER_CODE[v42Result.tier] ?? 7,
  });

  if (!feat) return v42Result;

  const isMain = MAIN_TIERS.has(v42Result.tier);
  const band: 0 | 1 = k <= 1 ? 0 : 1;
  const tierCode = TIER_CODE[v42Result.tier] ?? 7;
  const stage1Model = isMain ? ctx.modelMain : ctx.modelAll;
  const calFactor = isMain ? ctx.calMainByK[k]! : ctx.calAllByK[k]!;

  const featsA = Float64Array.from(feat.featsA);
  const v5MonthlyRaw = predictWmapeGbdtSingle(stage1Model, featsA, feat.anchor);
  const v5MonthlyCal = Math.max(0, v5MonthlyRaw * calFactor);

  let v5DailySignal: number | null = null;
  if (k <= 2 && ctx.modelDaily && feat.dailyFeats) {
    const nfA = feat.featsA.length;
    const nfD = feat.dailyFeats.length;
    const featsC = new Float64Array(nfA + nfD + 1);
    featsC.set(featsA, 0);
    for (let j = 0; j < nfD; j += 1) featsC[nfA + j] = feat.dailyFeats[j]!;
    // 与训练口径严格一致：Stage-2 锚定 Stage-1 raw，再乘独立样本外日级校准系数
    const baseP = Math.max(0.01, v5MonthlyRaw);
    featsC[nfA + nfD] = clamp(baseP / Math.max(1e-4, feat.anchor), 0.1, 5);
    const rawDaily = Math.max(0, predictWmapeGbdtSingle(ctx.modelDaily, featsC, baseP));
    const dailyCal = isMain ? ctx.calDailyMainByK[k]! : ctx.calDailyAllByK[k]!;
    v5DailySignal = Math.max(0, rawDaily * dailyCal);
  }

  const combined = combineV50WithV42({
    v42Daily: v42Result.forecastDaily,
    v5MonthlyCalDaily: v5MonthlyCal,
    v5DailySignalDaily: v5DailySignal,
    horizonIndex: k,
    tier: v42Result.tier,
  });

  const v42P10Ratio =
    v42Result.forecastDaily > 0 ? v42Result.forecastDailyP10 / v42Result.forecastDaily : 0.55;
  const v42P90Ratio =
    v42Result.forecastDaily > 0 ? v42Result.forecastDailyP90 / v42Result.forecastDaily : 1.5;
  const empiricalInterval =
    ctx.intervalRatiosByKey.get(`${tierCode}:${band}`) ??
    ctx.intervalRatiosByKey.get(`${isMain ? 'main' : 'all'}:${band}`);
  const p10Ratio = empiricalInterval ? empiricalInterval[0] : v42P10Ratio;
  const p90Ratio = empiricalInterval ? empiricalInterval[1] : v42P90Ratio;

  const v50Factors: AllCatV50Factors = {
    model: ALLCAT_V50_MODEL,
    ready: true,
    v42Daily: v42Result.forecastDaily,
    v5MonthlyRawDaily: roundDaily(v5MonthlyRaw),
    v5MonthlyCalDaily: roundDaily(v5MonthlyCal),
    v5DailySignalDaily: v5DailySignal != null ? roundDaily(v5DailySignal) : null,
    v5PureDaily: combined.v5PureDaily,
    calFactor: round4(calFactor),
    dailyBlendWeight: combined.dailyBlendWeight,
    v42BlendWeight: combined.v42BlendWeight,
    multiplierVsV42: round4(combined.finalDaily / Math.max(1e-4, v42Result.forecastDaily)),
    finalDaily: combined.finalDaily,
  };

  const nextHorizonFactors = {
    ...v42Result.horizonFactors,
    tierSystem: ALLCAT_V50_TIER_SYSTEM,
    model: ALLCAT_V50_MODEL,
    v50: v50Factors,
  };

  return {
    ...v42Result,
    forecastDaily: combined.finalDaily,
    forecastDailyP10: roundDaily(combined.finalDaily * p10Ratio),
    forecastDailyP90: roundDaily(combined.finalDaily * p90Ratio),
    horizonFactors: nextHorizonFactors,
  };
}
