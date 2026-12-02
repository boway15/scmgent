import { runReplenishmentForecast } from './replenishmentForecast.js';
import { runStockAlert, type StockAlertRunOptions } from './stockAlert.js';
import { runPurchaseFollowUp } from './purchaseFollowUp.js';
import { sendFeishuGroupMessage } from '../integrations/feishu.js';
import { db, reorderSuggestions, stockAlerts } from '@scm/db';
import { eq, and, sql } from 'drizzle-orm';
import { syncInventorySupplyLots } from '../lib/inventory-supply-lot-sync.js';
import { buildStockPosition } from '../lib/stock-position-build.js';
import { runStockPositionCompare } from '../lib/stock-position-compare.js';
import { runInventorySalesCubeRebuild } from './inventorySalesCubeRebuild.js';
import type { SkuHealthRow } from '../lib/inventory-health-service.js';
import {
  formatUpstreamGateSummary,
  waitForUpstreamSourcesReady,
  type UpstreamGateResult,
} from '../lib/pipeline-upstream-gate.js';
import { listUnmappedStations, listUnmappedWarehouses } from '../lib/region-unmapped-scan.js';

export type DailyPipelineStep = {
  name: string;
  success: boolean;
  summary?: string;
  error?: string;
  durationMs?: number;
};

const CUBE_ALREADY_RUNNING = /already running|进行中/i;

function isInventorySalesCubeAlreadyRunning(message?: string | null): boolean {
  return Boolean(message && CUBE_ALREADY_RUNNING.test(message));
}

function pushInventorySalesCubeAlreadyRunningStep(steps: DailyPipelineStep[], durationMs = 0) {
  steps.push({
    name: 'inventory_sales_cube',
    success: true,
    summary: 'skipped:already running',
    durationMs,
  });
}

function formatStepLine(step: DailyPipelineStep): string {
  const status = step.success ? (step.summary ?? 'ok') : `失败 ${step.error ?? 'failed'}`;
  const timing =
    typeof step.durationMs === 'number' ? ` (${Math.round(step.durationMs / 1000)}s)` : '';
  return `- ${step.name}: ${status}${timing}`;
}

/** 供 task_runs.result_summary：含 ok/fail 与秒级耗时。 */
export function formatDailyPipelineResultSummary(steps: DailyPipelineStep[]): string {
  return steps
    .map((s) => {
      const status = s.success ? 'ok' : 'fail';
      const sec =
        typeof s.durationMs === 'number' ? `${Math.round(s.durationMs / 1000)}s` : '?s';
      return `${s.name}:${status}:${sec}`;
    })
    .join('; ');
}

/**
 * 补货成功且有健康行 → 预警复用并跳过二次写快照；
 * 补货成功但无健康行 → 仅跳过三池同步；
 * 补货失败 → 预警独立全量执行。
 */
export function resolveStockAlertPipelineOptions(
  forecastSucceeded: boolean,
  healthRows: SkuHealthRow[] | undefined,
): StockAlertRunOptions {
  if (forecastSucceeded && healthRows && healthRows.length > 0) {
    return {
      skipSupplyLotSync: true,
      precomputedHealthRows: healthRows,
      skipHealthSnapshotWrite: true,
    };
  }
  if (forecastSucceeded) {
    return { skipSupplyLotSync: true };
  }
  return {};
}

async function runTimedStep(
  steps: DailyPipelineStep[],
  name: string,
  work: () => Promise<string | undefined>,
): Promise<void> {
  const started = Date.now();
  try {
    const summary = await work();
    steps.push({
      name,
      success: true,
      summary,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    steps.push({
      name,
      success: false,
      error: err instanceof Error ? err.message : 'failed',
      durationMs: Date.now() - started,
    });
  }
}

export async function runDailyInventoryPipeline() {
  const steps: DailyPipelineStep[] = [];
  let sharedHealthRows: SkuHealthRow[] | undefined;
  let replenishmentSucceeded = false;
  let upstreamGate: UpstreamGateResult | null = null;

  await runTimedStep(steps, 'upstream_gate', async () => {
    upstreamGate = await waitForUpstreamSourcesReady();
    return formatUpstreamGateSummary(upstreamGate);
  });

  await runTimedStep(steps, 'supply_lot_sync', async () => {
    const sync = await syncInventorySupplyLots();
    return `lots=${sync.lotCount}; eligible=${sync.eligibleCount}`;
  });

  // Phase 3：影子长表步骤已移除；查询/全链拆列写入 stock_position_daily reference 行。
  // warehouse_stock_facts 表保留只读约 30 天后由迁移删除。

  await runTimedStep(steps, 'stock_position_build', async () => {
    const stock = await buildStockPosition();
    return `status=${stock.status}; rows=${stock.rowCount}; issues=${stock.issueCount}; stale=${stock.stale.join(',') || 'none'}`;
  });

  await runTimedStep(steps, 'stock_position_compare', async () => {
    const compare = await runStockPositionCompare();
    return `rows=${compare.rowCount}; withinTol=${compare.withinTolerance}; lightChanged=${compare.lightChanged}`;
  });

  {
    const started = Date.now();
    try {
      const cube = await runInventorySalesCubeRebuild(null);
      const durationMs = Date.now() - started;
      if (isInventorySalesCubeAlreadyRunning(cube.message)) {
        pushInventorySalesCubeAlreadyRunningStep(steps, durationMs);
      } else {
        steps.push({
          name: 'inventory_sales_cube',
          success: cube.status !== 'failed',
          summary:
            cube.status === 'ready'
              ? `rows=${cube.rowCount}`
              : `${cube.status}:${cube.message ?? ''}`,
          error: cube.status === 'failed' ? cube.message : undefined,
          durationMs,
        });
      }
    } catch (err) {
      const durationMs = Date.now() - started;
      const message = err instanceof Error ? err.message : 'failed';
      if (isInventorySalesCubeAlreadyRunning(message)) {
        pushInventorySalesCubeAlreadyRunningStep(steps, durationMs);
      } else {
        steps.push({
          name: 'inventory_sales_cube',
          success: false,
          error: message,
          durationMs,
        });
      }
    }
  }

  await runTimedStep(steps, 'replenishment_forecast', async () => {
    const forecast = await runReplenishmentForecast({
      skipSupplyLotSync: true,
      skipSuggestionWrite: true,
    });
    sharedHealthRows = forecast.healthRows;
    replenishmentSucceeded = true;
    return `suggestions=skipped(manual-only); snapshots=${forecast.snapshotCount}`;
  });

  await runTimedStep(steps, 'stock_alert', async () => {
    const alertOptions = resolveStockAlertPipelineOptions(
      replenishmentSucceeded,
      sharedHealthRows,
    );
    const alert = await runStockAlert(alertOptions);
    const reuseNote = alertOptions.skipHealthSnapshotWrite ? '; reusedHealth=1' : '';
    return `alerts=${alert.alertCount}${reuseNote}`;
  });

  await runTimedStep(steps, 'purchase_follow_up', async () => {
    const followUp = await runPurchaseFollowUp();
    return `reminders=${followUp.reminderCount}`;
  });

  const [pendingSuggestions] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(reorderSuggestions)
    .where(
      and(eq(reorderSuggestions.status, 'pending'), sql`${reorderSuggestions.supersededAt} IS NULL`),
    );

  const [openAlerts] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(stockAlerts)
    .where(eq(stockAlerts.isResolved, false));

  let unmappedStations: string[] = [];
  let unmappedWarehouses: string[] = [];
  try {
    [unmappedStations, unmappedWarehouses] = await Promise.all([
      listUnmappedStations(),
      listUnmappedWarehouses(),
    ]);
  } catch (err) {
    console.warn('[dailyPipeline] unmapped region scan skipped:', err);
  }

  const digestLines = [
    '【供应链日 digest】',
    `待处理补货建议：${pendingSuggestions?.count ?? 0}`,
    `未处理缺货预警：${openAlerts?.count ?? 0}`,
  ];

  if (upstreamGate?.status === 'degraded' && upstreamGate.degradedSources.length > 0) {
    digestLines.push(
      `⚠️ 前置源未就绪（降级运行）：${upstreamGate.degradedSources.join(', ')}`,
    );
  }

  if (unmappedStations.length > 0 || unmappedWarehouses.length > 0) {
    const stationPreview = unmappedStations.slice(0, 5).join('、') || '无';
    const warehousePreview = unmappedWarehouses.slice(0, 5).join('、') || '无';
    digestLines.push(
      `基础映射提醒：未映射站点 ${unmappedStations.length} 个、未映射仓库 ${unmappedWarehouses.length} 个，请前往「区域映射」维护`,
      `示例站点：${stationPreview}`,
      `示例仓库：${warehousePreview}`,
    );
  }

  digestLines.push('', '任务执行：', ...steps.map(formatStepLine));
  const digest = digestLines.join('\n');

  try {
    await sendFeishuGroupMessage(digest);
  } catch (err) {
    console.warn('[dailyPipeline] Feishu digest skipped:', err);
  }

  const allSuccess = steps.every((s) => s.success);
  return { success: allSuccess, steps, digest };
}
