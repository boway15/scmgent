/**
 * 预测 horizon 列表导出：宽表（未来矩阵）与明细表（明细视图）。
 * 字段与前端 ForecastHorizonPanel 列表列对齐。
 */
import { formatForecastChannelLabel } from './forecast-channel-view.js';
import { buildCsv, excelKeepYmText } from './csv-export.js';
import { formatAllCatV41TierLabel, ALLCAT_V41_MODEL } from './forecast-allcat-v41.js';
import {
  currentMonthActualIdentityKey,
  detailActualDailyForMonth,
  loadClosedMonthActualByIdentity,
} from './forecast-detail-actual-daily.js';
import {
  buildHistoryMonthLabels,
  listForecastHorizon,
  type ForecastHorizonCell,
  type ForecastHorizonMonth,
  type ForecastHorizonRow,
} from './forecast-horizon.js';
import type { ProjectGroupScope } from './data-scope.js';
import { shanghaiCalendarParts } from './planning-calendar.js';
import {
  buildCalibrationWorkbook,
  FORECAST_CALIBRATION_XLSX_TYPE,
  type CalibrationColumnKind,
} from './forecast-calibration-workbook.js';

export const FORECAST_HORIZON_EXPORT_MAX_SKUS = 20_000;
/** 校准表对照列：不含当月，从上月起回溯的完整月数 */
export const CALIBRATION_HISTORY_MONTH_COUNT = 6;
/** 接在 YYYY-MM 后面，导入据此跳过，不当作校准月 */
export const CALIBRATION_HISTORY_HEADER_SUFFIX = '历史日均';
const PAGE_SIZE = 100;
const CALIBRATION_HISTORY_IDENTITY_CHUNK = 200;

export type ForecastHorizonExportMode = 'wide' | 'detail' | 'calibration';

const LIFECYCLE_LABEL: Record<string, string> = {
  mature: '成熟',
  growth: '增长',
  decline: '下滑',
  new: '新品',
  intermittent: '间歇',
  stockout_suspected: '疑似断货',
};

const CONFIDENCE_LABEL: Record<string, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

function formatSalesRegion(value?: string | null): string {
  const code = value?.trim();
  if (!code || code === 'ALL') return '全部';
  return code;
}

function formatLifecycle(value?: string | null): string {
  if (!value) return '';
  return LIFECYCLE_LABEL[value] ?? value;
}

function formatConfidence(value?: string | null): string {
  if (!value) return '';
  return CONFIDENCE_LABEL[value] ?? value;
}

function formatTierLabel(segment?: string | null): string {
  if (!segment?.trim()) return '';
  return formatAllCatV41TierLabel(segment);
}

function formatDaily(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  return value.toFixed(2);
}

/** 上海业务月的过去 N 个完整月，从早到晚。 */
export function calibrationHistoryLabels(
  asOf = new Date(),
  monthCount = CALIBRATION_HISTORY_MONTH_COUNT,
): ForecastHorizonMonth[] {
  const { year, month } = shanghaiCalendarParts(asOf);
  const utcAsOf = new Date(Date.UTC(year, month - 1, 15));
  return buildHistoryMonthLabels(monthCount, utcAsOf);
}

export function calibrationHistoryColumnHeader(monthLabel: string): string {
  return `${monthLabel}${CALIBRATION_HISTORY_HEADER_SUFFIX}`;
}

function formatPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  return `${Math.round(value * 100)}%`;
}

function cellEffective(cell: Pick<ForecastHorizonCell, 'effectiveDailyAvg' | 'manualDailyAvg' | 'forecastDailyAvg'>): number {
  if (cell.effectiveDailyAvg != null && Number.isFinite(cell.effectiveDailyAvg)) {
    return cell.effectiveDailyAvg;
  }
  return cell.manualDailyAvg != null ? cell.manualDailyAvg : cell.forecastDailyAvg;
}

function isV41Cell(cell: ForecastHorizonCell): boolean {
  return cell.forecastModel === ALLCAT_V41_MODEL || cell.allCatV41Factors != null;
}

export function usesV41DetailColumns(items: ForecastHorizonRow[]): boolean {
  return items.some((row) => row.months.some((cell) => isV41Cell(cell)));
}

export type HorizonExportDataset = {
  horizon: Array<{ monthLabel: string }>;
  historyHorizon: Array<{ monthLabel: string }>;
  items: ForecastHorizonRow[];
};

/** 宽表：SKU / 平台 / 生命周期 / 分层 + 各月生效日均 */
export function buildForecastHorizonWideCsv(dataset: HorizonExportDataset): {
  csv: string;
  rowCount: number;
} {
  const monthLabels = dataset.horizon.map((h) => h.monthLabel);
  const headers = ['SKU', 'SKU名称', '区域', '平台', '生命周期', '分层', ...monthLabels.map(excelKeepYmText)];
  const rows = dataset.items.map((row) => {
    const byLabel = new Map(row.months.map((cell) => [cell.monthLabel, cell]));
    return [
      row.skuCode,
      row.skuName,
      formatSalesRegion(row.salesRegion),
      formatForecastChannelLabel(row.platform),
      formatLifecycle(row.lifecycle),
      formatTierLabel(row.profileSegment),
      ...monthLabels.map((label) => {
        const cell = byLabel.get(label);
        return cell ? formatDaily(cellEffective(cell)) : '';
      }),
    ];
  });
  return { csv: buildCsv(headers, rows), rowCount: rows.length };
}

/** 明细表：仅预测月逐行；已过月写该月实际日均，当前月写本月累计，未来月为空 */
export function buildForecastHorizonDetailCsv(dataset: HorizonExportDataset): {
  csv: string;
  rowCount: number;
} {
  const useV41 = usesV41DetailColumns(dataset.items);
  const factorHeaders = useV41
    ? ['T层', 'd6', '趋势比', '季节朴素']
    : ['w近', '近端', '结构', '增长', '季节系数', '趋势系数', '品类综合'];

  const headers = [
    'SKU',
    '区域',
    '品类',
    '平台',
    '绝对月',
    '生命周期',
    '置信度',
    '基线日均',
    ...factorHeaders,
    '生效日均',
    '系统预测',
    '校准值',
    '实际日均',
    '调整原因',
  ];

  const rows: Array<Array<string | number | null | undefined>> = [];

  for (const row of dataset.items) {
    for (const cell of row.months) {
      rows.push(buildFutureDetailRow(row, cell, useV41));
    }
  }

  return { csv: buildCsv(headers, rows), rowCount: rows.length };
}

function buildFutureDetailRow(
  row: ForecastHorizonRow,
  cell: ForecastHorizonCell,
  useV41: boolean,
): Array<string | number | null | undefined> {
  const factorCols = useV41
    ? [
        cell.allCatV41Factors?.tier ?? '',
        formatDaily(cell.allCatV41Factors?.d6),
        formatDaily(cell.allCatV41Factors?.trendRatio),
        formatDaily(cell.allCatV41Factors?.seasonalDaily),
      ]
    : [
        cell.horizonFactors ? formatPct(cell.horizonFactors.wNear) : '',
        formatDaily(cell.horizonFactors?.nearLevel),
        formatDaily(cell.horizonFactors?.structuralLevel),
        formatDaily(cell.horizonFactors?.growthFactor),
        formatDaily(cell.seasonalityFactor),
        formatDaily(cell.trendFactor),
        formatDaily(cell.categoryCombinedFactor),
      ];

  return [
    row.skuCode,
    formatSalesRegion(row.salesRegion),
    row.category ?? '',
    formatForecastChannelLabel(row.platform),
    excelKeepYmText(cell.monthLabel),
    formatLifecycle(cell.lifecycle ?? row.lifecycle),
    formatConfidence(cell.confidenceLevel),
    formatDaily(cell.baselineDailyAvg),
    ...factorCols,
    formatDaily(cellEffective(cell)),
    formatDaily(cell.forecastDailyAvg),
    cell.manualDailyAvg != null ? formatDaily(cell.manualDailyAvg) : '',
    formatDaily(
      detailActualDailyForMonth({
        monthLabel: cell.monthLabel,
        currentMonthActualDailyAvg: row.currentMonthActualDailyAvg,
        closedMonthActualDailyAvg: row.closedMonthActualDailyAvg?.[cell.monthLabel],
      }),
    ),
    cell.adjustReason?.trim() ?? '',
  ];
}

function isCalibrationLeaf(row: ForecastHorizonRow): boolean {
  return row.platform !== 'ALL' && Boolean(row.salesRegion) && row.salesRegion !== 'ALL';
}

/**
 * 校准表对照用的过去完整月日均。
 * 口径与明细「实际日均」相同：SKU × 平台 × 销售区域，日销按行上区域汇总后除以该月天数。
 */
export async function attachCalibrationHistory(
  dataset: HorizonExportDataset,
  asOf = new Date(),
): Promise<HorizonExportDataset> {
  const historyHorizon = calibrationHistoryLabels(asOf);
  const monthLabels = historyHorizon.map((column) => column.monthLabel);
  const leaves = dataset.items.filter(isCalibrationLeaf);
  const values = new Map<string, Record<string, number | null>>();

  for (let offset = 0; offset < leaves.length; offset += CALIBRATION_HISTORY_IDENTITY_CHUNK) {
    const part = await loadClosedMonthActualByIdentity({
      identities: leaves.slice(offset, offset + CALIBRATION_HISTORY_IDENTITY_CHUNK).map((row) => ({
        skuId: row.skuId,
        platform: row.platform,
        salesRegion: row.salesRegion,
      })),
      monthLabels,
      asOf,
    });
    for (const [key, byMonth] of part) values.set(key, byMonth);
  }

  return {
    ...dataset,
    historyHorizon,
    items: dataset.items.map((row) => {
      const byMonth = values.get(currentMonthActualIdentityKey(row));
      if (!byMonth) return row;
      return {
        ...row,
        historyMonths: historyHorizon.flatMap((column) => {
          const actualDailyAvg = byMonth[column.monthLabel];
          if (actualDailyAvg == null || !Number.isFinite(actualDailyAvg)) return [];
          return [
            {
              forecastYear: column.forecastYear,
              month: column.month,
              monthLabel: column.monthLabel,
              qtySold: 0,
              actualDailyAvg,
            },
          ];
        }),
      };
    }),
  };
}

function dailyNumber(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

/** 运营校准表：预测月在前（暖橙，填写），历史日均在后（灰底，对照）。仅分平台、分区域行。 */
export function buildForecastCalibrationSheet(dataset: HorizonExportDataset): {
  buffer: Buffer;
  rowCount: number;
} {
  const items = dataset.items.filter(isCalibrationLeaf);
  const monthLabels = dataset.horizon.map((column) => column.monthLabel);
  const historyLabels = dataset.historyHorizon.map((column) => column.monthLabel);
  const columns: Array<{ header: string; kind: CalibrationColumnKind }> = [
    { header: 'SKU', kind: 'identity' },
    { header: 'SKU名称', kind: 'identity' },
    { header: '区域', kind: 'identity' },
    { header: '平台', kind: 'identity' },
    { header: '生命周期', kind: 'identity' },
    { header: '分层', kind: 'identity' },
    ...monthLabels.map((header) => ({ header, kind: 'forecast' as const })),
    ...historyLabels.map((label) => ({
      header: calibrationHistoryColumnHeader(label),
      kind: 'history' as const,
    })),
  ];
  const rows = items.map((row) => {
    const byLabel = new Map(row.months.map((cell) => [cell.monthLabel, cell]));
    const historyByLabel = new Map(row.historyMonths.map((cell) => [cell.monthLabel, cell]));
    return [
      row.skuCode,
      row.skuName,
      formatSalesRegion(row.salesRegion),
      formatForecastChannelLabel(row.platform),
      formatLifecycle(row.lifecycle),
      formatTierLabel(row.profileSegment),
      ...monthLabels.map((label) => dailyNumber(byLabel.has(label) ? cellEffective(byLabel.get(label)!) : null)),
      ...historyLabels.map((label) => dailyNumber(historyByLabel.get(label)?.actualDailyAvg)),
    ];
  });
  return buildCalibrationWorkbook({ columns, rows });
}

export async function loadForecastHorizonExportDataset(input: {
  versionId: string;
  station?: string;
  platform?: string;
  platforms?: string[];
  channelView?: string;
  salesRegion?: string;
  salesRegions?: string[];
  splitByRegion?: boolean;
  skuCode?: string;
  projectGroup?: string;
  projectGroups?: string[];
  profileSegment?: string;
  pendingCalibration?: boolean;
  monthCount?: number;
  historyMonthCount?: number;
  includeCurrentMonthActual?: boolean;
  maxSkus?: number;
  projectGroupScope?: ProjectGroupScope;
}): Promise<HorizonExportDataset> {
  const maxSkus = Math.min(
    Math.max(1, input.maxSkus ?? FORECAST_HORIZON_EXPORT_MAX_SKUS),
    FORECAST_HORIZON_EXPORT_MAX_SKUS,
  );
  const items: ForecastHorizonRow[] = [];
  let horizon: HorizonExportDataset['horizon'] = [];
  let historyHorizon: HorizonExportDataset['historyHorizon'] = [];
  let page = 1;
  let total = Infinity;

  while (items.length < maxSkus && items.length < total) {
    const result = await listForecastHorizon({
      versionId: input.versionId,
      station: input.station,
      platform: input.platform,
      platforms: input.platforms,
      channelView: input.channelView,
      salesRegion: input.salesRegion,
      salesRegions: input.salesRegions,
      splitByRegion: input.splitByRegion,
      skuCode: input.skuCode,
      projectGroup: input.projectGroup,
      projectGroups: input.projectGroups,
      profileSegment: input.profileSegment,
      pendingCalibration: input.pendingCalibration,
      page,
      pageSize: PAGE_SIZE,
      monthCount: input.monthCount,
      historyMonthCount: input.historyMonthCount,
      includeCurrentMonthActual: input.includeCurrentMonthActual,
      projectGroupScope: input.projectGroupScope,
    });
    total = result.total;
    if (page === 1) {
      horizon = result.horizon;
      historyHorizon = result.historyHorizon;
    }
    if (!result.items.length) break;
    const remaining = maxSkus - items.length;
    items.push(...result.items.slice(0, remaining));
    if (result.items.length < PAGE_SIZE) break;
    page += 1;
  }

  return { horizon, historyHorizon, items };
}

export async function buildForecastHorizonExportCsv(input: {
  mode: ForecastHorizonExportMode;
  versionId: string;
  station?: string;
  platform?: string;
  platforms?: string[];
  channelView?: string;
  salesRegion?: string;
  salesRegions?: string[];
  splitByRegion?: boolean;
  skuCode?: string;
  projectGroup?: string;
  projectGroups?: string[];
  profileSegment?: string;
  pendingCalibration?: boolean;
  monthCount?: number;
  historyMonthCount?: number;
  projectGroupScope?: ProjectGroupScope;
}): Promise<{
  content: string | Buffer;
  contentType: string;
  extension: 'csv' | 'xlsx';
  rowCount: number;
  skuCount: number;
}> {
  // 宽表 / 明细 / 校准表都不走平台月表历史。校准表的过去 6 个月按区域日销另附。
  const historyMonthCount =
    input.mode === 'wide' || input.mode === 'calibration' || input.mode === 'detail'
      ? 0
      : (input.historyMonthCount ?? input.monthCount ?? 6);
  const monthCount = input.monthCount ?? 6;

  const loaded = await loadForecastHorizonExportDataset({
    ...input,
    monthCount,
    historyMonthCount,
    includeCurrentMonthActual: input.mode === 'detail',
  });
  const dataset = input.mode === 'calibration' ? await attachCalibrationHistory(loaded) : loaded;

  if (input.mode === 'calibration') {
    const sheet = buildForecastCalibrationSheet(dataset);
    return {
      content: sheet.buffer,
      contentType: FORECAST_CALIBRATION_XLSX_TYPE,
      extension: 'xlsx',
      rowCount: sheet.rowCount,
      skuCount: dataset.items.length,
    };
  }

  const built =
    input.mode === 'wide' ? buildForecastHorizonWideCsv(dataset) : buildForecastHorizonDetailCsv(dataset);

  return {
    content: built.csv,
    contentType: 'text/csv; charset=utf-8',
    extension: 'csv',
    rowCount: built.rowCount,
    skuCount: dataset.items.length,
  };
}
