import type { ForecastVersionListItem, ForecastVersionStats } from './api';

export const mutationErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : '请求失败，请稍后重试';

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Cloudflare / cloudflared 返回的 HTML 502/504/524，或浏览器侧连接被掐断。
 * 这类失败没有进到 Hono，不代表后台任务已失败。
 */
export function isTransientGatewayError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/HTTP (502|504|524)\b/.test(message) && /网关超时/.test(message)) return true;
  if (/网络连接失败|Failed to fetch|NetworkError|Load failed|ECONNRESET|ETIMEDOUT/i.test(message)) {
    return true;
  }
  return false;
}

export function formatForecastWmape(wmape: number | null | undefined): string {
  if (wmape == null || Number.isNaN(wmape)) return '-';
  const capped = Math.min(Math.max(wmape, 0), 9.99);
  return `${(capped * 100).toFixed(1)}%`;
}

export function formatForecastDateTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 版本号与名称相同时只展示一遍，避免 DRAFT-xxx · DRAFT-xxx */
export function formatForecastVersionTitle(
  versionNo: string,
  versionName?: string | null,
): string {
  const name = versionName?.trim();
  if (!name || name === versionNo) return versionNo;
  return `${versionNo} · ${name}`;
}

/** 版本详情页 query：保留 view / 单渠道 platform */
export function buildForecastVersionDetailSearch(input?: {
  view?: string;
  platform?: string | null;
}): string {
  const params = new URLSearchParams();
  if (input?.view?.trim()) params.set('view', input.view.trim());
  if (input?.platform?.trim() && input.platform.trim().toUpperCase() !== 'ALL') {
    params.set('platform', input.platform.trim());
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

/** 详情页渠道筛选初始值：URL 优先，其次版本生成渠道 */
export function resolveForecastExplorerPlatform(input: {
  urlPlatform?: string | null;
  generationPlatform?: string | null;
  resolveScope?: (raw?: string | null) => string;
}): string {
  const resolveScope = input.resolveScope ?? ((raw) => raw?.trim().toUpperCase() || 'ALL');
  const raw = input.urlPlatform?.trim() || input.generationPlatform?.trim();
  if (!raw) return '';
  const normalized = resolveScope(raw);
  return normalized === 'ALL' ? '' : normalized;
}

export type ForecastVersionListRowWithStats = ForecastVersionListItem & {
  statsPending: boolean;
};

/** 首屏先出元数据；stats 到位后再按 id 覆盖，避免整表卡在「加载中」 */
export function mergeForecastVersionListWithStats(
  metaItems: ForecastVersionListItem[],
  statsItems: ForecastVersionListItem[] | undefined,
): ForecastVersionListRowWithStats[] {
  const statsById = new Map((statsItems ?? []).map((item) => [item.id, item.stats]));
  const statsReady = statsItems != null;
  return metaItems.map((item) => {
    const stats = statsById.get(item.id);
    if (!statsReady || !stats) {
      return { ...item, statsPending: true };
    }
    return { ...item, stats, statsPending: false };
  });
}

/** 正式月 probe / 最新已发布等附属请求：等元数据列表成功后再打，避免与首屏抢连接 */
export function shouldLoadForecastListSecondaryQueries(metaListReady: boolean): boolean {
  return metaListReady;
}

export function formatForecastVersionListCounts(row: {
  statsPending: boolean;
  stats: Pick<ForecastVersionStats, 'skuCount' | 'forecastRowCount'>;
}): string {
  if (row.statsPending) return '…';
  return `${row.stats.skuCount.toLocaleString()} / ${row.stats.forecastRowCount.toLocaleString()}`;
}

export function formatForecastVersionListMonthCount(row: {
  statsPending: boolean;
  stats: Pick<ForecastVersionStats, 'monthCount'>;
}): string {
  if (row.statsPending) return '…';
  return row.stats.monthCount ? String(row.stats.monthCount) : '-';
}
