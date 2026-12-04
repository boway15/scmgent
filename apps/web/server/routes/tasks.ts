import type { Context, Next } from 'hono';
import { Hono } from 'hono';
import { runStockAlert } from '../tasks/stockAlert.js';
import { runReplenishmentForecast } from '../tasks/replenishmentForecast.js';
import { runPurchaseFollowUp } from '../tasks/purchaseFollowUp.js';
import { runInventoryExceptionScan } from '../tasks/inventoryExceptionScan.js';
import {
  formatDailyPipelineResultSummary,
  runDailyInventoryPipeline,
} from '../tasks/dailyInventoryPipeline.js';
import { runForecastAccuracy } from '../tasks/forecastAccuracy.js';
import { runNewsIngestTask } from '../tasks/newsIngest.js';
import { runSalesHistoryMaintenance } from '../tasks/salesHistoryMaintenance.js';
import {
  runProcurementBulkStockPull,
  runProcurementFollowUpPull,
} from '../tasks/procurementFeishuPull.js';
import { procurementPullTaskName } from '../lib/procurement-feishu-task-names.js';
import { resolveRequestUser } from '../lib/rbac.js';
import {
  FORECAST_BUSY_MESSAGE,
  releaseForecastSlot,
  tryAcquireForecastSlot,
} from '../lib/task-run-lifecycle.js';
import {
  acquireExclusiveTaskRun,
  countRunningTaskRuns,
  failStaleRunningTaskRuns,
  finishTaskRun,
  getLatestTaskRuns,
  getTaskRunById,
  startTaskRun,
} from '../lib/task-runs.js';
import { runInventoryQueryPull } from '../tasks/inventoryQueryPull.js';
import { runProcurementOpsPull } from '../tasks/procurementOpsPull.js';
import { PROCUREMENT_OPS_PULL_TASK } from '../lib/procurement-ops-pull-task.js';
import { runInventoryTurnoverPull } from '../tasks/inventoryTurnoverPull.js';
import { INVENTORY_QUERY_PULL_TASK } from '../lib/inventory-query-pull-task.js';
import { INVENTORY_TURNOVER_PULL_TASK } from '../lib/inventory-turnover-pull-task.js';
import {
  TRANSFER_DETAIL_PULL_TASK,
  runTransferDetailPullTask,
} from '../lib/transfer-detail-pull-task.js';
import { buildStockPosition } from '../lib/stock-position-build.js';
import { runStockPositionCompare } from '../lib/stock-position-compare.js';
import { runCommercialStatusReconcile } from '../tasks/commercialStatusReconcile.js';
import { runSalesDailyFeishuPull } from '../tasks/salesDailyFeishuPull.js';
import { SALES_DAILY_FEISHU_PULL_TASK } from '../lib/feishu-sales-daily-pull-task.js';
import { syncQcReinspection } from '../lib/qc-reinspection-sync.js';
import { runInventorySalesCubeRebuild } from '../tasks/inventorySalesCubeRebuild.js';
import {
  runExceptionOrderPushTask,
  runExceptionOrderSnapshotSyncTask,
} from '../tasks/exceptionOrderPush.js';

export const taskRoutes = new Hono();

async function requireCronSecret(c: Context, next: Next) {
  const secret = process.env.CRON_SECRET?.trim();
  const header = c.req.header('X-Cron-Secret')?.trim();
  if (secret && header && header === secret) return next();

  const user = await resolveRequestUser(c);
  if (user?.role.code === 'super_admin') return next();

  if (!secret) {
    return c.json({ message: 'CRON_SECRET not configured' }, 503);
  }
  return c.json({ message: 'Unauthorized' }, 401);
}

function resolveTriggeredBy(c: Context): string {
  const header = c.req.header('X-Cron-Secret');
  if (header) return 'cron';
  return 'manual';
}

taskRoutes.get('/tasks/runs', requireCronSecret, async (c) => {
  const page = Math.max(1, Number(c.req.query('page') ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query('pageSize') ?? 20)));
  const q = c.req.query('q')?.trim().toLowerCase();
  const fetchLimit = q ? 500 : pageSize * page;
  const runs = await getLatestTaskRuns(fetchLimit);
  const filtered = q
    ? runs.filter(
        (run) =>
          run.taskName.toLowerCase().includes(q) ||
          (run.status ?? '').toLowerCase().includes(q) ||
          (run.triggeredBy ?? '').toLowerCase().includes(q),
      )
    : runs;
  const total = filtered.length;
  const offset = (page - 1) * pageSize;
  return c.json({
    items: filtered.slice(offset, offset + pageSize),
    total,
    page,
    pageSize,
  });
});

taskRoutes.get('/tasks/runs/:id', requireCronSecret, async (c) => {
  const run = await getTaskRunById(c.req.param('id'));
  if (!run) return c.json({ message: 'Task run not found' }, 404);
  return c.json(run);
});

const STOCK_ALERT_STALE_MS = 45 * 60 * 1000;

taskRoutes.post('/tasks/stock-alert', requireCronSecret, async (c) => {
  await failStaleRunningTaskRuns({
    taskName: 'stock_alert',
    maxAgeMs: STOCK_ALERT_STALE_MS,
    errorMessage: '缺货预警超时或进程中断，已自动标记失败',
  });
  const running = await countRunningTaskRuns('stock_alert');
  if (running > 0) {
    return c.json(
      { message: '缺货预警正在运行，请到任务记录查看，不要重复触发', skipped: true },
      409,
    );
  }

  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('stock_alert', triggeredBy);
  setImmediate(() => {
    void (async () => {
      try {
        const result = await runStockAlert();
        await finishTaskRun(run.id, {
          success: true,
          resultSummary: `alerts=${result.alertCount}; active=${result.activeCount}; resolved=${result.autoResolved}; engine=${result.engine}`,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'stock alert failed';
        console.error('[stockAlert] failed:', err);
        await finishTaskRun(run.id, { success: false, errorMessage: message });
      }
    })();
  });
  return c.json({ accepted: true, taskRunId: run.id, status: 'running' }, 202);
});

taskRoutes.post('/tasks/replenishment-forecast', requireCronSecret, async (c) => {
  return startBackgroundForecastTask(c, 'replenishment_forecast', async () => {
    const result = await runReplenishmentForecast({ skipSuggestionWrite: true });
    return {
      success: true,
      resultSummary: `suggestions=skipped(manual-only); snapshots=${result.snapshotCount}; engine=${result.engine}`,
    };
  });
});

taskRoutes.post('/tasks/purchase-follow-up', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('purchase_follow_up', triggeredBy);
  try {
    const result = await runPurchaseFollowUp();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: `reminders=${result.reminderCount}`,
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'purchase follow-up failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/inventory-exception-scan', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('inventory_exception_scan', triggeredBy);
  try {
    const result = await runInventoryExceptionScan();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: `exceptions=${result.exceptionCount}; scanned=${result.scanned}`,
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'exception scan failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/daily-inventory-pipeline', requireCronSecret, async (c) => {
  return startBackgroundForecastTask(c, 'daily_inventory_pipeline', async () => {
    const result = await runDailyInventoryPipeline();
    return {
      success: result.success,
      resultSummary: formatDailyPipelineResultSummary(result.steps),
      errorMessage: result.success ? undefined : 'one or more steps failed',
    };
  });
});

async function startBackgroundForecastTask(
  c: Context,
  taskName: 'daily_inventory_pipeline' | 'replenishment_forecast',
  work: () => Promise<{ success: boolean; resultSummary?: string; errorMessage?: string }>,
) {
  if (!tryAcquireForecastSlot(taskName)) {
    return c.json({ message: FORECAST_BUSY_MESSAGE, skipped: true }, 409);
  }

  try {
    const [pipelineRunning, forecastRunning] = await Promise.all([
      countRunningTaskRuns('daily_inventory_pipeline'),
      countRunningTaskRuns('replenishment_forecast'),
    ]);
    if (pipelineRunning > 0 || forecastRunning > 0) {
      releaseForecastSlot();
      return c.json({ message: FORECAST_BUSY_MESSAGE, skipped: true }, 409);
    }

    const run = await startTaskRun(taskName, resolveTriggeredBy(c));
    if (!run) {
      releaseForecastSlot();
      throw new Error('failed to start task run');
    }
    setImmediate(() => {
      void (async () => {
        try {
          const result = await work();
          await finishTaskRun(run.id, result);
        } catch (err) {
          const message = err instanceof Error ? err.message : `${taskName} failed`;
          console.error(`[${taskName}] failed:`, err);
          await finishTaskRun(run.id, { success: false, errorMessage: message });
        } finally {
          releaseForecastSlot();
        }
      })();
    });
    return c.json({ accepted: true, taskRunId: run.id, status: 'running' }, 202);
  } catch (err) {
    releaseForecastSlot();
    throw err;
  }
}

taskRoutes.post('/tasks/supply-lot-sync', requireCronSecret, async (c) => {
  const acquired = await acquireExclusiveTaskRun('supply_lot_sync', resolveTriggeredBy(c), {
    staleAfterMs: 20 * 60 * 1000,
  });
  if (!acquired.ok) {
    return c.json(
      { message: '三池批次同步正在运行，请到任务记录查看，不要重复触发', skipped: true },
      409,
    );
  }
  const run = acquired.run;
  try {
    const { syncInventorySupplyLots } = await import('../lib/inventory-supply-lot-sync.js');
    const result = await syncInventorySupplyLots();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: `lots=${result.lotCount}; eligible=${result.eligibleCount}`,
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'supply lot sync failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/forecast-accuracy', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('forecast_accuracy', triggeredBy);
  try {
    const result = await runForecastAccuracy();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: `upserted=${result.upserted}; month=${result.targetMonth}`,
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'forecast accuracy failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/sales-history-maintenance', requireCronSecret, async (c) => {
  const acquired = await acquireExclusiveTaskRun(
    'sales_history_maintenance',
    resolveTriggeredBy(c),
    { staleAfterMs: 45 * 60 * 1000 },
  );
  if (!acquired.ok) {
    return c.json(
      { message: '销售历史维护正在运行，请到任务记录查看，不要重复触发', skipped: true },
      409,
    );
  }
  const run = acquired.run;
  try {
    const result = await runSalesHistoryMaintenance();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: `monthly=${result.monthlyUpserted}; pruned=${result.prunedDailyRows}; cutoff=${result.dailyRetentionCutoff}`,
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'sales history maintenance failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/news-ingest', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('news_ingest', triggeredBy);
  try {
    const result = await runNewsIngestTask(run.id);
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: `sources=${result.sourcesProcessed}; new=${result.totalNew}; dup=${result.totalSkippedDup}; filtered=${result.totalSkippedFiltered}; low=${result.totalSkippedLowRelevance}; bitable=${result.bitableSynced}`,
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'news ingest failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

type PullTaskHttpResult = {
  skipped?: boolean;
  failed?: boolean;
  reason?: string;
  [key: string]: unknown;
};

function respondPullTaskResult(c: Context, result: PullTaskHttpResult, taskRunId: string) {
  // skipped 可能是业务计数字段（number），互斥跳过必须严格 === true
  if (result.skipped === true) {
    return c.json({ skipped: true, message: result.reason, taskRunId }, 409);
  }
  if (result.failed === true) {
    return c.json({ message: result.reason ?? 'task failed', taskRunId }, 500);
  }
  return c.json({ ...result, taskRunId });
}

taskRoutes.post('/tasks/procurement-bulk-stock-pull', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun(procurementPullTaskName('bulk_stock_request'), triggeredBy);
  const result = await runProcurementBulkStockPull(run.id);
  return respondPullTaskResult(c, result, run.id);
});

taskRoutes.post('/tasks/procurement-follow-up-pull', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun(procurementPullTaskName('purchase_follow_up'), triggeredBy);
  const result = await runProcurementFollowUpPull(run.id);
  return respondPullTaskResult(c, result, run.id);
});

taskRoutes.post('/tasks/inventory-query-pull', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun(INVENTORY_QUERY_PULL_TASK, triggeredBy);
  const result = await runInventoryQueryPull(run.id);
  return respondPullTaskResult(c, result, run.id);
});

taskRoutes.post('/tasks/transfer-detail-pull', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun(TRANSFER_DETAIL_PULL_TASK, triggeredBy);
  const result = await runTransferDetailPullTask(run.id);
  return respondPullTaskResult(c, result, run.id);
});

taskRoutes.post('/tasks/stock-position-build', requireCronSecret, async (c) => {
  const acquired = await acquireExclusiveTaskRun(
    'stock_position_build',
    resolveTriggeredBy(c),
    { staleAfterMs: 30 * 60 * 1000 },
  );
  if (!acquired.ok) {
    return c.json(
      { message: '库存事实表构建正在运行，请到任务记录查看，不要重复触发', skipped: true },
      409,
    );
  }
  const run = acquired.run;
  try {
    const result = await buildStockPosition();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: JSON.stringify(result),
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'stock position build failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/stock-position-compare', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('stock_position_compare', triggeredBy);
  try {
    const result = await runStockPositionCompare();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: JSON.stringify(result),
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'stock position compare failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/procurement-ops-pull', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun(PROCUREMENT_OPS_PULL_TASK, triggeredBy);
  const result = await runProcurementOpsPull(run.id);
  return respondPullTaskResult(c, result, run.id);
});

taskRoutes.post('/tasks/commercial-status-reconcile', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('commercial_status_reconcile', triggeredBy);
  try {
    const result = await runCommercialStatusReconcile();
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: JSON.stringify({
        updated: result.totals.updated,
        scanned: result.totals.scanned,
        distribution: result.distribution,
      }),
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'commercial status reconcile failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/inventory-turnover-pull', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun(INVENTORY_TURNOVER_PULL_TASK, triggeredBy);
  const result = await runInventoryTurnoverPull(run.id);
  return respondPullTaskResult(c, result, run.id);
});

taskRoutes.post('/tasks/sales-daily-feishu-pull', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun(SALES_DAILY_FEISHU_PULL_TASK, triggeredBy);
  const result = await runSalesDailyFeishuPull(run.id);
  return respondPullTaskResult(c, result, run.id);
});

taskRoutes.post('/tasks/inventory-sales-cube-rebuild', requireCronSecret, async (c) => {
  const acquired = await acquireExclusiveTaskRun(
    'inventory_sales_cube_rebuild',
    resolveTriggeredBy(c),
    { staleAfterMs: 45 * 60 * 1000 },
  );
  if (!acquired.ok) {
    return c.json(
      { message: '存销分析 Cube 重建正在运行，请到任务记录查看，不要重复触发', skipped: true },
      409,
    );
  }
  const run = acquired.run;
  try {
    const result = await runInventorySalesCubeRebuild(null);
    const success = result.status !== 'failed';
    const resultSummary =
      result.status === 'ready'
        ? `rows=${result.rowCount ?? 0}; runId=${result.runId}`
        : `${result.status}:${result.message ?? ''}`;
    await finishTaskRun(run.id, {
      success,
      resultSummary,
      errorMessage: success ? undefined : result.message,
    });
    return c.json({ ...result, taskRunId: run.id }, success ? 200 : 500);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'inventory sales cube rebuild failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/exception-order-push', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    dryRun?: boolean;
    force?: boolean;
    ruleCodes?: string[];
  };
  const run = await startTaskRun('exception_order_push', triggeredBy);
  try {
    const result = await runExceptionOrderPushTask({
      dryRun: Boolean(body.dryRun),
      force: Boolean(body.force),
      ruleCodes: body.ruleCodes,
      taskRunId: run.id,
      triggerMode: body.dryRun ? 'dry_run' : triggeredBy === 'cron' ? 'cron' : 'manual',
    });
    const success = !result.errors.length;
    await finishTaskRun(run.id, {
      success,
      resultSummary: `rules=${result.ruleCount}; groups=${result.pushedGroups}; orders=${result.orderCount}; unmatched=${result.unmatchedCount}; dryRun=${result.dryRun}`,
      errorMessage: success ? undefined : result.errors.join('; '),
    });
    return c.json({ ...result, taskRunId: run.id }, success ? 200 : 500);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'exception order push failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/exception-order-snapshot-sync', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const body = (await c.req.json().catch(() => ({}))) as { sourceKeys?: string[] };
  const run = await startTaskRun('exception_order_snapshot_sync', triggeredBy);
  try {
    const result = await runExceptionOrderSnapshotSyncTask({
      sourceKeys: body.sourceKeys as import('../lib/exception-push/sources.js').ExceptionSourceKey[] | undefined,
    });
    const failed = result.results.filter((r) => r.status === 'failed');
    await finishTaskRun(run.id, {
      success: failed.length === 0,
      resultSummary: `rows=${result.totalRows}; pending=${result.totalPending}; failed=${failed.length}`,
      errorMessage: failed.length
        ? failed.map((f) => `${f.label}: ${f.error ?? 'error'}`).join('; ')
        : undefined,
    });
    return c.json({ ...result, taskRunId: run.id }, failed.length === 0 ? 200 : 500);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'exception order snapshot sync failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

taskRoutes.post('/tasks/qc-reinspection-sync', requireCronSecret, async (c) => {
  const triggeredBy = resolveTriggeredBy(c);
  const run = await startTaskRun('qc_reinspection_sync', triggeredBy);
  try {
    const result = await syncQcReinspection();
    const backfill = result.backfill;
    await finishTaskRun(run.id, {
      success: true,
      resultSummary: `source=${result.sourceCount}; matched=${result.matched}; created=${result.created}; refreshed=${result.refreshed}; deleted=${result.deleted}; whitelist=${result.whitelistSize}; backfillLocal=${backfill.updatedLocal}; backfillFeishu=${backfill.updatedFeishu}; backfillById=${backfill.matchedBySourceId}; backfillByKey=${backfill.matchedByBusinessKey}; backfillMissing=${backfill.missingSource}`,
    });
    return c.json({ ...result, taskRunId: run.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'qc reinspection sync failed';
    await finishTaskRun(run.id, { success: false, errorMessage: message });
    return c.json({ message, taskRunId: run.id }, 500);
  }
});

