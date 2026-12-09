import { eq, and, sql, inArray, gte, lte } from 'drizzle-orm';
import {
  db,
  salesForecastMonthly,
  skus,
  forecastAccuracyMonthly,
  salesForecastReviewItems,
  salesHistory,
} from '@scm/db';
import { loadRegionMappingTables, resolveSalesRowRegion } from './region-mapping.js';
import { daysInCalendarMonth } from './forecast-baseline.js';
import { getPrimaryPublishedVersionId } from './forecast-version.js';
import { formatForecastMonth } from './forecast-demand.js';
import { segmentLabel } from './forecast-profile-class.js';
import { forecastPlatformCondition } from './forecast-platform-scope.js';
import { buildCsv, excelKeepYmText } from './csv-export.js';
import { skuProjectGroupCondition, type ProjectGroupScope } from './data-scope.js';
import {
  computeMonthlyAvgMape,
  computeMonthlyAvgWmape,
  capSkuWmapeForStats,
  summarizeAccuracyByTier,
  type AccuracyTierSummary,
} from './forecast-accuracy-tier.js';
import {
  summarizeAccuracyByHorizonBand,
  summarizeAccuracyMatrix,
  type SegmentMatrixSummary,
  type SegmentBandStats,
  type HorizonBandStats,
} from './forecast-horizon-band.js';
import {
  classifyForecastProfile,
  type ProfileClass,
} from './forecast-profile-class.js';
import {
  buildCompletedCalendarMonths,
  loadActualMonthlyDailyAvgForPairs,
} from './sales-history-monthly.js';
import { yieldToEventLoop } from './yield-event-loop.js';
import { listVersionCompletedBacktestMonths } from './forecast-qty-totals.js';
import {
  buildReviewItemIdentity,
  type ReviewItemDraft,
} from './forecast-collaboration.js';

export type ForecastAccuracySummary = AccuracyTierSummary & {
  byHorizonBand: HorizonBandStats[];
  byProfileClass: Array<{
    profileClass: ProfileClass;
    skuCount: number;
    comparableRows: number;
    wmape: number | null;
    weightedBias: number | null;
  }>;
  bySegment: SegmentBandStats[];
  matrix: SegmentMatrixSummary;
  classificationSource: 'persisted' | 'estimated';
  dGhostCount: number;
  cPoolComparableRows: number;
};

type ReviewStatus = 'pending' | 'reviewed' | 'ignored';
type ReviewItemWriter = Pick<typeof db, 'insert' | 'update'>;

/** 准确率落库批大小，避免单事务过大 */
const ACCURACY_UPSERT_CHUNK = 250;

function actualDailyLookupKey(skuId: string, channel: string, salesRegion?: string): string {
  if (salesRegion && salesRegion !== 'ALL') return `${skuId}|${salesRegion}|${channel}`;
  return `${skuId}|${channel}`;
}

/** 实际日均按销售区域归区（日表 station → resolveSalesRegion） */
async function loadActualMonthlyDailyAvgByRegion(input: {
  pairs: Array<{ skuId: string; channel: string; salesRegion: string }>;
  year: number;
  month: number;
}): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (!input.pairs.length) return result;
  const dim = daysInCalendarMonth(input.year, input.month);
  const monthStart = `${input.year}-${String(input.month).padStart(2, '0')}-01`;
  const monthEndDate = new Date(Date.UTC(input.year, input.month, 0));
  const monthEnd = monthEndDate.toISOString().slice(0, 10);
  const tables = await loadRegionMappingTables(db);
  const skuIds = [...new Set(input.pairs.map((p) => p.skuId))];
  const channels = [...new Set(input.pairs.map((p) => p.channel))];
  const qtyByKey = new Map<string, number>();
  for (let i = 0; i < skuIds.length; i += ACCURACY_UPSERT_CHUNK) {
    const chunk = skuIds.slice(i, i + ACCURACY_UPSERT_CHUNK);
    const rows = await db
      .select({
        skuId: salesHistory.skuId,
        channel: salesHistory.channel,
        station: salesHistory.station,
        salesRegion: salesHistory.salesRegion,
        totalQty: sql<number>`coalesce(sum(${salesHistory.qtySold}), 0)::float`,
      })
      .from(salesHistory)
      .where(
        and(
          inArray(salesHistory.skuId, chunk),
          inArray(salesHistory.channel, channels),
          gte(salesHistory.saleDate, monthStart),
          lte(salesHistory.saleDate, monthEnd),
        ),
      )
      .groupBy(
        salesHistory.skuId,
        salesHistory.channel,
        salesHistory.station,
        salesHistory.salesRegion,
      );
    for (const row of rows) {
      const channel = (row.channel ?? 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
      const region = resolveSalesRowRegion(
        { salesRegion: row.salesRegion, station: row.station },
        tables,
      );
      const key = actualDailyLookupKey(row.skuId, channel, region);
      qtyByKey.set(key, (qtyByKey.get(key) ?? 0) + (Number(row.totalQty) || 0));
    }
  }
  for (const [key, qty] of qtyByKey) {
    result.set(key, dim > 0 ? qty / dim : 0);
  }
  return result;
}

export function shouldRefreshLowAccuracyReviewItem(status: ReviewStatus): boolean {
  return status === 'pending';
}

/** 准确率明细落库：预测>0（含 ghost），或漏报（预测=0 且实际>0） */
export function shouldPersistAccuracyRow(input: {
  forecastDaily: number;
  actualDaily: number;
}): boolean {
  if (input.forecastDaily > 0) return true;
  return input.actualDaily > 0;
}

export function computeAccuracyRowMetrics(input: {
  forecastDaily: number;
  actualDaily: number;
}): {
  biasRate: number | null;
  mape: number | null;
  biasVsActual: number | null;
  isZeroForecastMiss: boolean;
} {
  const { forecastDaily, actualDaily } = input;
  const isZeroForecastMiss = forecastDaily <= 0 && actualDaily > 0;
  const biasRate = forecastDaily > 0 ? (actualDaily - forecastDaily) / forecastDaily : null;
  const mape = actualDaily > 0 ? Math.abs(forecastDaily - actualDaily) / actualDaily : null;
  const biasVsActual = actualDaily > 0 ? (forecastDaily - actualDaily) / actualDaily : null;
  return { biasRate, mape, biasVsActual, isZeroForecastMiss };
}

export function shouldCreateLowAccuracyReviewItem(input: {
  mape: number | null;
  actualDaily: number;
  forecastDaily: number;
}): boolean {
  return (input.mape != null && input.mape > 0.3) || (input.actualDaily === 0 && input.forecastDaily > 0);
}

/** 复盘明细 CSV 表头（与页面列表列一致） */
export const FORECAST_ACCURACY_DETAIL_CSV_HEADERS = [
  '商品编码',
  '项目组',
  '商品分层',
  '平台',
  '月份',
  '预测日均',
  '实际日均',
  '偏差',
] as const;

/** 漏报明细 CSV 表头（与页面漏报 Tab 列表列一致） */
export const FORECAST_ACCURACY_MISS_DETAIL_CSV_HEADERS = [
  '商品编码',
  '项目组',
  '商品分层',
  '平台',
  '月份',
  '预测日均',
  '实际日均',
  '原因',
] as const;

export type MissReasonInput = {
  profileSegment?: string | null;
  hasForecastMatrixRow?: boolean;
  skuActive?: boolean | null;
  reviewMessage?: string | null;
  horizonFactors?: unknown;
};

function asHorizonFactorRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function horizonFactorText(factors: Record<string, unknown> | null, key: string): string {
  const value = factors?.[key];
  return typeof value === 'string' ? value : '';
}

function horizonFactorNumber(factors: Record<string, unknown> | null, key: string): number | null {
  const value = factors?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function pickMostCommonReason(reasons: string[]): string {
  const counts = new Map<string, number>();
  for (const reason of reasons) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  let best = reasons[0] ?? '未匹配到具体跳过原因';
  let bestCount = 0;
  for (const [reason, count] of counts) {
    if (count > bestCount) {
      best = reason;
      bestCount = count;
    }
  }
  return best;
}

/** 漏报行「为何预测为 0」：优先矩阵因子，其次跳过复核项，最后分层兜底 */
export function classifyMissReason(input: MissReasonInput): string {
  if (input.skuActive === false) return 'SKU 已停用，未生成有效预测';

  const factors = asHorizonFactorRecord(input.horizonFactors);
  const segment = input.profileSegment?.trim() || '';
  const reviewMessage = input.reviewMessage?.trim() || '';
  const t99FloorMode = horizonFactorText(factors, 't99FloorMode');
  const t99FloorDaily = horizonFactorNumber(factors, 't99FloorDaily');
  const ghostGated =
    factors?.zeroSalesGhostGate === true ||
    horizonFactorText(factors, 'model') === 'zero_sales_ghost_gate';

  if (ghostGated) {
    if (segment === 'T4A' || segment === 'T4B') {
      return `${segment} 近端弱销/走弱，ghost 防控跳过保底`;
    }
    if (segment === 'D') return 'D 类近 90 天无销，ghost 防控跳过保底';
    return '近端弱销/无销，ghost 防控跳过保底';
  }

  if (
    t99FloorMode === 'zero_gate_recent30' ||
    (segment === 'T99' && t99FloorDaily != null && t99FloorDaily <= 0)
  ) {
    return 'T99 近30天断销闸，系统保底归零';
  }

  if (/ghost|跳过保底预测/i.test(reviewMessage)) {
    if (segment === 'T4A' || segment === 'T4B' || reviewMessage.includes('T4A') || reviewMessage.includes('T4B')) {
      const tier = segment === 'T4A' || segment === 'T4B'
        ? segment
        : reviewMessage.includes('T4A')
          ? 'T4A'
          : 'T4B';
      return `${tier} 近端弱销/走弱，ghost 防控跳过保底`;
    }
    if (segment === 'D' || reviewMessage.includes('D 类')) {
      return 'D 类近 90 天无销，ghost 防控跳过保底';
    }
    return '近端弱销/无销，ghost 防控跳过保底';
  }

  if (reviewMessage.includes('历史不足') || reviewMessage.includes('90 天无销量')) {
    return '准入未通过：近90天无销或历史不足';
  }
  if (reviewMessage.includes('主攻阶段')) {
    return '主攻阶段：非 T1 跳过预测';
  }
  if (reviewMessage.includes('近30天断销')) {
    return 'T99 近30天断销闸，系统保底归零';
  }
  if (reviewMessage.includes('T99') || segment === 'T99') {
    return 'T99 保守层未出正预测';
  }
  if (input.hasForecastMatrixRow === false) {
    return '未生成该月预测行，复盘月有实销';
  }
  if (reviewMessage) return '其他跳过原因，见预测复核项';
  return '未匹配到具体跳过原因';
}

export function formatAccuracyDailyDisplay(value: number): string {
  return value.toFixed(2);
}

export function formatAccuracyBiasVsActualDisplay(biasVsActual: number | null): string {
  if (biasVsActual == null || Number.isNaN(biasVsActual)) return '-';
  return `${biasVsActual >= 0 ? '+' : ''}${(biasVsActual * 100).toFixed(1)}%`;
}

export function buildLowAccuracyReviewItem(input: {
  skuId: string;
  skuCode: string;
  station: string;
  salesRegion?: string;
  platform: string;
  targetYear: number;
  targetMonth: number;
  mape: number | null;
  actualDaily: number;
  forecastDaily: number;
  profileClass?: ProfileClass | null;
}): ReviewItemDraft {
  const forecastMonth = formatForecastMonth(input.targetYear, input.targetMonth);
  const message =
    input.mape != null
      ? `${input.skuCode} ${forecastMonth} MAPE ${Math.round(input.mape * 100)}%，需复核下一轮预测`
      : `${input.skuCode} ${forecastMonth} 实际日均为 0，预测日均 ${input.forecastDaily.toFixed(2)}，需复核下一轮预测`;

  const biasRate =
    input.forecastDaily > 0 ? (input.actualDaily - input.forecastDaily) / input.forecastDaily : 0;
  const suggestCalibration =
    input.profileClass === 'A' && Math.abs(biasRate) > 0.15 && input.actualDaily > 0;

  return {
    skuId: input.skuId,
    station: input.station,
    salesRegion: input.salesRegion ?? 'ALL',
    platform: input.platform,
    issueType: 'low_accuracy',
    severity: 'warning',
    message,
    suggestedDailyAvg: suggestCalibration ? input.actualDaily : input.actualDaily,
  };
}

export function buildExogenousShockReviewItem(input: {
  skuId: string;
  skuCode: string;
  station: string;
  platform: string;
  reasonLabel: string;
  note?: string;
}): ReviewItemDraft {
  return {
    skuId: input.skuId,
    station: input.station,
    platform: input.platform,
    issueType: 'exogenous_shock',
    severity: 'info',
    message: `${input.skuCode} 外生冲击（${input.reasonLabel}）${input.note ? `：${input.note}` : ''}，统计时已从核心 KPI 剔除`,
    suggestedDailyAvg: 0,
  };
}

async function upsertLowAccuracyReviewItem(
  writer: ReviewItemWriter,
  versionId: string,
  item: ReviewItemDraft,
) {
  const identity = buildReviewItemIdentity(versionId, item);

  const values = {
    severity: item.severity,
    message: item.message,
    suggestedDailyAvg:
      item.suggestedDailyAvg != null ? String(item.suggestedDailyAvg) : undefined,
  };

  await writer
    .insert(salesForecastReviewItems)
    .values({
      versionId: identity.versionId,
      skuId: identity.skuId,
      station: identity.station,
      salesRegion: identity.salesRegion,
      platform: identity.platform,
      issueType: identity.issueType,
      ...values,
    })
    .onConflictDoNothing({
      target: [
        salesForecastReviewItems.versionId,
        salesForecastReviewItems.skuId,
        salesForecastReviewItems.salesRegion,
        salesForecastReviewItems.platform,
        salesForecastReviewItems.issueType,
      ],
    });

  await writer
    .update(salesForecastReviewItems)
    .set(values)
    .where(
      and(
        eq(salesForecastReviewItems.versionId, identity.versionId),
        eq(salesForecastReviewItems.skuId, identity.skuId),
        eq(salesForecastReviewItems.salesRegion, identity.salesRegion),
        eq(salesForecastReviewItems.platform, identity.platform),
        eq(salesForecastReviewItems.issueType, identity.issueType),
        eq(salesForecastReviewItems.status, 'pending'),
      ),
    );
}

export async function computeForecastAccuracyForMonth(
  targetYear: number,
  targetMonth: number,
  options?: {
    versionId?: string;
    createReviewItems?: boolean;
    station?: string;
    platform?: string;
  },
) {
  const versionId = options?.versionId ?? (await getPrimaryPublishedVersionId());
  if (!versionId) {
    return {
      upserted: 0,
      highMapeCount: 0,
      targetMonth: formatForecastMonth(targetYear, targetMonth),
      skipped: true as const,
    };
  }

  const station = options?.station?.trim().toUpperCase();

  const forecastConditions = [
    eq(salesForecastMonthly.versionId, versionId),
    eq(salesForecastMonthly.forecastYear, targetYear),
    eq(salesForecastMonthly.month, targetMonth),
  ];
  if (station) forecastConditions.push(eq(salesForecastMonthly.station, station));
  const platformCond = forecastPlatformCondition(salesForecastMonthly.platform, options?.platform);
  if (platformCond) forecastConditions.push(platformCond);

  const forecastRowsRaw = await db
    .select({
      skuId: salesForecastMonthly.skuId,
      skuCode: skus.code,
      station: salesForecastMonthly.station,
      salesRegion: salesForecastMonthly.salesRegion,
      platform: salesForecastMonthly.platform,
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
      forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
      forecastProfileClass: salesForecastMonthly.forecastProfileClass,
      profileSegment: salesForecastMonthly.profileSegment,
      forecastDailyP10: salesForecastMonthly.forecastDailyP10,
      forecastDailyP90: salesForecastMonthly.forecastDailyP90,
    })
    .from(salesForecastMonthly)
    .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    .where(and(...forecastConditions));

  const hasRegionLeaves = forecastRowsRaw.some((row) => row.salesRegion && row.salesRegion !== 'ALL');
  const forecastRows = hasRegionLeaves
    ? forecastRowsRaw.filter((row) => row.salesRegion && row.salesRegion !== 'ALL')
    : forecastRowsRaw;

  let upserted = 0;
  let highMapeCount = 0;

  const actualDailyMap = hasRegionLeaves
    ? await loadActualMonthlyDailyAvgByRegion({
        pairs: forecastRows.map((row) => ({
          skuId: row.skuId,
          channel: row.platform,
          salesRegion: row.salesRegion,
        })),
        year: targetYear,
        month: targetMonth,
      })
    : await loadActualMonthlyDailyAvgForPairs({
        pairs: forecastRows.map((row) => ({ skuId: row.skuId, channel: row.platform })),
        year: targetYear,
        month: targetMonth,
      });

  const computedAt = new Date();

  for (let offset = 0; offset < forecastRows.length; offset += ACCURACY_UPSERT_CHUNK) {
    const chunk = forecastRows.slice(offset, offset + ACCURACY_UPSERT_CHUNK);
    type AccuracyUpsertRow = {
      skuId: string;
      station: string;
      salesRegion: string;
      platform: string;
      forecastYear: number;
      month: number;
      versionId: string;
      forecastDailyAvg: string;
      actualDailyAvg: string;
      biasRate: string | null;
      mape: string | null;
      computedAt: Date;
    };
    const accuracyRows: AccuracyUpsertRow[] = [];
    const reviewDrafts: ReviewItemDraft[] = [];

    for (const row of chunk) {
      const forecastDaily = Number(row.forecastDailyAvg);
      const salesRegion = row.salesRegion ?? 'ALL';
      const actualDaily =
        actualDailyMap.get(
          actualDailyLookupKey(row.skuId, row.platform, hasRegionLeaves ? salesRegion : undefined),
        ) ?? 0;

      if (!shouldPersistAccuracyRow({ forecastDaily, actualDaily })) {
        continue;
      }

      const profileClass = (row.forecastProfileClass as ProfileClass | null) ?? null;
      const { biasRate, mape } = computeAccuracyRowMetrics({ forecastDaily, actualDaily });

      if (shouldCreateLowAccuracyReviewItem({ mape, actualDaily, forecastDaily })) {
        highMapeCount++;
        if (options?.createReviewItems !== false) {
          reviewDrafts.push(
            buildLowAccuracyReviewItem({
              skuId: row.skuId,
              skuCode: row.skuCode,
              station: row.station,
              salesRegion,
              platform: row.platform,
              targetYear,
              targetMonth,
              mape,
              actualDaily,
              forecastDaily,
              profileClass,
            }),
          );
        }
      }

      accuracyRows.push({
        skuId: row.skuId,
        station: row.station,
        salesRegion,
        platform: row.platform,
        forecastYear: targetYear,
        month: targetMonth,
        versionId,
        forecastDailyAvg: String(forecastDaily),
        actualDailyAvg: String(actualDaily),
        biasRate: biasRate != null ? String(biasRate) : null,
        mape: mape != null ? String(mape) : null,
        computedAt,
      });
    }

    if (accuracyRows.length === 0) {
      await yieldToEventLoop();
      continue;
    }

    await db.transaction(async (tx) => {
      await tx
        .insert(forecastAccuracyMonthly)
        .values(accuracyRows)
        .onConflictDoUpdate({
          target: [
            forecastAccuracyMonthly.skuId,
            forecastAccuracyMonthly.salesRegion,
            forecastAccuracyMonthly.platform,
            forecastAccuracyMonthly.forecastYear,
            forecastAccuracyMonthly.month,
            forecastAccuracyMonthly.versionId,
          ],
          set: {
            forecastDailyAvg: sql`excluded.forecast_daily_avg`,
            actualDailyAvg: sql`excluded.actual_daily_avg`,
            biasRate: sql`excluded.bias_rate`,
            mape: sql`excluded.mape`,
            computedAt: sql`excluded.computed_at`,
          },
        });

      for (const item of reviewDrafts) {
        await upsertLowAccuracyReviewItem(tx, versionId, item);
      }
    });

    upserted += accuracyRows.length;
    await yieldToEventLoop();
  }

  return {
    upserted,
    highMapeCount,
    targetMonth: formatForecastMonth(targetYear, targetMonth),
    skipped: false as const,
  };
}

export function buildForecastAccuracyBacktestSummary(input: {
  monthResults: Array<{
    year: number;
    month: number;
    upserted: number;
    highMapeCount: number;
    skipped?: boolean;
  }>;
  totalUpserted: number;
  totalHighMapeCount: number;
}): string {
  const lines = [
    '【批量准确率回测】',
    `回测月份数：${input.monthResults.length}`,
    `写入准确率记录：${input.totalUpserted}`,
    `高偏差 SKU 次数（MAPE>30%）：${input.totalHighMapeCount}`,
  ];

  if (input.monthResults.length) {
    lines.push('', '分月统计：');
    for (const month of input.monthResults) {
      const label = formatForecastMonth(month.year, month.month);
      if (month.skipped) {
        lines.push(`- ${label}：跳过（无可用预测版本）`);
        continue;
      }
      lines.push(`- ${label}：${month.upserted} 条记录，高偏差 ${month.highMapeCount} 次`);
    }
  }

  return lines.join('\n');
}

/** 从已落库的准确率记录重建【批量准确率回测】摘要（刷新后仍可展示）。 */
export async function buildPersistedForecastAccuracyBacktestSummary(params: {
  versionId: string;
  station?: string;
  platform?: string;
  year?: number;
  month?: number;
}): Promise<string | null> {
  const conditions = [eq(forecastAccuracyMonthly.versionId, params.versionId)];
  if (params.year) conditions.push(eq(forecastAccuracyMonthly.forecastYear, params.year));
  if (params.month) conditions.push(eq(forecastAccuracyMonthly.month, params.month));
  if (params.station) conditions.push(eq(forecastAccuracyMonthly.station, params.station));
  const platformCond = forecastPlatformCondition(forecastAccuracyMonthly.platform, params.platform);
  if (platformCond) conditions.push(platformCond);

  const rows = await db
    .select({
      year: forecastAccuracyMonthly.forecastYear,
      month: forecastAccuracyMonthly.month,
      upserted: sql<number>`count(*)::int`,
      highMapeCount: sql<number>`count(*) filter (
        where (
          ${forecastAccuracyMonthly.mape} is not null
          and ${forecastAccuracyMonthly.mape}::float > 0.3
        )
        or (
          ${forecastAccuracyMonthly.actualDailyAvg}::float = 0
          and ${forecastAccuracyMonthly.forecastDailyAvg}::float > 0
        )
      )::int`,
    })
    .from(forecastAccuracyMonthly)
    .where(and(...conditions))
    .groupBy(forecastAccuracyMonthly.forecastYear, forecastAccuracyMonthly.month)
    .orderBy(forecastAccuracyMonthly.forecastYear, forecastAccuracyMonthly.month);

  if (!rows.length) return null;

  const monthResults = rows.map((row) => ({
    year: row.year,
    month: row.month,
    upserted: Number(row.upserted) || 0,
    highMapeCount: Number(row.highMapeCount) || 0,
  }));
  const totalUpserted = monthResults.reduce((sum, m) => sum + m.upserted, 0);
  const totalHighMapeCount = monthResults.reduce((sum, m) => sum + m.highMapeCount, 0);

  return buildForecastAccuracyBacktestSummary({
    monthResults,
    totalUpserted,
    totalHighMapeCount,
  });
}

export async function computeForecastAccuracyBacktest(input?: {
  monthCount?: number;
  versionId?: string;
  createReviewItems?: boolean;
  today?: Date;
}) {
  const today = input?.today ?? new Date();
  const months = input?.versionId
    ? await listVersionCompletedBacktestMonths(input.versionId, today)
    : buildCompletedCalendarMonths(
        Math.min(24, Math.max(1, Math.floor(input?.monthCount ?? 6))),
        today,
      );
  const monthCount = months.length;
  const monthResults: Array<{
    year: number;
    month: number;
    upserted: number;
    highMapeCount: number;
    skipped?: boolean;
  }> = [];

  let totalUpserted = 0;
  let totalHighMapeCount = 0;

  for (const { year, month } of months) {
    const result = await computeForecastAccuracyForMonth(year, month, {
      versionId: input?.versionId,
      createReviewItems: input?.createReviewItems,
    });
    monthResults.push({
      year,
      month,
      upserted: result.upserted,
      highMapeCount: result.highMapeCount,
      skipped: result.skipped,
    });
    totalUpserted += result.upserted;
    totalHighMapeCount += result.highMapeCount;
  }

  const summary = buildForecastAccuracyBacktestSummary({
    monthResults,
    totalUpserted,
    totalHighMapeCount,
  });

  return {
    monthCount,
    monthResults,
    totalUpserted,
    totalHighMapeCount,
    summary,
  };
}

export async function getVersionAccuracyWmape(versionId: string): Promise<number | null> {
  const [row] = await db
    .select({
      wmape: sql<number | null>`avg(${forecastAccuracyMonthly.mape}) filter (
        where ${forecastAccuracyMonthly.forecastDailyAvg}::float > 0
      )::float`,
    })
    .from(forecastAccuracyMonthly)
    .where(eq(forecastAccuracyMonthly.versionId, versionId));
  return row?.wmape != null ? Number(row.wmape) : null;
}

export type ForecastAccuracyRowKind = 'predicted' | 'miss';

function accuracyRowKindCondition(kind: ForecastAccuracyRowKind) {
  if (kind === 'miss') {
    return and(
      sql`${forecastAccuracyMonthly.forecastDailyAvg}::float <= 0`,
      sql`${forecastAccuracyMonthly.actualDailyAvg}::float > 0`,
    )!;
  }
  return sql`${forecastAccuracyMonthly.forecastDailyAvg}::float > 0`;
}

export async function listForecastAccuracy(params?: {
  year?: number;
  month?: number;
  station?: string;
  platform?: string;
  versionId?: string;
  /** predicted=预测>0；miss=漏报（预测=0 且实际>0） */
  rowKind?: ForecastAccuracyRowKind;
  page?: number;
  pageSize?: number;
  limit?: number;
  projectGroupScope?: ProjectGroupScope;
}) {
  if (
    params?.projectGroupScope?.mode === 'restricted' &&
    params.projectGroupScope.groups.length === 0
  ) {
    const page = Math.max(1, params?.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params?.pageSize ?? params?.limit ?? 20));
    return { items: [], total: 0, page, pageSize };
  }
  const page = Math.max(1, params?.page ?? 1);
  const pageSize = Math.min(
    100,
    Math.max(1, params?.pageSize ?? params?.limit ?? 20),
  );
  const offset = (page - 1) * pageSize;
  const rowKind = params?.rowKind ?? 'predicted';
  const conditions = [accuracyRowKindCondition(rowKind)];
  if (params?.year) conditions.push(eq(forecastAccuracyMonthly.forecastYear, params.year));
  if (params?.month) conditions.push(eq(forecastAccuracyMonthly.month, params.month));
  if (params?.station) conditions.push(eq(forecastAccuracyMonthly.station, params.station));
  const platformCond = forecastPlatformCondition(forecastAccuracyMonthly.platform, params?.platform);
  if (platformCond) conditions.push(platformCond);
  if (params?.versionId) conditions.push(eq(forecastAccuracyMonthly.versionId, params.versionId));
  const skuScopeCond = params?.projectGroupScope
    ? skuProjectGroupCondition(params.projectGroupScope)
    : undefined;
  if (skuScopeCond) conditions.push(skuScopeCond);
  const where = and(...conditions);

  const base = db
    .select({
      id: forecastAccuracyMonthly.id,
      skuId: forecastAccuracyMonthly.skuId,
      skuCode: skus.code,
      skuName: skus.name,
      projectGroup: skus.projectGroup,
      station: forecastAccuracyMonthly.station,
      platform: forecastAccuracyMonthly.platform,
      forecastYear: forecastAccuracyMonthly.forecastYear,
      month: forecastAccuracyMonthly.month,
      forecastDailyAvg: forecastAccuracyMonthly.forecastDailyAvg,
      actualDailyAvg: forecastAccuracyMonthly.actualDailyAvg,
      biasRate: forecastAccuracyMonthly.biasRate,
      mape: forecastAccuracyMonthly.mape,
      computedAt: forecastAccuracyMonthly.computedAt,
      profileSegment: salesForecastMonthly.profileSegment,
      horizonFactors: salesForecastMonthly.horizonFactors,
      skuActive: skus.isActive,
      forecastMatrixId: salesForecastMonthly.id,
      skipReviewMessage: salesForecastReviewItems.message,
    })
    .from(forecastAccuracyMonthly)
    .innerJoin(skus, eq(skus.id, forecastAccuracyMonthly.skuId))
    .leftJoin(
      salesForecastMonthly,
      and(
        eq(salesForecastMonthly.versionId, forecastAccuracyMonthly.versionId),
        eq(salesForecastMonthly.skuId, forecastAccuracyMonthly.skuId),
        eq(salesForecastMonthly.station, forecastAccuracyMonthly.station),
        eq(salesForecastMonthly.platform, forecastAccuracyMonthly.platform),
        eq(salesForecastMonthly.forecastYear, forecastAccuracyMonthly.forecastYear),
        eq(salesForecastMonthly.month, forecastAccuracyMonthly.month),
      ),
    )
    .leftJoin(
      salesForecastReviewItems,
      and(
        eq(salesForecastReviewItems.versionId, forecastAccuracyMonthly.versionId),
        eq(salesForecastReviewItems.skuId, forecastAccuracyMonthly.skuId),
        eq(salesForecastReviewItems.station, forecastAccuracyMonthly.station),
        eq(salesForecastReviewItems.platform, forecastAccuracyMonthly.platform),
        eq(salesForecastReviewItems.issueType, 'forecast_skipped'),
      ),
    )
    .$dynamic();

  const [rows, countRow] = await Promise.all([
    base
      .where(where)
      .orderBy(skus.code, forecastAccuracyMonthly.forecastYear, forecastAccuracyMonthly.month)
      .limit(pageSize)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(forecastAccuracyMonthly)
      .innerJoin(skus, eq(skus.id, forecastAccuracyMonthly.skuId))
      .where(where),
  ]);

  return {
    items: rows.map((r) => {
      const {
        horizonFactors,
        skuActive,
        forecastMatrixId,
        skipReviewMessage,
        ...rest
      } = r;
      const forecastDailyAvg = Number(r.forecastDailyAvg);
      const actualDailyAvg = Number(r.actualDailyAvg);
      const metrics = computeAccuracyRowMetrics({
        forecastDaily: forecastDailyAvg,
        actualDaily: actualDailyAvg,
      });
      const profileSegment = r.profileSegment?.trim() || null;
      const projectGroup = r.projectGroup?.trim() || null;
      const missReason = metrics.isZeroForecastMiss
        ? classifyMissReason({
            profileSegment,
            hasForecastMatrixRow: Boolean(forecastMatrixId),
            skuActive,
            reviewMessage: skipReviewMessage,
            horizonFactors,
          })
        : null;
      return {
        ...rest,
        forecastMonth: formatForecastMonth(r.forecastYear, r.month),
        forecastDailyAvg,
        actualDailyAvg,
        biasRate: r.biasRate != null ? Number(r.biasRate) : metrics.biasRate,
        biasVsActual: metrics.biasVsActual,
        mape: r.mape != null ? Number(r.mape) : metrics.mape,
        projectGroup,
        profileSegment,
        profileSegmentLabel: profileSegment ? segmentLabel(profileSegment) : null,
        isZeroForecastMiss: metrics.isZeroForecastMiss,
        missReason,
      };
    }),
    total: countRow[0]?.count ?? 0,
    page,
    pageSize,
  };
}

export async function buildForecastAccuracyExportCsv(params: {
  versionId: string;
  station?: string;
  platform?: string;
  year?: number;
  month?: number;
  rowKind?: ForecastAccuracyRowKind;
  limit?: number;
  projectGroupScope?: ProjectGroupScope;
}): Promise<{ csv: string; rowCount: number }> {
  if (
    params.projectGroupScope?.mode === 'restricted' &&
    params.projectGroupScope.groups.length === 0
  ) {
    return { csv: buildCsv([], []), rowCount: 0 };
  }
  const limit = Math.min(Math.max(1, params.limit ?? 100_000), 100_000);
  const rowKind = params.rowKind ?? 'predicted';
  const conditions = [
    eq(forecastAccuracyMonthly.versionId, params.versionId),
    accuracyRowKindCondition(rowKind),
  ];
  if (params.year) conditions.push(eq(forecastAccuracyMonthly.forecastYear, params.year));
  if (params.month) conditions.push(eq(forecastAccuracyMonthly.month, params.month));
  if (params.station) conditions.push(eq(forecastAccuracyMonthly.station, params.station));
  const platformCond = forecastPlatformCondition(forecastAccuracyMonthly.platform, params.platform);
  if (platformCond) conditions.push(platformCond);
  const skuScopeCond = params.projectGroupScope
    ? skuProjectGroupCondition(params.projectGroupScope)
    : undefined;
  if (skuScopeCond) conditions.push(skuScopeCond);
  const where = and(...conditions);

  const rows = await db
    .select({
      skuCode: skus.code,
      skuName: skus.name,
      projectGroup: skus.projectGroup,
      station: forecastAccuracyMonthly.station,
      platform: forecastAccuracyMonthly.platform,
      forecastYear: forecastAccuracyMonthly.forecastYear,
      month: forecastAccuracyMonthly.month,
      forecastDailyAvg: forecastAccuracyMonthly.forecastDailyAvg,
      actualDailyAvg: forecastAccuracyMonthly.actualDailyAvg,
      mape: forecastAccuracyMonthly.mape,
      profileSegment: salesForecastMonthly.profileSegment,
      horizonFactors: salesForecastMonthly.horizonFactors,
      skuActive: skus.isActive,
      forecastMatrixId: salesForecastMonthly.id,
      skipReviewMessage: salesForecastReviewItems.message,
    })
    .from(forecastAccuracyMonthly)
    .innerJoin(skus, eq(skus.id, forecastAccuracyMonthly.skuId))
    .leftJoin(
      salesForecastMonthly,
      and(
        eq(salesForecastMonthly.versionId, forecastAccuracyMonthly.versionId),
        eq(salesForecastMonthly.skuId, forecastAccuracyMonthly.skuId),
        eq(salesForecastMonthly.station, forecastAccuracyMonthly.station),
        eq(salesForecastMonthly.platform, forecastAccuracyMonthly.platform),
        eq(salesForecastMonthly.forecastYear, forecastAccuracyMonthly.forecastYear),
        eq(salesForecastMonthly.month, forecastAccuracyMonthly.month),
      ),
    )
    .leftJoin(
      salesForecastReviewItems,
      and(
        eq(salesForecastReviewItems.versionId, forecastAccuracyMonthly.versionId),
        eq(salesForecastReviewItems.skuId, forecastAccuracyMonthly.skuId),
        eq(salesForecastReviewItems.station, forecastAccuracyMonthly.station),
        eq(salesForecastReviewItems.platform, forecastAccuracyMonthly.platform),
        eq(salesForecastReviewItems.issueType, 'forecast_skipped'),
      ),
    )
    .where(where)
    .orderBy(skus.code, forecastAccuracyMonthly.forecastYear, forecastAccuracyMonthly.month)
    .limit(limit);

  const headers =
    rowKind === 'miss'
      ? [...FORECAST_ACCURACY_MISS_DETAIL_CSV_HEADERS]
      : [...FORECAST_ACCURACY_DETAIL_CSV_HEADERS];

  const csv = buildCsv(
    headers,
    rows.map((r) => {
      const forecastDailyAvg = Number(r.forecastDailyAvg);
      const actualDailyAvg = Number(r.actualDailyAvg);
      const { biasVsActual } = computeAccuracyRowMetrics({
        forecastDaily: forecastDailyAvg,
        actualDaily: actualDailyAvg,
      });
      const profileSegment = r.profileSegment?.trim() || '';
      const projectGroup = r.projectGroup?.trim() || '-';
      const base = [
        r.skuCode,
        projectGroup,
        profileSegment ? segmentLabel(profileSegment) : '-',
        r.platform,
        excelKeepYmText(formatForecastMonth(r.forecastYear, r.month)),
        formatAccuracyDailyDisplay(forecastDailyAvg),
        formatAccuracyDailyDisplay(actualDailyAvg),
      ];
      if (rowKind === 'miss') {
        return [
          ...base,
          classifyMissReason({
            profileSegment,
            hasForecastMatrixRow: Boolean(r.forecastMatrixId),
            skuActive: r.skuActive,
            reviewMessage: r.skipReviewMessage,
            horizonFactors: r.horizonFactors,
          }),
        ];
      }
      return [...base, formatAccuracyBiasVsActualDisplay(biasVsActual)];
    }),
  );

  return { csv, rowCount: rows.length };
}

export async function buildForecastAccuracySkuExportCsv(params: {
  versionId: string;
  station?: string;
  platform?: string;
  year?: number;
  month?: number;
  rowKind?: ForecastAccuracyRowKind;
  limit?: number;
  projectGroupScope?: ProjectGroupScope;
}): Promise<{ csv: string; rowCount: number }> {
  if (
    params.projectGroupScope?.mode === 'restricted' &&
    params.projectGroupScope.groups.length === 0
  ) {
    return { csv: buildCsv([], []), rowCount: 0 };
  }
  const limit = Math.min(Math.max(1, params.limit ?? 100_000), 100_000);
  const rowKind = params.rowKind ?? 'predicted';
  const conditions = [
    eq(forecastAccuracyMonthly.versionId, params.versionId),
    accuracyRowKindCondition(rowKind),
  ];
  if (params.year) conditions.push(eq(forecastAccuracyMonthly.forecastYear, params.year));
  if (params.month) conditions.push(eq(forecastAccuracyMonthly.month, params.month));
  if (params.station) conditions.push(eq(forecastAccuracyMonthly.station, params.station));
  const platformCond = forecastPlatformCondition(forecastAccuracyMonthly.platform, params.platform);
  if (platformCond) conditions.push(platformCond);
  const skuScopeCond = params.projectGroupScope
    ? skuProjectGroupCondition(params.projectGroupScope)
    : undefined;
  if (skuScopeCond) conditions.push(skuScopeCond);
  const where = and(...conditions);

  const rows = await db
    .select({
      skuCode: skus.code,
      skuName: skus.name,
      projectGroup: skus.projectGroup,
      station: forecastAccuracyMonthly.station,
      platform: forecastAccuracyMonthly.platform,
      forecastDailyAvg: forecastAccuracyMonthly.forecastDailyAvg,
      actualDailyAvg: forecastAccuracyMonthly.actualDailyAvg,
      profileSegment: salesForecastMonthly.profileSegment,
      horizonFactors: salesForecastMonthly.horizonFactors,
      skuActive: skus.isActive,
      forecastMatrixId: salesForecastMonthly.id,
      skipReviewMessage: salesForecastReviewItems.message,
    })
    .from(forecastAccuracyMonthly)
    .innerJoin(skus, eq(skus.id, forecastAccuracyMonthly.skuId))
    .leftJoin(
      salesForecastMonthly,
      and(
        eq(salesForecastMonthly.versionId, forecastAccuracyMonthly.versionId),
        eq(salesForecastMonthly.skuId, forecastAccuracyMonthly.skuId),
        eq(salesForecastMonthly.station, forecastAccuracyMonthly.station),
        eq(salesForecastMonthly.platform, forecastAccuracyMonthly.platform),
        eq(salesForecastMonthly.forecastYear, forecastAccuracyMonthly.forecastYear),
        eq(salesForecastMonthly.month, forecastAccuracyMonthly.month),
      ),
    )
    .leftJoin(
      salesForecastReviewItems,
      and(
        eq(salesForecastReviewItems.versionId, forecastAccuracyMonthly.versionId),
        eq(salesForecastReviewItems.skuId, forecastAccuracyMonthly.skuId),
        eq(salesForecastReviewItems.station, forecastAccuracyMonthly.station),
        eq(salesForecastReviewItems.platform, forecastAccuracyMonthly.platform),
        eq(salesForecastReviewItems.issueType, 'forecast_skipped'),
      ),
    )
    .where(where)
    .orderBy(skus.code, forecastAccuracyMonthly.station, forecastAccuracyMonthly.platform);

  if (rowKind === 'miss') {
    type MissSkuAgg = {
      skuCode: string;
      skuName: string;
      projectGroup: string;
      station: string;
      platform: string;
      profileSegment: string;
      missRows: number;
      actualSum: number;
      reasons: string[];
    };
    const byKey = new Map<string, MissSkuAgg>();
    for (const row of rows) {
      const key = `${row.skuCode}|${row.station}|${row.platform}`;
      const actualDaily = Number(row.actualDailyAvg);
      const profileSegment = row.profileSegment?.trim() || '';
      const missReason = classifyMissReason({
        profileSegment,
        hasForecastMatrixRow: Boolean(row.forecastMatrixId),
        skuActive: row.skuActive,
        reviewMessage: row.skipReviewMessage,
        horizonFactors: row.horizonFactors,
      });
      let agg = byKey.get(key);
      if (!agg) {
        agg = {
          skuCode: row.skuCode,
          skuName: row.skuName ?? '',
          projectGroup: row.projectGroup?.trim() || '',
          station: row.station,
          platform: row.platform,
          profileSegment,
          missRows: 0,
          actualSum: 0,
          reasons: [],
        };
        byKey.set(key, agg);
      }
      if (!agg.projectGroup && row.projectGroup?.trim()) {
        agg.projectGroup = row.projectGroup.trim();
      }
      if (!agg.profileSegment && profileSegment) {
        agg.profileSegment = profileSegment;
      }
      agg.missRows += 1;
      agg.actualSum += actualDaily;
      agg.reasons.push(missReason);
    }

    const skuRows = [...byKey.values()]
      .sort((a, b) => b.actualSum - a.actualSum || b.missRows - a.missRows)
      .slice(0, limit);

    const csv = buildCsv(
      ['商品编码', '项目组', '商品分层', '平台', '漏报行数', '实际日均合计', '原因'],
      skuRows.map((r) => [
        r.skuCode,
        r.projectGroup || '-',
        r.profileSegment ? segmentLabel(r.profileSegment) : '-',
        r.platform,
        r.missRows,
        formatAccuracyDailyDisplay(r.actualSum),
        pickMostCommonReason(r.reasons),
      ]),
    );
    return { csv, rowCount: skuRows.length };
  }

  type SkuAgg = {
    skuCode: string;
    skuName: string;
    projectGroup: string;
    station: string;
    platform: string;
    profileSegment: string;
    comparableRows: number;
    ghostRows: number;
    actualSum: number;
    forecastSum: number;
    absErrSum: number;
    signedErrSum: number;
  };

  const byKey = new Map<string, SkuAgg>();
  for (const row of rows) {
    const key = `${row.skuCode}|${row.station}|${row.platform}`;
    const forecastDaily = Number(row.forecastDailyAvg);
    const actualDaily = Number(row.actualDailyAvg);
    let agg = byKey.get(key);
    if (!agg) {
      agg = {
        skuCode: row.skuCode,
        skuName: row.skuName ?? '',
        projectGroup: row.projectGroup?.trim() || '',
        station: row.station,
        platform: row.platform,
        profileSegment: row.profileSegment?.trim() || '',
        comparableRows: 0,
        ghostRows: 0,
        actualSum: 0,
        forecastSum: 0,
        absErrSum: 0,
        signedErrSum: 0,
      };
      byKey.set(key, agg);
    }
    if (!agg.projectGroup && row.projectGroup?.trim()) {
      agg.projectGroup = row.projectGroup.trim();
    }
    if (!agg.profileSegment && row.profileSegment?.trim()) {
      agg.profileSegment = row.profileSegment.trim();
    }
    agg.comparableRows += 1;
    if (actualDaily > 0) {
      agg.actualSum += actualDaily;
      agg.forecastSum += forecastDaily;
      agg.absErrSum += Math.abs(forecastDaily - actualDaily);
      agg.signedErrSum += forecastDaily - actualDaily;
    } else {
      agg.ghostRows += 1;
    }
  }

  const skuRows = [...byKey.values()]
    .map((agg) => {
      const rawWmape = agg.actualSum > 0 ? agg.absErrSum / agg.actualSum : null;
      const wmape = capSkuWmapeForStats(rawWmape);
      const bias = agg.actualSum > 0 ? agg.signedErrSum / agg.actualSum : null;
      return { ...agg, rawWmape, wmape, bias };
    })
    .sort((a, b) => (b.wmape ?? 0) - (a.wmape ?? 0))
    .slice(0, limit);

  const csv = buildCsv(
    [
      '商品编码',
      '项目组',
      '商品分层',
      '平台',
      '可比行数',
      '零销误预测',
      '实际日均合计',
      '预测日均合计',
      '偏差',
    ],
    skuRows.map((r) => [
      r.skuCode,
      r.projectGroup || '-',
      r.profileSegment ? segmentLabel(r.profileSegment) : '-',
      r.platform,
      r.comparableRows,
      r.ghostRows,
      formatAccuracyDailyDisplay(r.actualSum),
      formatAccuracyDailyDisplay(r.forecastSum),
      formatAccuracyBiasVsActualDisplay(r.bias),
    ]),
  );

  return { csv, rowCount: skuRows.length };
}

export async function summarizeForecastAccuracy(
  params?: AccuracySummaryOptions,
): Promise<ForecastAccuracySummary> {
  const conditions = [];
  if (params?.versionId) {
    conditions.push(eq(forecastAccuracyMonthly.versionId, params.versionId));
  }
  if (params?.year) conditions.push(eq(forecastAccuracyMonthly.forecastYear, params.year));
  if (params?.month) conditions.push(eq(forecastAccuracyMonthly.month, params.month));
  if (params?.station) conditions.push(eq(forecastAccuracyMonthly.station, params.station));
  const platformCond = forecastPlatformCondition(forecastAccuracyMonthly.platform, params?.platform);
  if (platformCond) conditions.push(platformCond);
  const skuScopeCond = params?.projectGroupScope
    ? skuProjectGroupCondition(params.projectGroupScope)
    : undefined;
  if (skuScopeCond) conditions.push(skuScopeCond);
  const where = conditions.length ? and(...conditions) : undefined;

  const rows = await db
    .select({
      skuId: forecastAccuracyMonthly.skuId,
      skuCode: skus.code,
      category: skus.category,
      actualDailyAvg: forecastAccuracyMonthly.actualDailyAvg,
      forecastDailyAvg: forecastAccuracyMonthly.forecastDailyAvg,
      biasRate: forecastAccuracyMonthly.biasRate,
      mape: forecastAccuracyMonthly.mape,
      forecastYear: forecastAccuracyMonthly.forecastYear,
      month: forecastAccuracyMonthly.month,
      profileSegment: salesForecastMonthly.profileSegment,
      forecastDailyP10: salesForecastMonthly.forecastDailyP10,
      forecastDailyP90: salesForecastMonthly.forecastDailyP90,
      forecastProfileClass: salesForecastMonthly.forecastProfileClass,
    })
    .from(forecastAccuracyMonthly)
    .innerJoin(skus, eq(skus.id, forecastAccuracyMonthly.skuId))
    .leftJoin(
      salesForecastMonthly,
      and(
        eq(salesForecastMonthly.versionId, forecastAccuracyMonthly.versionId),
        eq(salesForecastMonthly.skuId, forecastAccuracyMonthly.skuId),
        eq(salesForecastMonthly.station, forecastAccuracyMonthly.station),
        eq(salesForecastMonthly.platform, forecastAccuracyMonthly.platform),
        eq(salesForecastMonthly.forecastYear, forecastAccuracyMonthly.forecastYear),
        eq(salesForecastMonthly.month, forecastAccuracyMonthly.month),
      ),
    )
    .where(where);

  let persistedSegments = 0;
  const accuracyInputs = rows.map((row) => {
    const hasPersisted = Boolean(row.profileSegment);
    if (hasPersisted) persistedSegments += 1;
    return {
      skuId: row.skuId,
      skuCode: row.skuCode,
      category: row.category,
      actualDaily: Number(row.actualDailyAvg),
      forecastDaily: Number(row.forecastDailyAvg),
      mape: row.mape != null ? Number(row.mape) : null,
      biasRate: row.biasRate != null ? Number(row.biasRate) : null,
      forecastYear: row.forecastYear,
      month: row.month,
      profileSegment: row.profileSegment ?? undefined,
      forecastDailyP10: row.forecastDailyP10 != null ? Number(row.forecastDailyP10) : null,
      forecastDailyP90: row.forecastDailyP90 != null ? Number(row.forecastDailyP90) : null,
      classificationEstimated: !hasPersisted,
    };
  });

  const classificationSource: 'persisted' | 'estimated' =
    accuracyInputs.length > 0 && persistedSegments === accuracyInputs.length
      ? 'persisted'
      : persistedSegments > 0
        ? 'persisted'
        : 'estimated';

  const segmentBySku = new Map<string, string>();
  for (const row of accuracyInputs) {
    if (row.profileSegment) {
      segmentBySku.set(row.skuCode, row.profileSegment);
    }
  }

  const tierSummary = summarizeAccuracyByTier(accuracyInputs);
  const matrix = summarizeAccuracyMatrix(accuracyInputs, {
    asOf: params?.asOf,
    segmentBySku: segmentBySku.size > 0 ? (segmentBySku as Map<string, import('./forecast-profile-class.js').ProfileSegment>) : undefined,
  });
  const byHorizonBand = summarizeAccuracyByHorizonBand(accuracyInputs, params?.asOf);

  const byProfileClass = (['A', 'B', 'C', 'D'] as ProfileClass[]).map((profileClass) => {
    const classRows = accuracyInputs.filter((row) => {
      if (row.profileSegment) {
        return row.profileSegment.startsWith(`${profileClass}:`);
      }
      const monthly = [row.actualDaily];
      return classifyForecastProfile(monthly) === profileClass;
    });
    const comparable = classRows.filter((r) => r.actualDaily > 0);
    const wmape = computeMonthlyAvgWmape(classRows);
    const weightedBias = computeMonthlyAvgMape(classRows);
    return {
      profileClass,
      skuCount: new Set(classRows.map((r) => r.skuCode)).size,
      comparableRows: comparable.length,
      wmape,
      weightedBias,
    };
  });

  const dGhostCount = accuracyInputs.filter(
    (row) =>
      (row.profileSegment?.startsWith('D:') || row.profileSegment === 'D:floor') &&
      row.actualDaily === 0 &&
      row.forecastDaily > 0,
  ).length;

  const cPoolComparableRows = accuracyInputs.filter(
    (row) => row.profileSegment === 'C:pool' && row.actualDaily > 0,
  ).length;

  return {
    ...tierSummary,
    byHorizonBand,
    byProfileClass,
    bySegment: matrix.bySegment,
    matrix,
    classificationSource,
    dGhostCount,
    cPoolComparableRows,
  };
}

export type AccuracySummaryOptions = {
  versionId?: string;
  year?: number;
  month?: number;
  station?: string;
  platform?: string;
  asOf?: Date;
  projectGroupScope?: ProjectGroupScope;
};
