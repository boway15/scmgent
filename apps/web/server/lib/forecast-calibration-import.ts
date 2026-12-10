import { and, eq, ilike, inArray, isNotNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { db, salesForecastMonthly, skus } from '@scm/db';
import { roundDaily } from './forecast-baseline.js';
import { isForecastV41PlatformCode } from './forecast-platform-scope.js';
import {
  formatForecastMonth,
  normalizeSalesPlatform,
  parseForecastMonth,
} from './forecast-demand.js';
import { assertVersionIsDraft } from './forecast-version.js';
import { parseForecastSkuQuery } from './forecast-sku-query.js';
import { resolveProjectGroupFilters } from './sku-category.js';
import { calibrationWorkbookToRowObjects } from './forecast-calibration-workbook.js';
import { wideCsvBufferToRowObjects } from './sales-report-parser.js';

export const DEFAULT_CALIBRATION_IMPORT_REASON = '导入';
export const CALIBRATION_IMPORT_MAX_UPDATES = 50_000;
/** 与导出宽表/校准表 formatDaily(toFixed(2)) 对齐，避免 61.29 vs 61.2934 误判为变更 */
/** @deprecated 与 {@link roundDaily} / {@link FORECAST_DAILY_DECIMALS} 一致，保留别名供文档引用 */
export { FORECAST_DAILY_DECIMALS as CALIBRATION_IMPORT_COMPARE_DECIMALS } from './forecast-baseline.js';
const SAMPLE_LIMIT = 20;

const COL_PERIOD = '时段';
const COL_SKU = 'SKU';
const COL_REGION = '区域';
const COL_PLATFORM = '平台';
const COL_MONTH = '绝对月';
const COL_CALIBRATION = '校准值';
const COL_REASON = '调整原因';

const IMPORT_COLUMN_ALIASES: Record<string, string[]> = {
  [COL_PERIOD]: ['period', 'time_period'],
  [COL_SKU]: ['sku', 'sku_code', 'skucode'],
  [COL_REGION]: ['sales_region', 'region', '销售区域'],
  [COL_PLATFORM]: ['platform', 'channel'],
  [COL_MONTH]: ['month', 'forecast_month', '绝对月份'],
  [COL_CALIBRATION]: ['manual_daily_avg', 'manual', '校准日均'],
  [COL_REASON]: ['adjust_reason', 'reason', '备注'],
};

const MAX_ADJUST_REASON_LEN = 200;

export type CalibrationImportSkipReason = 'empty_calibration' | 'unchanged' | 'ignored_period';

export type CalibrationImportRowError = {
  row: number;
  message: string;
};

export type CalibrationImportUpdatedSample = {
  sku: string;
  platform: string;
  month: string;
  from: number | null;
  to: number;
  adjustReason: string;
};

export type CalibrationImportSkippedSample = {
  sku: string;
  platform: string;
  month: string;
  reason: CalibrationImportSkipReason;
};

export type CalibrationImportResult = {
  versionId: string;
  format: CalibrationImportFormat;
  rowCount: number;
  considered: number;
  updated: number;
  skipped: number;
  errors: number;
  skipBreakdown: {
    empty_calibration: number;
    unchanged: number;
    ignored_period: number;
  };
  samples: {
    updated: CalibrationImportUpdatedSample[];
    skipped: CalibrationImportSkippedSample[];
    errors: CalibrationImportRowError[];
  };
  hasBlockingIssues: boolean;
};

export type CalibrationImportFormat = 'detail' | 'wide';

type ParsedImportRow = {
  rowIndex: number;
  period: string;
  skuCode: string;
  salesRegionLabel: string;
  platformLabel: string;
  monthLabel: string;
  calibrationRaw: string;
  adjustReasonRaw: string;
};

const WIDE_FIXED_HEADER_KEYS = new Set(
  [
    'sku',
    'sku名称',
    'sku_name',
    'skuname',
    '区域',
    'sales_region',
    'region',
    '平台',
    'platform',
    'channel',
    '生命周期',
    'lifecycle',
    '分层',
    'tier',
    'profile_segment',
    '时段',
    '绝对月',
    '校准值',
    '调整原因',
  ].map((k) => k.toLowerCase()),
);

function isWideFixedColumn(header: string): boolean {
  return WIDE_FIXED_HEADER_KEYS.has(header.trim().toLowerCase());
}

/** 校准表对照列（如 2026-06历史日均）。有「历史」即跳过，不解析、不校验、不写入。 */
export function isCalibrationHistoryReferenceHeader(header: string): boolean {
  return normalizeImportMonthLabel(header).includes('历史');
}

type ExistingForecastCell = {
  id: string;
  forecastDailyAvg: number;
  manualDailyAvg: number | null;
};

export function roundDailyForImportCompare(value: number): number {
  return roundDaily(value);
}

export function dailyImportEquals(a: number, b: number): boolean {
  return roundDaily(a) === roundDaily(b);
}

export function parseCalibrationDaily(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed.replace(/,/g, ''));
  if (!Number.isFinite(value) || value < 0) return 'invalid';
  return roundDaily(value);
}

/** 解析导出明细中的区域列；全部区域不可导入。 */
export function parseCalibrationImportRegion(
  label: string,
): { salesRegion: string } | { error: 'merged' | 'missing' | 'invalid' } {
  const trimmed = label.trim();
  if (!trimmed) return { error: 'missing' };
  if (trimmed === '全部' || trimmed.toUpperCase() === 'ALL') {
    return { error: 'merged' };
  }
  const code = trimmed.toUpperCase();
  if (!/^[A-Z0-9_]+$/.test(code)) {
    return { error: 'invalid' };
  }
  return { salesRegion: code };
}

/** 解析导出明细中的平台列；全平台不可导入。 */
export function parseCalibrationImportPlatform(
  label: string,
): { platform: string } | { error: 'merged' | 'invalid' } {
  const trimmed = label.trim();
  if (!trimmed || trimmed === '全平台' || trimmed.toUpperCase() === 'ALL') {
    return { error: 'merged' };
  }
  const code = normalizeSalesPlatform(trimmed);
  if (!isForecastV41PlatformCode(code)) {
    return { error: 'invalid' };
  }
  return { platform: code };
}

/** @deprecated 导入统一与系统预测对比，见 shouldApplyCalibrationWideImport */
export function shouldApplyCalibrationImport(input: {
  incoming: number;
  currentManual: number | null;
  systemForecast: number;
}): boolean {
  if (input.currentManual != null && dailyImportEquals(input.incoming, input.currentManual)) {
    return false;
  }
  if (input.currentManual == null && dailyImportEquals(input.incoming, input.systemForecast)) {
    return false;
  }
  return true;
}

/** 导入写入校准：仅当与系统预测不一致时更新 manual + 备注；一致则不碰校准字段 */
export function shouldApplyCalibrationWideImport(input: {
  incoming: number;
  systemForecast: number;
}): boolean {
  return !dailyImportEquals(input.incoming, input.systemForecast);
}

function pickRowValue(row: Record<string, string>, canonical: string): string {
  const candidates = [canonical, ...(IMPORT_COLUMN_ALIASES[canonical] ?? [])];
  for (const key of candidates) {
    if (row[key] != null && row[key] !== '') return row[key];
  }
  const norm = new Set(candidates.map((k) => k.trim().toLowerCase()));
  for (const [k, v] of Object.entries(row)) {
    if (norm.has(k.trim().toLowerCase()) && v !== '') return v;
  }
  return '';
}

/** 兼容 Excel 导出的 ="YYYY-MM" 绝对月单元格 */
export function normalizeImportMonthLabel(raw: string): string {
  let s = raw.trim();
  const excelQuoted = s.match(/^="(\d{4}-\d{1,2})"$/);
  if (excelQuoted) return excelQuoted[1];
  if (s.startsWith('=')) {
    s = s.slice(1).replace(/^"|"$/g, '').trim();
  }
  return s;
}

function normalizeAdjustReason(raw: string): string {
  const t = raw.trim() || DEFAULT_CALIBRATION_IMPORT_REASON;
  return t.length > MAX_ADJUST_REASON_LEN ? t.slice(0, MAX_ADJUST_REASON_LEN) : t;
}

function isFutureImportPeriod(period: string): boolean {
  const p = period.trim();
  if (!p || p === '未来') return true;
  return false;
}

/** 宽表：SKU + 平台 + 至少一列 YYYY-MM；明细：绝对月 + 校准值（或时段） */
export function detectCalibrationImportFormat(
  rows: Array<Record<string, string>>,
): CalibrationImportFormat {
  if (rows.length === 0) return 'detail';
  const headers = Object.keys(rows[0] ?? {});
  const hasAbsMonth = headers.some((h) => {
    const n = h.trim().toLowerCase();
    return n === '绝对月' || n === 'month' || n === 'forecast_month' || n === '绝对月份';
  });
  const hasCalibration = headers.some((h) => {
    const n = h.trim().toLowerCase();
    return n === '校准值' || n === 'manual_daily_avg' || n === 'manual' || n === '校准日均';
  });
  const hasPeriod = headers.some((h) => h.trim() === '时段' || h.trim().toLowerCase() === 'period');
  if (hasAbsMonth && (hasCalibration || hasPeriod)) return 'detail';

  const monthColumns = headers.filter((h) => {
    if (isWideFixedColumn(h) || isCalibrationHistoryReferenceHeader(h)) return false;
    return parseForecastMonth(normalizeImportMonthLabel(h)) != null;
  });
  const hasSku = headers.some((h) => h.trim().toLowerCase() === 'sku' || h.trim() === 'SKU');
  const hasPlatform = headers.some((h) => {
    const n = h.trim().toLowerCase();
    return n === '平台' || n === 'platform' || n === 'channel';
  });
  if (hasSku && hasPlatform && monthColumns.length > 0) return 'wide';

  return 'detail';
}

function parseDetailImportRows(rows: Array<Record<string, string>>): ParsedImportRow[] {
  return rows.map((row, index) => ({
    rowIndex: index + 2,
    period: pickRowValue(row, COL_PERIOD),
    skuCode: pickRowValue(row, COL_SKU).trim(),
    salesRegionLabel: pickRowValue(row, COL_REGION),
    platformLabel: pickRowValue(row, COL_PLATFORM),
    monthLabel: pickRowValue(row, COL_MONTH).trim(),
    calibrationRaw: pickRowValue(row, COL_CALIBRATION),
    adjustReasonRaw: pickRowValue(row, COL_REASON),
  }));
}

function expandWideImportRows(rows: Array<Record<string, string>>): ParsedImportRow[] {
  const out: ParsedImportRow[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const rowIndex = index + 2;
    const skuCode = pickRowValue(row, COL_SKU).trim();
    const salesRegionLabel = pickRowValue(row, COL_REGION);
    const platformLabel = pickRowValue(row, COL_PLATFORM);
    for (const [header, rawValue] of Object.entries(row)) {
      if (isWideFixedColumn(header) || isCalibrationHistoryReferenceHeader(header)) continue;
      const monthLabelNorm = normalizeImportMonthLabel(header);
      if (parseForecastMonth(monthLabelNorm) == null) continue;
      out.push({
        rowIndex,
        period: '未来',
        skuCode,
        salesRegionLabel,
        platformLabel,
        monthLabel: monthLabelNorm,
        calibrationRaw: rawValue ?? '',
        adjustReasonRaw: pickRowValue(row, COL_REASON),
      });
    }
  }
  return out;
}

function parseImportRows(rows: Array<Record<string, string>>): ParsedImportRow[] {
  const format = detectCalibrationImportFormat(rows);
  return format === 'wide' ? expandWideImportRows(rows) : parseDetailImportRows(rows);
}

function forecastCellKey(
  skuId: string,
  salesRegion: string,
  platform: string,
  year: number,
  month: number,
): string {
  return `${skuId}|${salesRegion}|${platform}|${year}|${month}`;
}

function isXlsxBuffer(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function parseCalibrationImportCsvBuffer(buffer: Buffer | ArrayBuffer | Uint8Array): {
  rows: ParsedImportRow[];
  rowCount: number;
  format: CalibrationImportFormat;
} {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const objects = isXlsxBuffer(bytes) ? calibrationWorkbookToRowObjects(bytes) : wideCsvBufferToRowObjects(bytes);
  const format = detectCalibrationImportFormat(objects);
  const rows = parseImportRows(objects);
  return { rows, rowCount: objects.length, format };
}

type PendingUpdate = {
  id: string;
  sku: string;
  platform: string;
  month: string;
  from: number | null;
  to: number;
  adjustReason: string;
};

export async function runForecastCalibrationImport(input: {
  versionId: string;
  csvBuffer: Buffer | ArrayBuffer | Uint8Array;
  commit: boolean;
}): Promise<CalibrationImportResult & { applied?: number }> {
  const { versionId, csvBuffer, commit } = input;
  await assertVersionIsDraft(versionId);

  const { rows, rowCount, format } = parseCalibrationImportCsvBuffer(csvBuffer);
  const result: CalibrationImportResult = {
    versionId,
    format,
    rowCount,
    considered: 0,
    updated: 0,
    skipped: 0,
    errors: 0,
    skipBreakdown: { empty_calibration: 0, unchanged: 0, ignored_period: 0 },
    samples: { updated: [], skipped: [], errors: [] },
    hasBlockingIssues: false,
  };

  const futureRows = rows.filter((r) => isFutureImportPeriod(r.period));
  result.skipBreakdown.ignored_period = rows.length - futureRows.length;

  const skuCodes = [...new Set(futureRows.map((r) => r.skuCode).filter(Boolean))];
  const skuRows =
    skuCodes.length === 0
      ? []
      : await db
          .select({ id: skus.id, code: skus.code })
          .from(skus)
          .where(inArray(skus.code, skuCodes));

  const skuIdByCode = new Map(skuRows.map((r) => [r.code, r.id]));
  const skuIds = skuRows.map((r) => r.id);

  const forecastRows =
    skuIds.length === 0
      ? []
      : await db
          .select({
            id: salesForecastMonthly.id,
            skuId: salesForecastMonthly.skuId,
            salesRegion: salesForecastMonthly.salesRegion,
            platform: salesForecastMonthly.platform,
            forecastYear: salesForecastMonthly.forecastYear,
            month: salesForecastMonthly.month,
            forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
            manualDailyAvg: salesForecastMonthly.manualDailyAvg,
          })
          .from(salesForecastMonthly)
          .where(
            and(
              eq(salesForecastMonthly.versionId, versionId),
              inArray(salesForecastMonthly.skuId, skuIds),
            ),
          );

  const versionHasRegionLeaves = forecastRows.some(
    (row) => row.salesRegion && row.salesRegion.trim().toUpperCase() !== 'ALL',
  );

  const existingByKey = new Map<string, ExistingForecastCell>();
  for (const row of forecastRows) {
    const system = Number(row.forecastDailyAvg);
    const manual =
      row.manualDailyAvg != null && row.manualDailyAvg !== ''
        ? Number(row.manualDailyAvg)
        : null;
    const region = (row.salesRegion ?? 'ALL').trim().toUpperCase() || 'ALL';
    existingByKey.set(
      forecastCellKey(row.skuId, region, row.platform, row.forecastYear, row.month),
      {
        id: row.id,
        forecastDailyAvg: Number.isFinite(system) ? roundDaily(system) : 0,
        manualDailyAvg:
          manual != null && Number.isFinite(manual) && manual >= 0 ? roundDaily(manual) : null,
      },
    );
  }

  const pendingUpdates: PendingUpdate[] = [];
  const seenImportKeys = new Map<string, number>();

  for (const row of futureRows) {
    result.considered += 1;

    if (!row.skuCode) {
      result.errors += 1;
      result.hasBlockingIssues = true;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({ row: row.rowIndex, message: 'SKU 为空' });
      }
      continue;
    }

    const regionParsed =
      versionHasRegionLeaves
        ? parseCalibrationImportRegion(row.salesRegionLabel)
        : { salesRegion: 'ALL' as const };
    if ('error' in regionParsed) {
      result.errors += 1;
      result.hasBlockingIssues = true;
      const message =
        regionParsed.error === 'merged'
          ? '区域为全部，请使用「分区域」视图导出后再导入'
          : regionParsed.error === 'missing'
            ? '区域为空：区域叶子版本须带「区域」列，请使用分区域视图导出'
            : `无法识别区域：${row.salesRegionLabel || '（空）'}`;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({ row: row.rowIndex, message });
      }
      continue;
    }

    const platformParsed = parseCalibrationImportPlatform(row.platformLabel);
    if ('error' in platformParsed) {
      result.errors += 1;
      result.hasBlockingIssues = true;
      const message =
        platformParsed.error === 'merged'
          ? '平台为全平台，请使用「分平台」视图导出后再导入'
          : `无法识别平台：${row.platformLabel || '（空）'}`;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({ row: row.rowIndex, message });
      }
      continue;
    }

    const monthLabelNorm = normalizeImportMonthLabel(row.monthLabel);
    const monthParsed = parseForecastMonth(monthLabelNorm);
    if (!monthParsed) {
      result.errors += 1;
      result.hasBlockingIssues = true;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({
          row: row.rowIndex,
          message: `绝对月格式无效：${row.monthLabel || '（空）'}`,
        });
      }
      continue;
    }

    const calibrationParsed = parseCalibrationDaily(row.calibrationRaw);
    if (calibrationParsed === 'invalid') {
      result.errors += 1;
      result.hasBlockingIssues = true;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({
          row: row.rowIndex,
          message: `校准值无效：${row.calibrationRaw}`,
        });
      }
      continue;
    }

    if (calibrationParsed === null) {
      result.skipped += 1;
      result.skipBreakdown.empty_calibration += 1;
      if (result.samples.skipped.length < SAMPLE_LIMIT) {
        result.samples.skipped.push({
          sku: row.skuCode,
          platform: platformParsed.platform,
          month: row.monthLabel,
          reason: 'empty_calibration',
        });
      }
      continue;
    }

    const importKey = `${row.skuCode}|${regionParsed.salesRegion}|${platformParsed.platform}|${monthLabelNorm}`;
    if (seenImportKeys.has(importKey)) {
      result.errors += 1;
      result.hasBlockingIssues = true;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({
          row: row.rowIndex,
          message: `重复数据（与第 ${seenImportKeys.get(importKey)} 行相同 SKU/区域/平台/月份）`,
        });
      }
      continue;
    }
    seenImportKeys.set(importKey, row.rowIndex);

    const skuId = skuIdByCode.get(row.skuCode);
    if (!skuId) {
      result.errors += 1;
      result.hasBlockingIssues = true;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({
          row: row.rowIndex,
          message: `SKU 不存在：${row.skuCode}`,
        });
      }
      continue;
    }

    const existing = existingByKey.get(
      forecastCellKey(
        skuId,
        regionParsed.salesRegion,
        platformParsed.platform,
        monthParsed.year,
        monthParsed.month,
      ),
    );
    if (!existing) {
      result.errors += 1;
      result.hasBlockingIssues = true;
      if (result.samples.errors.length < SAMPLE_LIMIT) {
        result.samples.errors.push({
          row: row.rowIndex,
          message: `本版本无预测行：${row.skuCode} / ${regionParsed.salesRegion} / ${platformParsed.platform} / ${row.monthLabel}`,
        });
      }
      continue;
    }

    if (
      !shouldApplyCalibrationWideImport({
        incoming: calibrationParsed,
        systemForecast: existing.forecastDailyAvg,
      })
    ) {
      result.skipped += 1;
      result.skipBreakdown.unchanged += 1;
      if (result.samples.skipped.length < SAMPLE_LIMIT) {
        result.samples.skipped.push({
          sku: row.skuCode,
          platform: platformParsed.platform,
          month: row.monthLabel,
          reason: 'unchanged',
        });
      }
      continue;
    }

    const adjustReason = normalizeAdjustReason(row.adjustReasonRaw);
    const fromManual = existing.manualDailyAvg;

    result.updated += 1;
    existing.manualDailyAvg = calibrationParsed;
    pendingUpdates.push({
      id: existing.id,
      sku: row.skuCode,
      platform: platformParsed.platform,
      month: monthLabelNorm,
      from: fromManual,
      to: calibrationParsed,
      adjustReason,
    });
    if (result.samples.updated.length < SAMPLE_LIMIT) {
      result.samples.updated.push({
        sku: row.skuCode,
        platform: platformParsed.platform,
        month: monthLabelNorm,
        from: fromManual,
        to: calibrationParsed,
        adjustReason,
      });
    }
  }

  if (result.updated > CALIBRATION_IMPORT_MAX_UPDATES) {
    result.hasBlockingIssues = true;
    result.errors += 1;
    result.samples.errors.push({
      row: 0,
      message: `单次导入更新条数超过上限 ${CALIBRATION_IMPORT_MAX_UPDATES}，请拆分文件`,
    });
    return result;
  }

  if (!commit || result.hasBlockingIssues || pendingUpdates.length === 0) {
    return result;
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    for (const patch of pendingUpdates) {
      await tx
        .update(salesForecastMonthly)
        .set({
          manualDailyAvg: String(patch.to),
          adjustReason: patch.adjustReason,
          updatedAt: now,
        })
        .where(eq(salesForecastMonthly.id, patch.id));
    }
  });

  return { ...result, applied: pendingUpdates.length };
}

export type ForecastCalibrationClearSample = {
  sku: string;
  platform: string;
  month: string;
  manualDailyAvg: number;
};

export type ForecastCalibrationClearResult = {
  versionId: string;
  rowsWithManual: number;
  cleared?: number;
  samples: ForecastCalibrationClearSample[];
};

export type CalibrationClearFilters = {
  skuCode?: string;
  platforms?: string[];
  salesRegions?: string[];
  projectGroups?: string[];
  profileSegment?: string;
  monthLabels?: string[];
};

/** 标准化批量清校准筛选（与矩阵筛选字段对齐） */
export function normalizeCalibrationClearFilters(
  raw: CalibrationClearFilters | undefined,
): CalibrationClearFilters | undefined {
  if (!raw) return undefined;
  const out: CalibrationClearFilters = {};

  const skuCode = raw.skuCode?.trim();
  if (skuCode) out.skuCode = skuCode;

  if (raw.platforms?.length) {
    const platforms = [
      ...new Set(
        raw.platforms
          .map((item) => normalizeSalesPlatform(item.trim()))
          .filter((code) => isForecastV41PlatformCode(code)),
      ),
    ];
    if (platforms.length) out.platforms = platforms;
  }

  if (raw.salesRegions?.length) {
    const salesRegions = [
      ...new Set(raw.salesRegions.map((item) => item.trim().toUpperCase()).filter(Boolean)),
    ];
    if (salesRegions.length) out.salesRegions = salesRegions;
  }

  if (raw.monthLabels?.length) {
    const monthLabels = [
      ...new Set(
        raw.monthLabels
          .map((label) => normalizeImportMonthLabel(label))
          .filter((label) => parseForecastMonth(label) != null),
      ),
    ];
    if (monthLabels.length) out.monthLabels = monthLabels;
  }

  const projectGroups = resolveProjectGroupFilters({ projectGroups: raw.projectGroups });
  if (projectGroups.length) out.projectGroups = projectGroups;

  const profileSegment = raw.profileSegment?.trim().toUpperCase();
  if (profileSegment) out.profileSegment = profileSegment;

  return Object.keys(out).length ? out : undefined;
}

export function buildCalibrationClearConditions(
  versionId: string,
  filters?: CalibrationClearFilters,
): { where: SQL | undefined; needsSkuJoin: boolean } {
  const conditions: SQL[] = [
    eq(salesForecastMonthly.versionId, versionId),
    ne(salesForecastMonthly.platform, 'ALL'),
    isNotNull(salesForecastMonthly.manualDailyAvg),
  ];
  let needsSkuJoin = false;

  if (filters?.platforms?.length) {
    conditions.push(inArray(salesForecastMonthly.platform, filters.platforms));
  }
  if (filters?.salesRegions?.length) {
    conditions.push(inArray(salesForecastMonthly.salesRegion, filters.salesRegions));
  }
  if (filters?.profileSegment) {
    conditions.push(eq(salesForecastMonthly.profileSegment, filters.profileSegment));
  }
  if (filters?.monthLabels?.length) {
    const monthTuples = filters.monthLabels
      .map((label) => parseForecastMonth(label))
      .filter((parsed): parsed is { year: number; month: number } => parsed != null);
    if (monthTuples.length) {
      conditions.push(
        or(
          ...monthTuples.map((parsed) =>
            and(
              eq(salesForecastMonthly.forecastYear, parsed.year),
              eq(salesForecastMonthly.month, parsed.month),
            ),
          ),
        ),
      );
    }
  }
  if (filters?.skuCode) {
    needsSkuJoin = true;
    const query = parseForecastSkuQuery(filters.skuCode);
    if (query.kind === 'fuzzy') {
      conditions.push(ilike(skus.code, `%${query.token}%`));
    } else if (query.kind === 'exact') {
      conditions.push(inArray(sql`upper(${skus.code})`, query.codes));
    }
  }
  if (filters?.projectGroups?.length) {
    needsSkuJoin = true;
    conditions.push(inArray(skus.projectGroup, filters.projectGroups));
  }

  return { where: and(...conditions), needsSkuJoin };
}

/** 清空草稿版本内分平台 manual_daily_avg（preview 仅统计，commit 执行 UPDATE） */
export async function clearForecastVersionCalibrations(input: {
  versionId: string;
  commit: boolean;
  filters?: CalibrationClearFilters;
}): Promise<ForecastCalibrationClearResult> {
  await assertVersionIsDraft(input.versionId);

  const normalizedFilters = normalizeCalibrationClearFilters(input.filters);
  const { where, needsSkuJoin } = buildCalibrationClearConditions(input.versionId, normalizedFilters);

  const countFrom = needsSkuJoin
    ? db
        .select({ count: sql<number>`count(*)::int` })
        .from(salesForecastMonthly)
        .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    : db.select({ count: sql<number>`count(*)::int` }).from(salesForecastMonthly);
  const [countRow] = await countFrom.where(where);
  const rowsWithManual = countRow?.count ?? 0;

  const sampleRows =
    rowsWithManual > 0
      ? await db
          .select({
            skuCode: skus.code,
            platform: salesForecastMonthly.platform,
            forecastYear: salesForecastMonthly.forecastYear,
            month: salesForecastMonthly.month,
            manualDailyAvg: salesForecastMonthly.manualDailyAvg,
          })
          .from(salesForecastMonthly)
          .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
          .where(where)
          .orderBy(skus.code, salesForecastMonthly.platform, salesForecastMonthly.forecastYear, salesForecastMonthly.month)
          .limit(SAMPLE_LIMIT)
      : [];

  const samples: ForecastCalibrationClearSample[] = sampleRows.map((row) => ({
    sku: row.skuCode,
    platform: normalizeSalesPlatform(row.platform),
    month: formatForecastMonth(row.forecastYear, row.month),
    manualDailyAvg: roundDaily(Number(row.manualDailyAvg)),
  }));

  if (!input.commit) {
    return {
      versionId: input.versionId,
      rowsWithManual,
      samples,
    };
  }

  if (rowsWithManual === 0) {
    return {
      versionId: input.versionId,
      rowsWithManual: 0,
      cleared: 0,
      samples: [],
    };
  }

  const now = new Date();
  const clearPatch = {
    manualDailyAvg: null,
    adjustReason: null,
    updatedAt: now,
  };
  if (needsSkuJoin) {
    const idSubquery = db
      .select({ id: salesForecastMonthly.id })
      .from(salesForecastMonthly)
      .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
      .where(where!);
    await db.update(salesForecastMonthly).set(clearPatch).where(inArray(salesForecastMonthly.id, idSubquery));
  } else {
    await db.update(salesForecastMonthly).set(clearPatch).where(where!);
  }

  return {
    versionId: input.versionId,
    rowsWithManual,
    cleared: rowsWithManual,
    samples,
  };
}
