import { desc, eq, max, sql } from 'drizzle-orm';
import { db, salesHistory, stockPositionRuns, taskRuns } from '@scm/db';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';

export type FreshnessOverall = 'fresh' | 'partial' | 'stale' | 'running';

export type DataFreshnessPayload = {
  businessDate: string;
  salesDaily: {
    latestDate: string | null;
    syncedAt: string | null;
    status: 'ok' | 'stale' | 'missing';
  };
  stockPosition: {
    snapshotDate: string | null;
    status: 'published' | 'partial' | 'failed' | null;
    stale: string[];
    createdAt: string | null;
  };
  dailyPipeline: {
    status: 'running' | 'success' | 'failed' | null;
    finishedAt: string | null;
    startedAt: string | null;
    isToday: boolean;
  };
  overall: FreshnessOverall;
  calculatedAt: string;
};

type StockPositionSources = {
  stale?: unknown;
  [key: string]: unknown;
};

function parseStaleList(sources: unknown): string[] {
  if (!sources || typeof sources !== 'object') return [];
  const stale = (sources as StockPositionSources).stale;
  if (!Array.isArray(stale)) return [];
  return stale.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

export function resolveDataFreshnessOverall(input: {
  salesStatus: DataFreshnessPayload['salesDaily']['status'];
  stockStatus: DataFreshnessPayload['stockPosition']['status'];
  pipelineStatus: DataFreshnessPayload['dailyPipeline']['status'];
  pipelineIsToday: boolean;
}): FreshnessOverall {
  if (input.pipelineStatus === 'running') return 'running';
  if (input.stockStatus === 'partial' || input.salesStatus === 'stale') return 'partial';
  if (
    input.salesStatus === 'missing' ||
    input.stockStatus === 'failed' ||
    input.stockStatus == null ||
    input.pipelineStatus === 'failed' ||
    (input.pipelineStatus !== 'success' && !input.pipelineIsToday)
  ) {
    return 'stale';
  }
  if (input.pipelineStatus === 'success' && input.pipelineIsToday && input.salesStatus === 'ok') {
    return 'fresh';
  }
  return 'partial';
}

let cache: { expiresAt: number; payload: DataFreshnessPayload } | null = null;
const CACHE_TTL_MS = 60_000;

export function clearDataFreshnessCacheForTests() {
  cache = null;
}

export async function getDataFreshness(now: Date = new Date()): Promise<DataFreshnessPayload> {
  if (cache && cache.expiresAt > Date.now()) return cache.payload;

  const businessDate = getShanghaiBusinessDate(now);

  const [[salesAgg], [stockRun], [pipelineRun]] = await Promise.all([
    db
      .select({
        latestDate: max(salesHistory.saleDate),
        syncedAt: sql<string | null>`max(${salesHistory.createdAt})::text`,
      })
      .from(salesHistory),
    db
      .select({
        snapshotDate: stockPositionRuns.snapshotDate,
        status: stockPositionRuns.status,
        sources: stockPositionRuns.sources,
        createdAt: stockPositionRuns.createdAt,
      })
      .from(stockPositionRuns)
      .orderBy(desc(stockPositionRuns.createdAt))
      .limit(1),
    db
      .select({
        status: taskRuns.status,
        startedAt: taskRuns.startedAt,
        finishedAt: taskRuns.finishedAt,
      })
      .from(taskRuns)
      .where(eq(taskRuns.taskName, 'daily_inventory_pipeline'))
      .orderBy(desc(taskRuns.startedAt))
      .limit(1),
  ]);

  const latestSalesDate =
    salesAgg?.latestDate != null ? String(salesAgg.latestDate).slice(0, 10) : null;
  const salesStatus: DataFreshnessPayload['salesDaily']['status'] =
    !latestSalesDate
      ? 'missing'
      : latestSalesDate >= businessDate
        ? 'ok'
        : 'stale';

  const stockStatus = (stockRun?.status as DataFreshnessPayload['stockPosition']['status']) ?? null;
  const stale = parseStaleList(stockRun?.sources);
  const stockSnapshotDate = stockRun?.snapshotDate
    ? String(stockRun.snapshotDate).slice(0, 10)
    : null;

  const pipelineStartedAt = pipelineRun?.startedAt ?? null;
  const pipelineIsToday = pipelineStartedAt
    ? getShanghaiBusinessDate(pipelineStartedAt) === businessDate
    : false;
  const pipelineStatus =
    (pipelineRun?.status as DataFreshnessPayload['dailyPipeline']['status']) ?? null;

  const payload: DataFreshnessPayload = {
    businessDate,
    salesDaily: {
      latestDate: latestSalesDate,
      syncedAt: salesAgg?.syncedAt ?? null,
      status: salesStatus,
    },
    stockPosition: {
      snapshotDate: stockSnapshotDate,
      status: stockStatus,
      stale,
      createdAt: stockRun?.createdAt?.toISOString() ?? null,
    },
    dailyPipeline: {
      status: pipelineStatus,
      finishedAt: pipelineRun?.finishedAt?.toISOString() ?? null,
      startedAt: pipelineStartedAt?.toISOString() ?? null,
      isToday: pipelineIsToday,
    },
    overall: resolveDataFreshnessOverall({
      salesStatus,
      stockStatus,
      pipelineStatus,
      pipelineIsToday,
    }),
    calculatedAt: now.toISOString(),
  };

  cache = { expiresAt: Date.now() + CACHE_TTL_MS, payload };
  return payload;
}
