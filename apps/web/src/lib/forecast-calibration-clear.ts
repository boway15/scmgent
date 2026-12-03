import type { QueryClient } from '@tanstack/react-query';
import {
  api,
  type ForecastCalibrationClearFilters,
  type ForecastCalibrationClearResult,
} from '@/lib/api';
import { resolveHorizonPlatformScope } from '@/lib/forecast-horizon-meta';

export type ForecastHorizonCalibrationQuery = {
  skuCode?: string;
  platform?: string;
  platforms?: string[];
  channelView?: 'merged' | 'by_channel';
  projectGroups?: string[];
  profileSegment?: string;
  pendingCalibration?: boolean;
  salesRegion?: string;
  salesRegions?: string[];
};

export function horizonFiltersToCalibrationClear(
  filters: ForecastHorizonCalibrationQuery,
): ForecastCalibrationClearFilters | undefined {
  const out: ForecastCalibrationClearFilters = {};

  const skuCode = filters.skuCode?.trim();
  if (skuCode) out.skuCode = skuCode;

  if (filters.channelView === 'by_channel' && filters.platforms?.length) {
    out.platforms = [...filters.platforms];
  } else if (filters.platform?.trim()) {
    const scope = resolveHorizonPlatformScope(filters.platform);
    if (scope) out.platforms = [scope];
  }

  const salesRegions = filters.salesRegions?.length
    ? filters.salesRegions
    : filters.salesRegion?.trim()
      ? [filters.salesRegion.trim()]
      : undefined;
  if (salesRegions?.length) out.salesRegions = salesRegions;

  if (filters.projectGroups?.length) out.projectGroups = [...filters.projectGroups];

  if (filters.pendingCalibration) {
    out.profileSegment = 'T99';
  } else {
    const profileSegment = filters.profileSegment?.trim();
    if (profileSegment) out.profileSegment = profileSegment;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function hasCalibrationClearScope(filters: ForecastHorizonCalibrationQuery): boolean {
  return horizonFiltersToCalibrationClear(filters) != null;
}

function describeCalibrationClearScope(filters?: ForecastCalibrationClearFilters): string {
  if (!filters) return '本草稿内全部分平台行';
  const parts: string[] = [];
  if (filters.skuCode) parts.push(`SKU「${filters.skuCode}」`);
  if (filters.platforms?.length) parts.push(`平台 ${filters.platforms.join('、')}`);
  if (filters.salesRegions?.length) parts.push(`区域 ${filters.salesRegions.join('、')}`);
  if (filters.projectGroups?.length) parts.push(`项目组 ${filters.projectGroups.join('、')}`);
  if (filters.profileSegment) parts.push(`分层 ${filters.profileSegment}`);
  if (filters.monthLabels?.length) parts.push(`月份 ${filters.monthLabels.join('、')}`);
  return parts.length ? parts.join('、') : '当前筛选';
}

export async function invalidateForecastCalibrationQueries(
  qc: QueryClient,
  versionId: string,
): Promise<void> {
  await qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
  await qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
  await qc.invalidateQueries({ queryKey: ['sales-forecast-sku-detail'] });
  await qc.invalidateQueries({ queryKey: ['sales-forecast-horizon-row'] });
}

export type CalibrationClearRunResult = {
  committed: boolean;
  preview?: ForecastCalibrationClearResult;
  commit?: ForecastCalibrationClearResult;
};

export async function runForecastCalibrationClear(
  versionId: string,
  input: {
    filters?: ForecastCalibrationClearFilters;
    scope: 'all' | 'filtered';
  },
  qc: QueryClient,
): Promise<CalibrationClearRunResult> {
  const stat = await api.previewForecastCalibrationClear(versionId, input.filters);
  if (stat.rowsWithManual === 0) {
    window.alert(
      input.scope === 'all'
        ? '当前草稿没有已写入的分平台校准，无需清除。'
        : '当前筛选条件下没有可清除的分平台校准。',
    );
    return { committed: false, preview: stat };
  }

  const scopeText = describeCalibrationClearScope(input.filters);
  const ok = window.confirm(
    `将清空${scopeText}内 ${stat.rowsWithManual} 条分平台校准（manual_daily_avg 与备注），生效恢复为系统预测。\n\n此操作不可自动恢复，请确认。`,
  );
  if (!ok) return { committed: false, preview: stat };

  const commit = await api.commitForecastCalibrationClear(versionId, input.filters);
  await invalidateForecastCalibrationQueries(qc, versionId);
  return { committed: true, preview: stat, commit };
}