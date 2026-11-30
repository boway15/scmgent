import { runReplenishmentForecast } from './replenishmentForecast.js';
import { runStockAlert } from './stockAlert.js';
import { runPurchaseFollowUp } from './purchaseFollowUp.js';
import { sendFeishuGroupMessage } from '../integrations/feishu.js';
import { db, reorderSuggestions, stockAlerts } from '@scm/db';
import { eq, and, sql } from 'drizzle-orm';
import { syncInventorySupplyLots } from '../lib/inventory-supply-lot-sync.js';
import { buildStockPosition } from '../lib/stock-position-build.js';
import { runStockPositionCompare } from '../lib/stock-position-compare.js';
import { runInventorySalesCubeRebuild } from './inventorySalesCubeRebuild.js';

export type DailyPipelineStep = {
  name: string;
  success: boolean;
  summary?: string;
  error?: string;
};

const CUBE_ALREADY_RUNNING = /already running|进行中/i;

function isInventorySalesCubeAlreadyRunning(message?: string | null): boolean {
  return Boolean(message && CUBE_ALREADY_RUNNING.test(message));
}

function pushInventorySalesCubeAlreadyRunningStep(steps: DailyPipelineStep[]) {
  steps.push({
    name: 'inventory_sales_cube',
    success: true,
    summary: 'skipped:already running',
  });
}

export async function runDailyInventoryPipeline() {
  const steps: DailyPipelineStep[] = [];

  try {
    const sync = await syncInventorySupplyLots();
    steps.push({
      name: 'supply_lot_sync',
      success: true,
      summary: `lots=${sync.lotCount}; eligible=${sync.eligibleCount}`,
    });
  } catch (err) {
    steps.push({
      name: 'supply_lot_sync',
      success: false,
      error: err instanceof Error ? err.message : 'failed',
    });
  }

  // Phase 3：影子长表步骤已移除；查询/全链拆列写入 stock_position_daily reference 行。
  // warehouse_stock_facts 表保留只读约 30 天后由迁移删除。

  try {
    const stock = await buildStockPosition();
    steps.push({
      name: 'stock_position_build',
      success: true,
      summary: `status=${stock.status}; rows=${stock.rowCount}; issues=${stock.issueCount}; stale=${stock.stale.join(',') || 'none'}`,
    });
  } catch (err) {
    steps.push({
      name: 'stock_position_build',
      success: false,
      error: err instanceof Error ? err.message : 'failed',
    });
  }

  try {
    const compare = await runStockPositionCompare();
    steps.push({
      name: 'stock_position_compare',
      success: true,
      summary: `rows=${compare.rowCount}; withinTol=${compare.withinTolerance}; lightChanged=${compare.lightChanged}`,
    });
  } catch (err) {
    steps.push({
      name: 'stock_position_compare',
      success: false,
      error: err instanceof Error ? err.message : 'failed',
    });
  }

  try {
    const cube = await runInventorySalesCubeRebuild(null);
    if (isInventorySalesCubeAlreadyRunning(cube.message)) {
      pushInventorySalesCubeAlreadyRunningStep(steps);
    } else {
      steps.push({
        name: 'inventory_sales_cube',
        success: cube.status !== 'failed',
        summary:
          cube.status === 'ready'
            ? `rows=${cube.rowCount}`
            : `${cube.status}:${cube.message ?? ''}`,
        error: cube.status === 'failed' ? cube.message : undefined,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed';
    if (isInventorySalesCubeAlreadyRunning(message)) {
      pushInventorySalesCubeAlreadyRunningStep(steps);
    } else {
      steps.push({
        name: 'inventory_sales_cube',
        success: false,
        error: message,
      });
    }
  }

  try {
    const forecast = await runReplenishmentForecast();
    steps.push({
      name: 'replenishment_forecast',
      success: true,
      summary: `suggestions=${forecast.suggestionCount}; snapshots=${forecast.snapshotCount}`,
    });
  } catch (err) {
    steps.push({
      name: 'replenishment_forecast',
      success: false,
      error: err instanceof Error ? err.message : 'failed',
    });
  }

  try {
    const alert = await runStockAlert();
    steps.push({
      name: 'stock_alert',
      success: true,
      summary: `alerts=${alert.alertCount}`,
    });
  } catch (err) {
    steps.push({
      name: 'stock_alert',
      success: false,
      error: err instanceof Error ? err.message : 'failed',
    });
  }

  try {
    const followUp = await runPurchaseFollowUp();
    steps.push({
      name: 'purchase_follow_up',
      success: true,
      summary: `reminders=${followUp.reminderCount}`,
    });
  } catch (err) {
    steps.push({
      name: 'purchase_follow_up',
      success: false,
      error: err instanceof Error ? err.message : 'failed',
    });
  }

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

  const digest = [
    '【供应链日 digest】',
    `待处理补货建议：${pendingSuggestions?.count ?? 0}`,
    `未处理缺货预警：${openAlerts?.count ?? 0}`,
    '',
    '任务执行：',
    ...steps.map((s) => `- ${s.name}: ${s.success ? s.summary : `失败 ${s.error}`}`),
  ].join('\n');

  try {
    await sendFeishuGroupMessage(digest);
  } catch (err) {
    console.warn('[dailyPipeline] Feishu digest skipped:', err);
  }

  const allSuccess = steps.every((s) => s.success);
  return { success: allSuccess, steps, digest };
}
