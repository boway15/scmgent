import { and, desc, eq, ilike, inArray, sql, type SQL } from 'drizzle-orm';
import {
  db,
  demandPlanVersions,
  demandPlanWeekly,
  inventoryRecords,
  safetyStockConfig,
  skus,
  warehouses,
} from '@scm/db';
import type { ProjectGroupScope } from './data-scope.js';
import { resolveLogicalProjectGroupCategoryFilter, resolveScopedProjectGroups, skuProjectGroupCondition } from './data-scope.js';
import { buildEffectiveForecastExportCsv } from './effective-forecast-list.js';
import { buildCsv } from './csv-export.js';
import {
  buildForecastCalibrationSheet,
  buildForecastHorizonExportCsv,
  type ForecastHorizonExportMode,
} from './forecast-horizon-export.js';
import { FORECAST_CALIBRATION_XLSX_TYPE } from './forecast-calibration-workbook.js';
import {
  buildForecastAccuracyExportCsv,
  buildForecastAccuracySkuExportCsv,
} from './forecast-accuracy.js';
import {
  buildDemandPlanHorizonExportCsv,
  loadDemandPlanHorizonExportDataset,
  type DemandPlanHorizonExportMode,
} from './demand-plan-horizon-export.js';
import { buildDemandPlanAccuracyExportCsv } from './demand-plan-accuracy-export.js';
import { buildDemandPlanPeriodColumns } from './demand-plan-periods.js';
import {
  demandPlanStoredRowMetaBySku,
  filterSkusByProfileSegment,
  sortDemandPlanSkus,
  type DemandPlanSkuRef,
} from './demand-plan-enrich.js';
import { loadPublishedForecastSkuMetaBySkuIds } from './forecast-published-resolve.js';
import { productScopeSql, type ProductScope } from './planning-accessory-filter.js';
import { resolveProjectGroupFilters } from './sku-category.js';
import { parseForecastSkuQuery } from './forecast-sku-query.js';
import { buildInventoryQueryExportRows } from './inventory-query-service.js';
import { buildProcurementOpsExportRows } from './procurement-ops-service.js';
import { buildInventoryOverviewExportItems } from './inventory-overview-service.js';
import { getViewColumnIds, resolveOverviewColumnIds } from './inventory-overview-views.js';
import { getOverviewCellValue } from './inventory-overview-cell-value.js';
import { INVENTORY_OVERVIEW_COLUMN_BY_ID } from './inventory-turnover-snapshot.js';
import {
  buildSupplyLotSummaryExportCsv,
  parseSupplyLotSummaryGroupBy,
} from './inventory-supply-lot-summary.js';
import { buildSupplyLotsExportCsv } from './inventory-supply-lot-sync.js';
import {
  buildInventoryDataIssueExportCsv,
  listInventoryDataIssueRowsForExport,
} from './inventory-data-issue-list.js';
import { getLatestInProductionQty } from './inventory-snapshot.js';
import { resolveInventoryPosition } from './inventory-position.js';
import { normalizeReplenishLight } from './replenish-light.js';
import type { DownloadJobRow } from './download-jobs.js';
import {
  listInventorySalesCubeRows,
  type InventorySalesCubeQueryFilters,
} from './inventory-sales-cube.js';
import { cubeWarehouseLabel } from './warehouse-zone.js';
import {
  buildProductMasterSkuExportCsv,
  listProductMasterSkuExportRows,
  type ProductMasterSkuExportFilters,
} from './product-master-sku-export.js';

export type DownloadExportResult = {
  content: string | Buffer;
  contentType: string;
  fileName: string;
  rowCount?: number;
};

type Exporter = (
  params: Record<string, unknown>,
  job: DownloadJobRow,
) => Promise<DownloadExportResult>;

const CSV_TYPE = 'text/csv; charset=utf-8';

function asStringList(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((g): g is string => typeof g === 'string' && !!g.trim()).map((g) => g.trim())
    : [];
}

function asScope(raw: unknown): ProjectGroupScope {
  return asFullProjectGroupScope(raw);
}

/** 还原下载任务里序列化的项目组范围（含 categoryKeys） */
function asFullProjectGroupScope(raw: unknown): ProjectGroupScope {
  if (raw && typeof raw === 'object' && (raw as { mode?: string }).mode === 'restricted') {
    const obj = raw as Record<string, unknown>;
    const groups = asStringList(obj.groups);
    const categoryKeys = asStringList(obj.categoryKeys);
    const projectGroupKeys = asStringList(obj.projectGroupKeys);
    const sourceKeys = asStringList(obj.sourceKeys);
    return {
      mode: 'restricted',
      groups,
      categoryKeys,
      projectGroupKeys: projectGroupKeys.length ? projectGroupKeys : groups,
      sourceKeys: sourceKeys.length ? sourceKeys : categoryKeys,
    };
  }
  return { mode: 'all' };
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function strList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim());
  return out.length ? out : undefined;
}

async function listDemandPlanWeeklySkuRefs(input: {
  versionId: string;
  skuCode?: string;
  skuScopeCond?: SQL;
  projectGroups?: string[];
  productScope?: ProductScope;
}): Promise<DemandPlanSkuRef[]> {
  const filters: SQL[] = [
    eq(demandPlanWeekly.versionId, input.versionId),
    productScopeSql(input.productScope ?? 'goods'),
  ];
  if (input.skuScopeCond) filters.push(input.skuScopeCond);
  const skuQuery = parseForecastSkuQuery(input.skuCode);
  if (skuQuery.kind === 'fuzzy') filters.push(ilike(skus.code, `%${skuQuery.token}%`));
  else if (skuQuery.kind === 'exact') filters.push(inArray(sql`upper(${skus.code})`, skuQuery.codes));
  const projectGroupFilters = resolveProjectGroupFilters({ projectGroups: input.projectGroups });
  if (projectGroupFilters.length) {
    filters.push(inArray(skus.projectGroup, projectGroupFilters));
  }
  return db
    .select({
      skuId: demandPlanWeekly.skuId,
      skuCode: skus.code,
      skuName: skus.name,
    })
    .from(demandPlanWeekly)
    .innerJoin(skus, eq(skus.id, demandPlanWeekly.skuId))
    .where(and(...filters))
    .groupBy(demandPlanWeekly.skuId, skus.code, skus.name);
}

async function loadWeeklyRowsForExport(versionId: string, skuIds: string[]) {
  if (!skuIds.length) return [];
  return db
    .select({
      id: demandPlanWeekly.id,
      skuId: demandPlanWeekly.skuId,
      skuCode: skus.code,
      warehouseCode: demandPlanWeekly.warehouseCode,
      period: demandPlanWeekly.period,
      systemDailyAvg: demandPlanWeekly.systemDailyAvg,
      manualDailyAvg: demandPlanWeekly.manualDailyAvg,
      adjustReason: demandPlanWeekly.adjustReason,
      unconstrainedRecentDaily: demandPlanWeekly.unconstrainedRecentDaily,
      championForecastDaily: demandPlanWeekly.championForecastDaily,
      source: demandPlanWeekly.source,
      blendMeta: demandPlanWeekly.blendMeta,
    })
    .from(demandPlanWeekly)
    .innerJoin(skus, eq(skus.id, demandPlanWeekly.skuId))
    .where(and(eq(demandPlanWeekly.versionId, versionId), inArray(demandPlanWeekly.skuId, skuIds)))
    .orderBy(skus.code, demandPlanWeekly.period);
}

async function loadDemandPlanStoredRowMetaForSkus(versionId: string, skuIds: string[]) {
  if (!skuIds.length) return demandPlanStoredRowMetaBySku([]);
  const rows = await db
    .select({
      skuId: demandPlanWeekly.skuId,
      blendMeta: demandPlanWeekly.blendMeta,
    })
    .from(demandPlanWeekly)
    .where(and(eq(demandPlanWeekly.versionId, versionId), inArray(demandPlanWeekly.skuId, skuIds)))
    .orderBy(demandPlanWeekly.skuId, demandPlanWeekly.period);
  return demandPlanStoredRowMetaBySku(rows);
}

/** 存销分析导出与列表共用同一套筛选，含账号项目组数据范围。 */
export function buildInventorySalesAnalyticsExportFilters(
  params: Record<string, unknown>,
): InventorySalesCubeQueryFilters {
  const asList = (v: unknown): string[] | undefined => {
    if (Array.isArray(v)) {
      const next = v.map((item) => String(item).trim()).filter(Boolean);
      return next.length ? next : undefined;
    }
    const single = str(v);
    if (!single) return undefined;
    const next = single
      .split(/[,，;；]/)
      .map((part) => part.trim())
      .filter(Boolean);
    return next.length ? next : undefined;
  };
  return {
    q: str(params.q),
    warehouseCodes: asList(params.warehouseCodes) ?? asList(params.warehouseCode),
    projectGroups: asList(params.projectGroups) ?? asList(params.projectGroup),
    lifecycles: asList(params.lifecycles) ?? asList(params.lifecycle),
    primaryRisk: str(params.primaryRisk),
    productScope: str(params.productScope),
    salesCountry: str(params.salesCountry),
    fulfillmentRegion: str(params.fulfillmentRegion),
    coverBand: str(params.coverBand),
    includeIdle: params.includeIdle === true || params.includeIdle === '1' || params.includeIdle === 'true',
    projectGroupScope: asScope(params.projectGroupScope),
  };
}

const exporters: Record<string, Exporter> = {
  async effective_forecast(params) {
    const grain = str(params.grain) === 'leaf' ? 'leaf' : 'network';
    const scope = asFullProjectGroupScope(params.projectGroupScope);
    const scoped = resolveScopedProjectGroups({
      scope,
      projectGroups: strList(params.projectGroups),
    });
    const built = await buildEffectiveForecastExportCsv({
      grain,
      q: str(params.q),
      versionNo: str(params.versionNo),
      region: str(params.region),
      platform: str(params.platform),
      productScope: str(params.productScope) === 'accessory' ? 'accessory' : 'goods',
      scopeCondition: scoped.empty ? sql`false` : scoped.condition,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      content: built.csv,
      contentType: CSV_TYPE,
      fileName: `effective-forecast-${grain}-${stamp}.csv`,
      rowCount: built.rowCount,
    };
  },

  async sales_forecast_horizon(params) {
    const mode = (str(params.mode) as ForecastHorizonExportMode) || 'wide';
    const versionId = str(params.versionId);
    if (!versionId) throw new Error('versionId is required');
    const scopeEmpty = params.scopeEmpty === true;
    const built = scopeEmpty
      ? mode === 'calibration'
        ? {
            content: buildForecastCalibrationSheet({ horizon: [], historyHorizon: [], items: [] }).buffer,
            contentType: FORECAST_CALIBRATION_XLSX_TYPE,
            extension: 'xlsx' as const,
            rowCount: 0,
            skuCount: 0,
          }
        : {
            content: '',
            contentType: CSV_TYPE,
            extension: 'csv' as const,
            rowCount: 0,
            skuCount: 0,
          }
      : await buildForecastHorizonExportCsv({
          mode,
          versionId,
          station: str(params.station),
          platform: str(params.platform),
          platforms: strList(params.platforms),
          channelView: str(params.channelView),
          salesRegion: str(params.salesRegion),
          salesRegions: strList(params.salesRegions),
          splitByRegion: params.splitByRegion === true,
          skuCode: str(params.skuCode),
          projectGroups: strList(params.projectGroups),
          profileSegment: str(params.profileSegment),
          pendingCalibration: params.pendingCalibration === true || undefined,
          monthCount: typeof params.monthCount === 'number' ? params.monthCount : undefined,
          historyMonthCount:
            mode === 'calibration'
              ? 0
              : typeof params.historyMonthCount === 'number'
                ? params.historyMonthCount
                : undefined,
          projectGroupScope: asScope(params.projectGroupScope),
        });
    const stamp = new Date().toISOString().slice(0, 10);
    const safeName = String(params.versionNo ?? versionId)
      .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
      .slice(0, 48);
    const suffix = mode === 'detail' ? 'detail' : mode === 'calibration' ? 'calibration' : 'wide';
    return {
      content: built.content,
      contentType: built.contentType,
      fileName: `forecast-horizon-${suffix}-${safeName}-${stamp}.${built.extension}`,
      rowCount: built.rowCount,
    };
  },

  async sales_forecast_accuracy(params) {
    const versionId = str(params.versionId);
    if (!versionId) throw new Error('versionId is required');
    const scopeEmpty = params.scopeEmpty === true;
    const groupBy = str(params.groupBy);
    const rowKind = str(params.rowKind) === 'miss' ? 'miss' : 'predicted';
    const base = {
      versionId,
      year: typeof params.year === 'number' ? params.year : undefined,
      month: typeof params.month === 'number' ? params.month : undefined,
      station: str(params.station),
      platform: str(params.platform),
      rowKind: rowKind as 'miss' | 'predicted',
      projectGroupScope: asScope(params.projectGroupScope),
    };
    const { csv, rowCount } = scopeEmpty
      ? { csv: '', rowCount: 0 }
      : groupBy === 'sku'
        ? await buildForecastAccuracySkuExportCsv(base)
        : await buildForecastAccuracyExportCsv(base);
    const stamp = new Date().toISOString().slice(0, 10);
    const safeName = String(params.versionNo ?? versionId)
      .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
      .slice(0, 48);
    const suffix =
      groupBy === 'sku'
        ? rowKind === 'miss'
          ? 'miss-sku-summary'
          : 'sku-summary'
        : rowKind === 'miss'
          ? 'miss'
          : 'detail';
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `forecast-accuracy-${suffix}-${safeName}-${stamp}.csv`,
      rowCount,
    };
  },

  async demand_plan_horizon(params) {
    const versionId = str(params.versionId);
    if (!versionId) throw new Error('versionId is required');
    const [version] = await db
      .select()
      .from(demandPlanVersions)
      .where(eq(demandPlanVersions.id, versionId))
      .limit(1);
    if (!version?.startWeek) throw new Error('仅周粒度需求计划支持矩阵导出');
    const mode = (str(params.mode) as DemandPlanHorizonExportMode) || 'wide';
    const scope = asScope(params.projectGroupScope);
    const skuScopeCond = skuProjectGroupCondition(scope);
    const periods = buildDemandPlanPeriodColumns(version);
    const dataset = await loadDemandPlanHorizonExportDataset({
      versionId,
      skuCode: str(params.skuCode),
      channelView: str(params.channelView),
      platforms: strList(params.platforms),
      profileSegment: str(params.profileSegment),
      projectGroups: strList(params.projectGroups),
      productScope: (str(params.productScope) as ProductScope) || 'goods',
      skuScopeCond,
      periods,
      listWeeklySkuRefs: listDemandPlanWeeklySkuRefs,
      listWeeklyRows: ({ versionId: vid, skuIds }) => loadWeeklyRowsForExport(vid, skuIds),
      listStoredRowMeta: ({ versionId: vid, skuIds }) =>
        loadDemandPlanStoredRowMetaForSkus(vid, skuIds),
    });
    const built = buildDemandPlanHorizonExportCsv(mode, dataset);
    if (mode === 'calibration' && built.rowCount === 0) {
      throw new Error('当前筛选下无分平台计划行，请调整筛选或确认已生成计划');
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const safeName = version.versionNo.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 48);
    const suffix = mode === 'detail' ? 'detail' : mode === 'calibration' ? 'calibration' : 'wide';
    return {
      content: built.csv,
      contentType: CSV_TYPE,
      fileName: `demand-plan-horizon-${suffix}-${safeName}-${stamp}.csv`,
      rowCount: built.rowCount,
    };
  },

  async demand_plan_accuracy(params) {
    const versionId = str(params.versionId);
    if (!versionId) throw new Error('versionId is required');
    const [version] = await db
      .select()
      .from(demandPlanVersions)
      .where(eq(demandPlanVersions.id, versionId))
      .limit(1);
    if (!version?.startWeek) throw new Error('仅周粒度需求计划支持准确度导出');
    const scope = asScope(params.projectGroupScope);
    const skuScopeCond = skuProjectGroupCondition(scope);
    const allSkus = await listDemandPlanWeeklySkuRefs({
      versionId,
      skuCode: str(params.skuCode),
      skuScopeCond,
      projectGroups: strList(params.projectGroups),
      productScope: (str(params.productScope) as ProductScope) || 'goods',
    });
    const skuIdsAll = allSkus.map((row) => row.skuId);
    const [metaBySku, storedMetaBySku] = await Promise.all([
      loadPublishedForecastSkuMetaBySkuIds(skuIdsAll),
      loadDemandPlanStoredRowMetaForSkus(versionId, skuIdsAll),
    ]);
    const filtered = filterSkusByProfileSegment(
      allSkus,
      metaBySku,
      str(params.profileSegment),
      storedMetaBySku,
    );
    const sorted = sortDemandPlanSkus(filtered, metaBySku, storedMetaBySku);
    const skuIds = sorted.map((row) => row.skuId);
    const skuCodeById = new Map(sorted.map((row) => [row.skuId, row.skuCode ?? '—']));
    const weeklyRows = skuIds.length
      ? await db
          .select({
            skuId: demandPlanWeekly.skuId,
            period: demandPlanWeekly.period,
            systemDailyAvg: demandPlanWeekly.systemDailyAvg,
            manualDailyAvg: demandPlanWeekly.manualDailyAvg,
          })
          .from(demandPlanWeekly)
          .where(and(eq(demandPlanWeekly.versionId, versionId), inArray(demandPlanWeekly.skuId, skuIds)))
          .orderBy(demandPlanWeekly.period)
      : [];
    const planRows = weeklyRows.map((row) => ({
      skuId: row.skuId,
      skuCode: skuCodeById.get(row.skuId) ?? '—',
      period: row.period,
      systemDailyAvg: String(row.systemDailyAvg),
      manualDailyAvg: row.manualDailyAvg != null ? String(row.manualDailyAvg) : null,
    }));
    const built = await buildDemandPlanAccuracyExportCsv({ planRows });
    const stamp = new Date().toISOString().slice(0, 10);
    const safeName = version.versionNo.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 48);
    return {
      content: built.csv,
      contentType: CSV_TYPE,
      fileName: `demand-plan-accuracy-${safeName}-${stamp}.csv`,
      rowCount: built.rowCount,
    };
  },

  async inventory_query(params) {
    const projectGroupScope = asScope(params.projectGroupScope);
    const logicalCodes = strList(params.projectGroups);
    const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
      scope: projectGroupScope,
      logicalCodes,
    });
    const exported = empty
      ? { headers: [] as string[], rows: [] as string[][], selectedSnapshotDate: null, syncedAt: null }
      : await buildInventoryQueryExportRows({
          q: str(params.q),
          category: str(params.category),
          salesCountry: str(params.salesCountry),
          lifecycle: str(params.lifecycle),
          snapshotDate: str(params.snapshotDate),
          productScope: (str(params.productScope) as 'goods' | 'accessory') || 'goods',
          columns: strList(params.columns),
          projectGroupScope,
          categoryKeys: categoryKeys.length ? categoryKeys : undefined,
        });
    const csv = buildCsv(exported.headers, exported.rows);
    const date = exported.selectedSnapshotDate ?? new Date().toISOString().slice(0, 10);
    const scope = (str(params.productScope) as string) || 'goods';
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `inventory-query-${date}-${scope}.csv`,
      rowCount: exported.rows.length,
    };
  },

  async inventory_procurement_ops(params) {
    const projectGroupScope = asScope(params.projectGroupScope);
    const logicalCodes = strList(params.projectGroups);
    const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
      scope: projectGroupScope,
      logicalCodes,
    });
    const exported = empty
      ? { headers: [] as string[], rows: [] as string[][], selectedSnapshotDate: null, syncedAt: null }
      : await buildProcurementOpsExportRows({
          q: str(params.q),
          category: str(params.category),
          salesCountry: str(params.salesCountry),
          lifecycle: str(params.lifecycle),
          snapshotDate: str(params.snapshotDate),
          productScope: (str(params.productScope) as 'goods' | 'accessory') || 'goods',
          columns: strList(params.columns),
          projectGroupScope,
          categoryKeys: categoryKeys.length ? categoryKeys : undefined,
        });
    const csv = buildCsv(exported.headers, exported.rows);
    const date = exported.selectedSnapshotDate ?? new Date().toISOString().slice(0, 10);
    const scope = (str(params.productScope) as string) || 'goods';
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `procurement-ops-${date}-${scope}.csv`,
      rowCount: exported.rows.length,
    };
  },

  async inventory_overview(params) {
    const projectGroupScope = asScope(params.projectGroupScope);
    const full = params.full === true;
    const filters = (params.filters as Record<string, unknown>) ?? {};
    const logicalCodes = strList(filters.projectGroups);
    const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
      scope: projectGroupScope,
      logicalCodes,
    });
    const columnIds = full
      ? getViewColumnIds('feishu_full')
      : resolveOverviewColumnIds({
          view: str(filters.view),
          columns: strList(filters.columns),
        }) ?? getViewColumnIds('replenish');
    const items = empty
      ? []
      : await buildInventoryOverviewExportItems(
          {
            ...(filters as object),
            categoryKeys: categoryKeys.length ? categoryKeys : undefined,
            projectGroupScope,
          } as Parameters<typeof buildInventoryOverviewExportItems>[0],
          { fullColumns: full },
        );
    const headers = columnIds.map((id) => INVENTORY_OVERVIEW_COLUMN_BY_ID.get(id)?.label ?? id);
    const rows = items.map((item) => columnIds.map((colId) => getOverviewCellValue(item, colId)));
    const csv = buildCsv(headers, rows);
    const date = new Date().toISOString().slice(0, 10);
    const scope = str(filters.productScope) || 'goods';
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `inventory-turnover-${date}-${scope}.csv`,
      rowCount: rows.length,
    };
  },

  async inventory_full(params) {
    const scope = asScope(params.projectGroupScope);
    const scopeCond = skuProjectGroupCondition(scope);
    const warehouseFilter = str(params.warehouse);
    const whList = warehouseFilter
      ? [{ code: warehouseFilter }]
      : await db
          .select({ code: warehouses.code })
          .from(warehouses)
          .where(eq(warehouses.isActive, true))
          .orderBy(warehouses.sortOrder);
    const skuWhere = scopeCond ? and(eq(skus.isActive, true), scopeCond) : eq(skus.isActive, true);
    const skuRows = await db
      .select({
        id: skus.id,
        code: skus.code,
        name: skus.name,
        replenishLight: skus.replenishLight,
      })
      .from(skus)
      .where(skuWhere)
      .orderBy(skus.code);
    const rows: Array<Array<string | number>> = [];
    for (const sku of skuRows) {
      const qtyInProduction = await getLatestInProductionQty(sku.id);
      for (const wh of whList) {
        const [record] = await db
          .select({
            qtyAvailable: inventoryRecords.qtyAvailable,
            qtyInTransit: inventoryRecords.qtyInTransit,
            qtyReserved: inventoryRecords.qtyReserved,
          })
          .from(inventoryRecords)
          .where(and(eq(inventoryRecords.skuId, sku.id), eq(inventoryRecords.warehouse, wh.code)))
          .orderBy(desc(inventoryRecords.recordedDate), desc(inventoryRecords.createdAt))
          .limit(1);
        const [cfg] = await db
          .select({ reorderPoint: safetyStockConfig.reorderPoint })
          .from(safetyStockConfig)
          .where(
            and(eq(safetyStockConfig.skuId, sku.id), eq(safetyStockConfig.warehouseCode, wh.code)),
          )
          .limit(1);
        const qtyAvailable = record?.qtyAvailable ?? 0;
        const qtyInTransit = record?.qtyInTransit ?? 0;
        const qtyReserved = record?.qtyReserved ?? 0;
        const localEffectiveQty = qtyAvailable + qtyInTransit;
        const position = await resolveInventoryPosition({
          skuId: sku.id,
          warehouseCode: wh.code,
        });
        rows.push([
          wh.code,
          sku.code,
          sku.name,
          normalizeReplenishLight(sku.replenishLight),
          qtyAvailable,
          qtyInTransit,
          qtyInProduction,
          qtyReserved,
          localEffectiveQty,
          position.effectiveQty,
          cfg?.reorderPoint ?? '',
        ]);
      }
    }
    const csv = buildCsv(
      [
        'warehouse',
        'sku_code',
        'sku_name',
        'replenish_light',
        'qty_available',
        'qty_in_transit',
        'sku_qty_in_production',
        'qty_reserved',
        'local_effective_qty',
        'effective_qty',
        'reorder_point',
      ],
      rows,
    );
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `inventory-${new Date().toISOString().slice(0, 10)}.csv`,
      rowCount: rows.length,
    };
  },

  async inventory_pools_summary(params) {
    if (params.empty === true) {
      const headers = ['SKU', 'SKU名称'] as const;
      return {
        content: buildCsv([...headers], []),
        contentType: CSV_TYPE,
        fileName: `inventory-pools-summary-${new Date().toISOString().slice(0, 10)}-goods.csv`,
        rowCount: 0,
      };
    }
    const filters = (params.filters as Record<string, unknown>) ?? {};
    const groupBy = parseSupplyLotSummaryGroupBy(str(params.groupBy));
    const csv = await buildSupplyLotSummaryExportCsv(
      filters as Parameters<typeof buildSupplyLotSummaryExportCsv>[0],
      groupBy,
    );
    const scope = str(filters.productScope) || 'goods';
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `inventory-pools-summary-${new Date().toISOString().slice(0, 10)}-${scope}.csv`,
    };
  },

  async inventory_pools(params) {
    if (params.empty === true) {
      const headers = ['SKU', 'SKU名称'] as const;
      return {
        content: buildCsv([...headers], []),
        contentType: CSV_TYPE,
        fileName: `inventory-pools-batches-all-${new Date().toISOString().slice(0, 10)}-goods.csv`,
        rowCount: 0,
      };
    }
    const filters = (params.filters as Record<string, unknown>) ?? {};
    const csv = await buildSupplyLotsExportCsv(
      filters as Parameters<typeof buildSupplyLotsExportCsv>[0],
    );
    const poolSuffix = str(filters.pool) ?? 'all';
    const scope = str(filters.productScope) || 'goods';
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `inventory-pools-batches-${poolSuffix}-${new Date().toISOString().slice(0, 10)}-${scope}.csv`,
    };
  },

  async inventory_data_issues(params) {
    const filters = (params.filters as Record<string, unknown>) ?? {};
    const { items, truncated } = await listInventoryDataIssueRowsForExport(
      filters as Parameters<typeof listInventoryDataIssueRowsForExport>[0],
    );
    const { headers, bodyRows } = buildInventoryDataIssueExportCsv(items);
    const csv = buildCsv(headers, bodyRows);
    const date = new Date().toISOString().slice(0, 10);
    const scope = str(filters.productScope) === 'accessory' ? 'accessory' : 'goods';
    const suffix = truncated ? '-truncated' : '';
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `inventory-data-issues-${date}-${scope}${suffix}.csv`,
      rowCount: bodyRows.length,
    };
  },

  async product_master_sku(params) {
    const filters = ((params.filters as ProductMasterSkuExportFilters) ?? {}) as ProductMasterSkuExportFilters;
    const rows = await listProductMasterSkuExportRows({
      filters,
      projectGroupScope: asFullProjectGroupScope(params.projectGroupScope),
    });
    const { csv, bodyRows } = buildProductMasterSkuExportCsv(rows);
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `product-master-sku-${new Date().toISOString().slice(0, 10)}.csv`,
      rowCount: bodyRows.length,
    };
  },

  async inventory_sales_analytics(params) {
    // 分页拉取全部行（pageSize 5000），避免 total > 首页条数时静默截断。
    const EXPORT_PAGE_SIZE = 5000;
    const baseFilters = buildInventorySalesAnalyticsExportFilters(params);
    const allItems: Awaited<ReturnType<typeof listInventorySalesCubeRows>>['items'][number][] = [];
    let page = 1;
    let total = 0;
    do {
      const listed = await listInventorySalesCubeRows({
        ...baseFilters,
        page,
        pageSize: EXPORT_PAGE_SIZE,
      });
      allItems.push(...listed.items);
      total = listed.total;
      if (listed.items.length < EXPORT_PAGE_SIZE) break;
      page += 1;
      // 安全上限：避免极端情况下死循环（理论 page 数 = ceil(total / 5000)）。
      if (page > 100000) break;
    } while (allItems.length < total);
    // 表头/展示与存销分析页主表一致
    const PRIMARY_RISK_LABEL: Record<string, string> = {
      stockout_risk: '缺货风险',
      slow_moving: '滞销',
      imbalance: '仓间失衡',
      unallocated: '未分配',
    };
    const fmtInt = (n: number | null | undefined) =>
      n == null || Number.isNaN(n) ? '—' : String(Math.round(n));
    const fmtNum = (n: number | null | undefined) => {
      if (n == null || Number.isNaN(n)) return '—';
      return String(Math.round(n * 10) / 10);
    };
    const fmtRate = (n: number | null | undefined) =>
      n == null || Number.isNaN(n) ? '—' : `${(n * 100).toFixed(1)}%`;
    const headers = [
      'SKU',
      '仓区',
      '有效供给',
      '国内未发',
      '7d',
      '14d',
      '30d',
      '日均',
      '覆盖(天)',
      '动销率',
      '主风险',
    ];
    const csv = buildCsv(
      headers,
      allItems.map((r) => [
        r.skuCode,
        cubeWarehouseLabel(r.warehouseCode),
        fmtInt(r.effectiveQty),
        fmtInt(r.qtyDomesticUnshipped ?? 0),
        fmtInt(r.sales7d),
        fmtInt(r.sales14d),
        fmtInt(r.sales30d),
        fmtNum(r.avgDaily30d),
        fmtNum(r.coverDays),
        fmtRate(r.sellThrough30d),
        r.primaryRisk ? (PRIMARY_RISK_LABEL[r.primaryRisk] ?? r.primaryRisk) : '—',
      ]),
    );
    return {
      content: csv,
      contentType: CSV_TYPE,
      fileName: `inventory-sales-analytics-${new Date().toISOString().slice(0, 10)}.csv`,
      rowCount: allItems.length,
    };
  },
};

export async function runDownloadExporter(
  jobType: string,
  params: Record<string, unknown>,
  job: DownloadJobRow,
): Promise<DownloadExportResult> {
  const exporter = exporters[jobType];
  if (!exporter) throw new Error(`未知下载任务类型: ${jobType}`);
  return exporter(params, job);
}
