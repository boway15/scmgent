import { isForecastStartMonthBacktest } from './forecast-start-month.js';

export type RegenStaleAction = 'keep_zero_system' | 'delete';

export function classifyRegenStaleRow(input: { hasManual: boolean }): RegenStaleAction {
  return input.hasManual ? 'keep_zero_system' : 'delete';
}

export const SYSTEM_FORECAST_UPDATE_KEYS = [
  'forecastDailyAvg',
  'baselineDailyAvg',
  'lifecycle',
  'confidenceLevel',
  'horizonFactors',
  'forecastProfileClass',
  'profileSegment',
  'horizonBand',
  'continuity12m',
  'cv12m',
  'forecastDailyP10',
  'forecastDailyP90',
  'forecastModel',
  'source',
  'updatedAt',
] as const;

const FORBIDDEN_FORECAST_UPDATE_KEYS = new Set(['manualDailyAvg', 'adjustReason']);

export type ForecastMonthlyInsertIdentity = {
  skuId: string;
  station: string;
  salesRegion: string;
  platform: string;
  forecastYear: number;
  month: number;
  versionId: string;
};

/** INSERT 行 = 身份列 + 系统 patch（patch 不含 versionId，由 identity 携带）。 */
export function assembleForecastMonthlyInsertRow(
  identity: ForecastMonthlyInsertIdentity,
  systemPatch: Record<string, unknown>,
): ForecastMonthlyInsertIdentity & Record<string, unknown> {
  if (!identity.versionId?.trim()) {
    throw new Error('forecast monthly insert requires versionId');
  }
  return { ...identity, ...systemPatch };
}

export function buildSystemOnlyForecastUpdate<T extends Record<string, unknown>>(values: T) {
  for (const key of Object.keys(values)) {
    if (FORBIDDEN_FORECAST_UPDATE_KEYS.has(key)) {
      throw new Error(`forecast system update must not include ${key}`);
    }
  }
  const allowed = new Set<string>(SYSTEM_FORECAST_UPDATE_KEYS);
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (allowed.has(key)) {
      patch[key] = value;
    }
  }
  return patch;
}

export function buildForecastRegenTouchedKey(input: {
  skuId: string;
  salesRegion: string;
  platform: string;
  forecastYear: number;
  month: number;
}): string {
  const ym = `${input.forecastYear}-${String(input.month).padStart(2, '0')}`;
  return `${input.skuId}::${input.salesRegion}::${input.platform}::${ym}`;
}

export function hasManualCalibration(manualDailyAvg: string | null | undefined): boolean {
  return manualDailyAvg != null && manualDailyAvg !== '';
}

export function isLargeCalibrationGap(systemDaily: number, manualDaily: number): boolean {
  if (!(manualDaily > 0)) return false;
  return Math.abs(systemDaily - manualDaily) / manualDaily >= 0.5;
}

export function buildZeroSystemForecastRowPatch(now = new Date()) {
  return buildSystemOnlyForecastUpdate({
    forecastDailyAvg: '0',
    baselineDailyAvg: '0',
    forecastDailyP10: null,
    forecastDailyP90: null,
    continuity12m: null,
    cv12m: null,
    source: 'import',
    updatedAt: now,
  });
}

export type ForecastRegenSummary = {
  updated: number;
  inserted: number;
  keptCalibratedStale: number;
  deletedStale: number;
  largeCalibrationGapSamples: number;
};

export function emptyForecastRegenSummary(): ForecastRegenSummary {
  return {
    updated: 0,
    inserted: 0,
    keptCalibratedStale: 0,
    deletedStale: 0,
    largeCalibrationGapSamples: 0,
  };
}

export function mergeForecastRegenSummary(
  left: ForecastRegenSummary,
  right: ForecastRegenSummary,
): ForecastRegenSummary {
  return {
    updated: left.updated + right.updated,
    inserted: left.inserted + right.inserted,
    keptCalibratedStale: left.keptCalibratedStale + right.keptCalibratedStale,
    deletedStale: left.deletedStale + right.deletedStale,
    largeCalibrationGapSamples: left.largeCalibrationGapSamples + right.largeCalibrationGapSamples,
  };
}

/** 正式草稿全量重算默认保留校准；单 SKU 重算与显式 false 不保留。 */
export function resolvePreserveCalibrationsOnRegen(input: {
  preserveCalibrations?: boolean;
  existingVersionId?: string;
  purgeSkuScope?: boolean;
  startMonth?: string | null;
  now?: Date;
}): boolean {
  if (input.preserveCalibrations === false) return false;
  if (input.preserveCalibrations === true) return true;
  if (input.purgeSkuScope) return false;
  if (!input.existingVersionId?.trim()) return false;
  const month = input.startMonth?.trim();
  if (!month) return false;
  if (isForecastStartMonthBacktest(month, input.now)) return false;
  return true;
}