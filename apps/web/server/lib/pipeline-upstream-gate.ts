import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db, taskRuns } from '@scm/db';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';

export const PIPELINE_UPSTREAM_TASKS = [
  'inventory_query_pull',
  'transfer_detail_pull',
  'inventory_turnover_pull',
  'sales_daily_feishu_pull',
] as const;

export type PipelineUpstreamTask = (typeof PIPELINE_UPSTREAM_TASKS)[number];

export type UpstreamTaskSnapshot = {
  taskName: string;
  status: 'running' | 'success' | 'failed' | null;
  startedAt: Date | null;
  finishedAt: Date | null;
};

export type UpstreamGateDecision = {
  status: 'ready' | 'waiting' | 'degraded';
  readyTasks: string[];
  runningTasks: string[];
  degradedSources: string[];
};

export type UpstreamGateResult = UpstreamGateDecision & {
  waitedMs: number;
  businessDate: string;
};

/** 上海业务日 00:00 → UTC Date（用于筛选当日 task_runs）。 */
export function shanghaiDayStartUtc(businessDate: string): Date {
  return new Date(`${businessDate}T00:00:00+08:00`);
}

/**
 * 纯函数：根据各前置任务当日最新状态决定门禁结果。
 * - 全部 success → ready
 * - 任一 running → waiting（优先于 failed，便于继续等）
 * - 其余（缺失 / failed）→ degraded
 */
export function evaluateUpstreamGate(snapshots: UpstreamTaskSnapshot[]): UpstreamGateDecision {
  const byName = new Map(snapshots.map((row) => [row.taskName, row]));
  const readyTasks: string[] = [];
  const runningTasks: string[] = [];
  const degradedSources: string[] = [];

  for (const taskName of PIPELINE_UPSTREAM_TASKS) {
    const row = byName.get(taskName);
    const status = row?.status ?? null;
    if (status === 'success') {
      readyTasks.push(taskName);
    } else if (status === 'running') {
      runningTasks.push(taskName);
    } else {
      degradedSources.push(taskName);
    }
  }

  if (runningTasks.length > 0) {
    return { status: 'waiting', readyTasks, runningTasks, degradedSources };
  }
  if (degradedSources.length === 0) {
    return { status: 'ready', readyTasks, runningTasks, degradedSources };
  }
  return { status: 'degraded', readyTasks, runningTasks, degradedSources };
}

async function loadUpstreamSnapshots(dayStart: Date): Promise<UpstreamTaskSnapshot[]> {
  const names = [...PIPELINE_UPSTREAM_TASKS];
  const rows = await db
    .select({
      taskName: taskRuns.taskName,
      status: taskRuns.status,
      startedAt: taskRuns.startedAt,
      finishedAt: taskRuns.finishedAt,
    })
    .from(taskRuns)
    .where(and(inArray(taskRuns.taskName, names), gte(taskRuns.startedAt, dayStart)))
    .orderBy(desc(taskRuns.startedAt));

  const latest = new Map<string, UpstreamTaskSnapshot>();
  for (const row of rows) {
    if (latest.has(row.taskName)) continue;
    latest.set(row.taskName, {
      taskName: row.taskName,
      status: row.status as UpstreamTaskSnapshot['status'],
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
    });
  }

  return PIPELINE_UPSTREAM_TASKS.map(
    (taskName) =>
      latest.get(taskName) ?? {
        taskName,
        status: null,
        startedAt: null,
        finishedAt: null,
      },
  );
}

export type WaitForUpstreamOptions = {
  now?: Date;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  loadSnapshots?: (dayStart: Date) => Promise<UpstreamTaskSnapshot[]>;
};

/**
 * 流水线启动前等待前置飞书拉取就绪；超时则降级放行（不阻塞）。
 */
export async function waitForUpstreamSourcesReady(
  options: WaitForUpstreamOptions = {},
): Promise<UpstreamGateResult> {
  const now = options.now ?? new Date();
  const businessDate = getShanghaiBusinessDate(now);
  const dayStart = shanghaiDayStartUtc(businessDate);
  const maxWaitMs = options.maxWaitMs ?? 20 * 60 * 1000;
  const pollIntervalMs = options.pollIntervalMs ?? 60_000;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const loadSnapshots = options.loadSnapshots ?? loadUpstreamSnapshots;

  const started = Date.now();
  let decision = evaluateUpstreamGate(await loadSnapshots(dayStart));

  while (decision.status === 'waiting' && Date.now() - started < maxWaitMs) {
    const remaining = maxWaitMs - (Date.now() - started);
    await sleep(Math.min(pollIntervalMs, Math.max(remaining, 0)));
    decision = evaluateUpstreamGate(await loadSnapshots(dayStart));
  }

  if (decision.status === 'waiting') {
    // 超时仍有 running：与缺失一并视为降级源
    decision = {
      status: 'degraded',
      readyTasks: decision.readyTasks,
      runningTasks: [],
      degradedSources: [...new Set([...decision.degradedSources, ...decision.runningTasks])],
    };
  }

  return {
    ...decision,
    waitedMs: Date.now() - started,
    businessDate,
  };
}

/** Digest / 步骤摘要用一行文案。 */
export function formatUpstreamGateSummary(result: UpstreamGateResult): string {
  if (result.status === 'ready') {
    return `ready; waited=${Math.round(result.waitedMs / 1000)}s`;
  }
  return `degraded:${result.degradedSources.join(',') || 'none'}; waited=${Math.round(result.waitedMs / 1000)}s`;
}
