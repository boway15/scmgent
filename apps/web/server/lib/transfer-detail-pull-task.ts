import {
  getTransferDetailBitableConfig,
  pullAndPublishTransferDetailFromFeishu,
} from './transfer-detail-feishu-pull.js';
import { countRunningTaskRuns, failStaleRunningTaskRuns, finishTaskRun } from './task-runs.js';

export const TRANSFER_DETAIL_PULL_TASK = 'transfer_detail_pull' as const;

export async function detectTransferDetailPullConflict(): Promise<string | null> {
  const running = await countRunningTaskRuns(TRANSFER_DETAIL_PULL_TASK);
  if (running > 1) {
    return '调拨明细飞书同步正在进行，跳过本次定时拉取。';
  }
  return null;
}

export async function runTransferDetailPullTask(runId: string) {
  try {
    await failStaleRunningTaskRuns({
      taskName: TRANSFER_DETAIL_PULL_TASK,
      maxAgeMs: 10 * 60 * 1000,
      errorMessage: '调拨明细飞书拉取超时或进程中断，已自动标记失败',
    });
    const conflict = await detectTransferDetailPullConflict();
    if (conflict) {
      await finishTaskRun(runId, { success: false, errorMessage: conflict });
      return { skipped: true as const, reason: conflict };
    }

    const config = getTransferDetailBitableConfig();
    if (!config.configured) {
      const message =
        '调拨明细飞书多维表格未配置（需 FEISHU_BITABLE_PROCUREMENT_APP_TOKEN 或 FEISHU_BITABLE_APP_TOKEN），跳过拉取。';
      await finishTaskRun(runId, { success: false, errorMessage: message });
      return { skipped: true as const, reason: message };
    }

    const outcome = await pullAndPublishTransferDetailFromFeishu();
    await finishTaskRun(runId, {
      success: true,
      resultSummary: JSON.stringify(outcome),
    });
    return { skipped: false as const, ...outcome };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Feishu transfer detail pull failed';
    await finishTaskRun(runId, { success: false, errorMessage: message });
    return { failed: true as const, reason: message };
  }
}
