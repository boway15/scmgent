/**
 * 本进程内的任务运行登记与补货互斥。
 * 不连数据库：重建容器后新进程的登记为空，启动时把库里残留的 running 当成中断。
 */

const activeTaskRunIds = new Set<string>();
let processStopping = false;
let forecastSlot: 'daily_inventory_pipeline' | 'replenishment_forecast' | null = null;

export const PROCESS_RESTART_TASK_ERROR = '进程已重启，任务已中断';
export const PROCESS_EXIT_TASK_ERROR = '进程退出，任务已中断';
export const FORECAST_BUSY_MESSAGE =
  '每日库存流水线或备货建议正在运行，请到任务记录查看，不要重复触发';

export function trackTaskRun(runId: string) {
  activeTaskRunIds.add(runId);
}

export function untrackTaskRun(runId: string) {
  activeTaskRunIds.delete(runId);
}

export function activeTaskRunIdsSnapshot(): string[] {
  return [...activeTaskRunIds];
}

export function markProcessStopping() {
  processStopping = true;
}

export function isProcessStopping() {
  return processStopping;
}

/** 流水线内含补货，与独立补货共用一把锁。 */
export function tryAcquireForecastSlot(
  task: 'daily_inventory_pipeline' | 'replenishment_forecast',
): boolean {
  if (forecastSlot) return false;
  forecastSlot = task;
  return true;
}

export function releaseForecastSlot() {
  forecastSlot = null;
}

export function forecastSlotHolder() {
  return forecastSlot;
}

export function resetTaskRunLifecycleForTests() {
  activeTaskRunIds.clear();
  processStopping = false;
  forecastSlot = null;
}
