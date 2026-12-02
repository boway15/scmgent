import { eq, desc, and, lt, inArray, notInArray } from 'drizzle-orm';
import { db, taskRuns } from '@scm/db';
import {
  activeTaskRunIdsSnapshot,
  isProcessStopping,
  markProcessStopping,
  PROCESS_EXIT_TASK_ERROR,
  PROCESS_RESTART_TASK_ERROR,
  trackTaskRun,
  untrackTaskRun,
} from './task-run-lifecycle.js';

export type TaskName =
  | 'stock_alert'
  | 'replenishment_forecast'
  | 'purchase_follow_up'
  | 'inventory_exception_scan'
  | 'daily_inventory_pipeline'
  | 'forecast_accuracy'
  | 'forecast_accuracy_backtest'
  | 'forecast_baseline'
  | 'news_ingest'
  | 'procurement_bulk_stock_push'
  | 'procurement_follow_up_push'
  | 'procurement_bulk_stock_pull'
  | 'procurement_follow_up_pull'
  | 'inventory_turnover_pull'
  | 'inventory_query_pull'
  | 'transfer_detail_pull'
  | 'stock_position_build'
  | 'stock_position_compare'
  | 'inventory_data_issue_scan'
  | 'supply_lot_sync'
  | 'commercial_status_reconcile'
  | 'sales_history_maintenance'
  | 'sales_daily_feishu_pull'
  | 'qc_reinspection_sync'
  | 'inventory_sales_cube_rebuild';

export async function startTaskRun(taskName: TaskName, triggeredBy: string) {
  const [run] = await db
    .insert(taskRuns)
    .values({
      taskName,
      status: 'running',
      triggeredBy,
    })
    .returning();
  if (run) trackTaskRun(run.id);
  return run;
}

export async function failRunningTaskRuns(
  taskName: TaskName,
  errorMessage = '任务已被取消',
) {
  const rows = await db
    .update(taskRuns)
    .set({
      status: 'failed',
      finishedAt: new Date(),
      errorMessage,
    })
    .where(and(eq(taskRuns.taskName, taskName), eq(taskRuns.status, 'running')))
    .returning({ id: taskRuns.id });
  for (const row of rows) untrackTaskRun(row.id);
}

/** 进程崩溃 / 容器重建后，running 记录不会自动收尾；超时则标记失败。 */
export async function failStaleRunningTaskRuns(input?: {
  maxAgeMs?: number;
  taskName?: TaskName;
  taskNames?: TaskName[];
  excludeTaskNames?: TaskName[];
  errorMessage?: string;
}): Promise<number> {
  const maxAgeMs = input?.maxAgeMs ?? 20 * 60 * 1000;
  const cutoff = new Date(Date.now() - maxAgeMs);
  const conditions = [eq(taskRuns.status, 'running'), lt(taskRuns.startedAt, cutoff)];
  const activeIds = activeTaskRunIdsSnapshot();
  if (activeIds.length) conditions.push(notInArray(taskRuns.id, activeIds));
  if (input?.taskName) conditions.push(eq(taskRuns.taskName, input.taskName));
  else if (input?.taskNames?.length) conditions.push(inArray(taskRuns.taskName, input.taskNames));
  if (input?.excludeTaskNames?.length) {
    conditions.push(notInArray(taskRuns.taskName, input.excludeTaskNames));
  }

  const rows = await db
    .update(taskRuns)
    .set({
      status: 'failed',
      finishedAt: new Date(),
      errorMessage: input?.errorMessage ?? '任务超时或进程中断，已自动标记失败',
    })
    .where(and(...conditions))
    .returning({ id: taskRuns.id });

  if (rows.length) {
    console.warn(`[task-runs] marked ${rows.length} stale running task(s) as failed`);
  }
  return rows.length;
}

const LONG_RUNNING_TASKS: TaskName[] = [
  'stock_alert',
  'daily_inventory_pipeline',
  'replenishment_forecast',
];

export async function reconcileStaleRunningTaskRuns(): Promise<number> {
  const short = await failStaleRunningTaskRuns({
    maxAgeMs: 10 * 60 * 1000,
    excludeTaskNames: LONG_RUNNING_TASKS,
  });
  const long = await failStaleRunningTaskRuns({
    maxAgeMs: 45 * 60 * 1000,
    taskNames: LONG_RUNNING_TASKS,
  });
  return short + long;
}

/** 新进程启动时，上一进程留下的 running 不会再有人收尾。 */
export async function failOrphanedRunningTaskRuns(
  errorMessage = PROCESS_RESTART_TASK_ERROR,
): Promise<number> {
  const activeIds = activeTaskRunIdsSnapshot();
  const conditions = [eq(taskRuns.status, 'running')];
  if (activeIds.length) conditions.push(notInArray(taskRuns.id, activeIds));

  const rows = await db
    .update(taskRuns)
    .set({
      status: 'failed',
      finishedAt: new Date(),
      errorMessage,
    })
    .where(and(...conditions))
    .returning({ id: taskRuns.id });

  if (rows.length) {
    console.warn(`[task-runs] marked ${rows.length} orphaned running task(s) as interrupted`);
  }
  return rows.length;
}

/** 收到 SIGTERM / SIGINT 时立刻收尾本进程仍在跑的任务，避免重建后空等超时文案。 */
export async function interruptActiveTaskRuns(
  errorMessage = PROCESS_EXIT_TASK_ERROR,
): Promise<number> {
  markProcessStopping();
  const ids = activeTaskRunIdsSnapshot();
  if (!ids.length) return 0;

  const rows = await db
    .update(taskRuns)
    .set({
      status: 'failed',
      finishedAt: new Date(),
      errorMessage,
    })
    .where(and(inArray(taskRuns.id, ids), eq(taskRuns.status, 'running')))
    .returning({ id: taskRuns.id });

  for (const id of ids) untrackTaskRun(id);
  if (rows.length) {
    console.warn(`[task-runs] interrupted ${rows.length} active task run(s) on shutdown`);
  }
  return rows.length;
}

export async function countRunningTaskRuns(taskName: TaskName) {
  const rows = await db
    .select({ id: taskRuns.id })
    .from(taskRuns)
    .where(and(eq(taskRuns.taskName, taskName), eq(taskRuns.status, 'running')));
  return rows.length;
}

export type AcquireExclusiveTaskRunResult =
  | { ok: true; run: NonNullable<Awaited<ReturnType<typeof startTaskRun>>> }
  | { ok: false; reason: 'busy'; skipped: true };

/**
 * 统一：超时回收残留 running → 并发检查 → 启动记录。
 * 调用方在 busy 时返回 409；成功后自行 finishTaskRun。
 */
export async function acquireExclusiveTaskRun(
  taskName: TaskName,
  triggeredBy: string,
  options?: {
    staleAfterMs?: number;
  },
): Promise<AcquireExclusiveTaskRunResult> {
  const staleAfterMs = options?.staleAfterMs ?? 20 * 60 * 1000;
  await failStaleRunningTaskRuns({
    taskName,
    maxAgeMs: staleAfterMs,
  });
  const running = await countRunningTaskRuns(taskName);
  if (running > 0) {
    return { ok: false, reason: 'busy', skipped: true };
  }
  const run = await startTaskRun(taskName, triggeredBy);
  if (!run) {
    throw new Error(`failed to start task run: ${taskName}`);
  }
  return { ok: true, run };
}

export async function finishTaskRun(
  runId: string,
  params: { success: boolean; resultSummary?: string; errorMessage?: string },
) {
  if (isProcessStopping()) return;
  try {
    await db
      .update(taskRuns)
      .set({
        status: params.success ? 'success' : 'failed',
        finishedAt: new Date(),
        resultSummary: params.resultSummary ?? null,
        errorMessage: params.errorMessage ?? null,
      })
      .where(and(eq(taskRuns.id, runId), eq(taskRuns.status, 'running')));
  } finally {
    if (!isProcessStopping()) untrackTaskRun(runId);
  }
}

export async function getLatestTaskRuns(limit = 10) {
  await reconcileStaleRunningTaskRuns();
  return db
    .select({
      id: taskRuns.id,
      taskName: taskRuns.taskName,
      status: taskRuns.status,
      startedAt: taskRuns.startedAt,
      finishedAt: taskRuns.finishedAt,
      resultSummary: taskRuns.resultSummary,
      errorMessage: taskRuns.errorMessage,
      triggeredBy: taskRuns.triggeredBy,
    })
    .from(taskRuns)
    .orderBy(desc(taskRuns.startedAt))
    .limit(limit);
}

export async function getTaskRunById(runId: string) {
  const [row] = await db
    .select({
      id: taskRuns.id,
      taskName: taskRuns.taskName,
      status: taskRuns.status,
      startedAt: taskRuns.startedAt,
      finishedAt: taskRuns.finishedAt,
      resultSummary: taskRuns.resultSummary,
      errorMessage: taskRuns.errorMessage,
      triggeredBy: taskRuns.triggeredBy,
    })
    .from(taskRuns)
    .where(eq(taskRuns.id, runId))
    .limit(1);
  return row ?? null;
}

export async function getLatestTaskRun(taskName: TaskName) {
  try {
    const [row] = await db
      .select({
        id: taskRuns.id,
        taskName: taskRuns.taskName,
        status: taskRuns.status,
        startedAt: taskRuns.startedAt,
        finishedAt: taskRuns.finishedAt,
        resultSummary: taskRuns.resultSummary,
        errorMessage: taskRuns.errorMessage,
        triggeredBy: taskRuns.triggeredBy,
      })
      .from(taskRuns)
      .where(eq(taskRuns.taskName, taskName))
      .orderBy(desc(taskRuns.startedAt))
      .limit(1);
    return row ?? null;
  } catch (err) {
    console.error(`[task-runs] getLatestTaskRun(${taskName}) failed:`, err);
    return null;
  }
}
