import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  numeric,
  date,
  timestamp,
  jsonb,
  index,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { users } from './auth';
import { spus } from './products';

export const calcMethodEnum = pgEnum('calc_method', ['manual', 'eoq', 'dify_ai']);
export const safetyStockMethodEnum = pgEnum('safety_stock_method', [
  'coverage_days',
  'z_demand',
  'z_demand_leadtime',
]);
export const dataSourceEnum = pgEnum('data_source', ['manual', 'import', 'pmc_receipt']);
/** 补货亮灯：red=必补，yellow=同 SPU 有红灯 SKU 需补时才补，green=不补 */
export const replenishLightEnum = pgEnum('replenish_light', ['red', 'yellow', 'green']);
/** SKU 编码类型（HJ-IT-STP-2025-001） */
export const skuKindEnum = pgEnum('sku_kind', [
  'standard',
  'accessory',
  'multi_box',
  'return',
  'legacy',
]);

export const skus = pgTable(
  'skus',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spuId: uuid('spu_id').references(() => spus.id),
    code: varchar('code', { length: 100 }).notNull().unique(),
    name: varchar('name', { length: 200 }).notNull(),
    unit: varchar('unit', { length: 20 }).notNull(),
    category: varchar('category', { length: 500 }),
    /** 品类路径中间段，如 Amazon项目1组-第一曲线-US */
    projectGroup: varchar('project_group', { length: 200 }),
    /** C 生命周期（销量推断：新品/间歇/疑似断货） */
    lifecycle: varchar('lifecycle', { length: 50 }),
    /** ERP 商业状态原文（飞书生命周期/产品状态） */
    commercialStatus: varchar('commercial_status', { length: 50 }),
    /** 归一化：active | phase_out | discontinued | unknown */
    commercialStatusNorm: varchar('commercial_status_norm', { length: 30 }),
    /** erp_turnover | erp_query | erp_procurement | manual */
    commercialStatusSource: varchar('commercial_status_source', { length: 20 }),
    commercialStatusAt: timestamp('commercial_status_at', { withTimezone: true }),
    /** 人工锁定后 ERP 同步不覆盖 */
    commercialStatusLocked: boolean('commercial_status_locked').notNull().default(false),
    /** E 销售国家（库存周转表） */
    salesCountry: varchar('sales_country', { length: 100 }),
    /** F 产品分类（库存周转表，区别于 A 品类） */
    productCategory: varchar('product_category', { length: 200 }),
    /** H 负责人 */
    ownerName: varchar('owner_name', { length: 100 }),
    /** I 开发人员 */
    developerName: varchar('developer_name', { length: 100 }),
    /** 规格属性，如 { color: "红", size: "L" } */
    specAttrs: jsonb('spec_attrs'),
    barcode: varchar('barcode', { length: 100 }),
    externalCode: varchar('external_code', { length: 20 }),
    internalCode: varchar('internal_code', { length: 12 }),
    skuKind: skuKindEnum('sku_kind').notNull().default('legacy'),
    divisionCode: varchar('division_code', { length: 1 }),
    distributionNo: integer('distribution_no'),
    spuNumericCode: varchar('spu_numeric_code', { length: 10 }),
    variantNo: varchar('variant_no', { length: 10 }),
    brandCode: varchar('brand_code', { length: 2 }),
    categoryCode: varchar('category_code', { length: 3 }),
    factorySuffix: varchar('factory_suffix', { length: 1 }),
    accessoryNo: varchar('accessory_no', { length: 3 }),
    boxNo: varchar('box_no', { length: 1 }),
    encodingValid: boolean('encoding_valid').notNull().default(false),
    encodingMeta: jsonb('encoding_meta'),
    leadTimeDays: integer('lead_time_days'),
    moq: integer('moq'),
    unitCost: numeric('unit_cost', { precision: 12, scale: 4 }),
    /** 默认供货商家冗余字段，由 sku_suppliers.is_default 同步 */
    merchantCode: varchar('merchant_code', { length: 100 }),
    merchantName: varchar('merchant_name', { length: 200 }),
    replenishLight: replenishLightEnum('replenish_light').notNull().default('red'),
    /** 强制纳入预测生成（无视销量准入） */
    forceForecast: boolean('force_forecast').notNull().default(false),
    /** SAP / 外部系统预留 */
    sourceSystem: varchar('source_system', { length: 50 }),
    externalId: varchar('external_id', { length: 100 }),
    externalVersion: varchar('external_version', { length: 50 }),
    syncStatus: varchar('sync_status', { length: 20 }),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    spuIdx: index('skus_spu_id_idx').on(table.spuId),
    internalCodeIdx: index('skus_internal_code_idx').on(table.internalCode),
    externalCodeIdx: index('skus_external_code_idx').on(table.externalCode),
    projectGroupIdx: index('skus_project_group_idx').on(table.projectGroup),
  }),
);

export const bom = pgTable(
  'bom',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    finishedSkuId: uuid('finished_sku_id')
      .notNull()
      .references(() => skus.id),
    materialSkuId: uuid('material_sku_id')
      .notNull()
      .references(() => skus.id),
    qtyPerUnit: numeric('qty_per_unit', { precision: 12, scale: 4 }).notNull(),
    unit: varchar('unit', { length: 20 }).notNull(),
    version: varchar('version', { length: 20 }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    finishedSkuIdx: index('bom_finished_sku_id_idx').on(table.finishedSkuId, table.isActive),
  }),
);

export const inventoryRecords = pgTable(
  'inventory_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id),
    warehouse: varchar('warehouse', { length: 100 }).notNull(),
    qtyAvailable: integer('qty_available').notNull(),
    qtyInTransit: integer('qty_in_transit').default(0),
    qtyInProduction: integer('qty_in_production').default(0),
    qtyReserved: integer('qty_reserved').default(0),
    recordedDate: date('recorded_date').notNull(),
    source: dataSourceEnum('source').notNull().default('manual'),
    importBatchId: uuid('import_batch_id'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    /** 日序列 / 最新快照：按 SKU+仓+日期；created_at DESC 与 DISTINCT ON 对齐（见 0117 迁移） */
    skuWhDateIdx: index('inventory_records_sku_wh_date_idx').on(
      table.skuId,
      table.warehouse,
      table.recordedDate,
      table.createdAt,
    ),
  }),
);

/** 飞书库存周转整表每日发布批次；同一业务日期仅一个 published 批次生效 */
export const inventorySnapshotRuns = pgTable(
  'inventory_snapshot_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotDate: date('snapshot_date').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    source: varchar('source', { length: 50 }).notNull().default('feishu-bitable'),
    status: varchar('status', { length: 20 }).notNull().default('published'),
    rowCount: integer('row_count').notNull(),
    importBatchId: uuid('import_batch_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    snapshotDateStatusIdx: index('inventory_snapshot_runs_date_status_idx').on(
      table.snapshotDate,
      table.status,
    ),
  }),
);

/** 完整 SKU 日快照；payload 固化总览当时全部字段，避免与当前主数据拼接污染历史 */
export const inventoryDailySnapshots = pgTable(
  'inventory_daily_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => inventorySnapshotRuns.id, { onDelete: 'cascade' }),
    snapshotDate: date('snapshot_date').notNull(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    skuCode: varchar('sku_code', { length: 100 }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dateSkuUnique: uniqueIndex('inventory_daily_snapshots_date_sku_unique_idx').on(
      table.snapshotDate,
      table.skuId,
    ),
    skuDateIdx: index('inventory_daily_snapshots_sku_date_idx').on(
      table.skuId,
      table.snapshotDate,
    ),
    runIdx: index('inventory_daily_snapshots_run_id_idx').on(table.runId),
  }),
);

/** 库存查询（飞书分仓明细）每日发布批次；与库存总览快照隔离 */
export const inventoryQuerySnapshotRuns = pgTable(
  'inventory_query_snapshot_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotDate: date('snapshot_date').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    source: varchar('source', { length: 50 }).notNull().default('feishu-bitable'),
    status: varchar('status', { length: 20 }).notNull().default('published'),
    rowCount: integer('row_count').notNull(),
    /** 飞书表字段名顺序（与多维表格列完全对齐） */
    columns: jsonb('columns').$type<string[]>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    snapshotDateStatusIdx: index('inventory_query_snapshot_runs_date_status_idx').on(
      table.snapshotDate,
      table.status,
    ),
  }),
);

/** 库存查询日快照；payload 为飞书明细列原名；sku_id 可空（未匹配本地主数据仍归档） */
export const inventoryQueryDailySnapshots = pgTable(
  'inventory_query_daily_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => inventoryQuerySnapshotRuns.id, { onDelete: 'cascade' }),
    snapshotDate: date('snapshot_date').notNull(),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    skuCode: varchar('sku_code', { length: 100 }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dateSkuCodeIdx: index('inventory_query_daily_snapshots_date_sku_code_idx').on(
      table.snapshotDate,
      table.skuCode,
    ),
    skuCodeDateIdx: index('inventory_query_daily_snapshots_sku_code_date_idx').on(
      table.skuCode,
      table.snapshotDate,
    ),
    runIdx: index('inventory_query_daily_snapshots_run_id_idx').on(table.runId),
  }),
);

/** 全链库存（飞书宽表 tblWUnYLwD8UATAS）每日发布批次；与库存查询快照隔离 */
export const procurementOpsSnapshotRuns = pgTable(
  'procurement_ops_snapshot_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotDate: date('snapshot_date').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    source: varchar('source', { length: 50 }).notNull().default('feishu-bitable'),
    status: varchar('status', { length: 20 }).notNull().default('published'),
    rowCount: integer('row_count').notNull(),
    columns: jsonb('columns').$type<string[]>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    snapshotDateStatusIdx: index('procurement_ops_snapshot_runs_date_status_idx').on(
      table.snapshotDate,
      table.status,
    ),
  }),
);

/** 全链库存日快照；payload 为飞书列原名 */
export const procurementOpsDailySnapshots = pgTable(
  'procurement_ops_daily_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => procurementOpsSnapshotRuns.id, { onDelete: 'cascade' }),
    snapshotDate: date('snapshot_date').notNull(),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    skuCode: varchar('sku_code', { length: 100 }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dateSkuCodeIdx: index('procurement_ops_daily_snapshots_date_sku_code_idx').on(
      table.snapshotDate,
      table.skuCode,
    ),
    skuCodeDateIdx: index('procurement_ops_daily_snapshots_sku_code_date_idx').on(
      table.skuCode,
      table.snapshotDate,
    ),
    runIdx: index('procurement_ops_daily_snapshots_run_id_idx').on(table.runId),
  }),
);

/** 飞书调拨明细每日发布批次 */
export const transferDetailSnapshotRuns = pgTable(
  'transfer_detail_snapshot_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotDate: date('snapshot_date').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    source: varchar('source', { length: 50 }).notNull().default('feishu-bitable'),
    status: varchar('status', { length: 20 }).notNull().default('published'),
    rowCount: integer('row_count').notNull(),
    columns: jsonb('columns').$type<string[]>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    snapshotDateStatusIdx: index('transfer_detail_snapshot_runs_date_status_idx').on(
      table.snapshotDate,
      table.status,
    ),
  }),
);

export const transferDetailDailySnapshots = pgTable(
  'transfer_detail_daily_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => transferDetailSnapshotRuns.id, { onDelete: 'cascade' }),
    snapshotDate: date('snapshot_date').notNull(),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    skuCode: varchar('sku_code', { length: 100 }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dateSkuCodeIdx: index('transfer_detail_daily_snapshots_date_sku_code_idx').on(
      table.snapshotDate,
      table.skuCode,
    ),
    skuCodeDateIdx: index('transfer_detail_daily_snapshots_sku_code_date_idx').on(
      table.skuCode,
      table.snapshotDate,
    ),
    runIdx: index('transfer_detail_daily_snapshots_run_id_idx').on(table.runId),
  }),
);

/** 库存统一事实表发布批次 */
export const stockPositionRuns = pgTable(
  'stock_position_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotDate: date('snapshot_date').notNull(),
    status: varchar('status', { length: 20 }).notNull().default('published'),
    sources: jsonb('sources').$type<Record<string, unknown>>().notNull().default({}),
    rowCount: integer('row_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    snapshotDateStatusIdx: index('stock_position_runs_date_status_idx').on(
      table.snapshotDate,
      table.status,
    ),
  }),
);

/**
 * 阶段 × 位置库存事实行。
 * role=authority 驱动规划（Phase 2+）；role=reference 仅对照。
 */
export const stockPositionDaily = pgTable(
  'stock_position_daily',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id').references(() => stockPositionRuns.id, { onDelete: 'cascade' }),
    snapshotDate: date('snapshot_date').notNull(),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    skuCode: varchar('sku_code', { length: 100 }).notNull(),
    stage: varchar('stage', { length: 40 }).notNull(),
    locationCode: varchar('location_code', { length: 100 }).notNull(),
    locationBasis: varchar('location_basis', { length: 40 }).notNull().default('actual'),
    qty: integer('qty').notNull().default(0),
    availableAt: date('available_at'),
    dateBasis: varchar('date_basis', { length: 40 }).notNull().default('unknown'),
    role: varchar('role', { length: 20 }).notNull().default('authority'),
    source: varchar('source', { length: 40 }).notNull(),
    sourceRef: varchar('source_ref', { length: 200 }).notNull().default(''),
    isResidual: boolean('is_residual').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    uniqueIdx: uniqueIndex('stock_position_daily_unique_idx').on(
      table.snapshotDate,
      table.skuCode,
      table.stage,
      table.locationCode,
      table.role,
      table.source,
      table.sourceRef,
    ),
    dateSkuIdx: index('stock_position_daily_date_sku_idx').on(table.snapshotDate, table.skuId),
    dateStageIdx: index('stock_position_daily_date_stage_idx').on(
      table.snapshotDate,
      table.stage,
      table.role,
    ),
  }),
);

/** Phase 2：新旧口径影子对比 */
export const stockPositionCompareDaily = pgTable(
  'stock_position_compare_daily',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotDate: date('snapshot_date').notNull(),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    skuCode: varchar('sku_code', { length: 100 }).notNull(),
    warehouseCode: varchar('warehouse_code', { length: 100 }).notNull().default('ALL'),
    oldEffectiveQty: integer('old_effective_qty').notNull().default(0),
    newEffectiveQty: integer('new_effective_qty').notNull().default(0),
    oldStockoutDate: date('old_stockout_date'),
    newStockoutDate: date('new_stockout_date'),
    oldSuggestedQty: integer('old_suggested_qty').notNull().default(0),
    newSuggestedQty: integer('new_suggested_qty').notNull().default(0),
    oldHealth: varchar('old_health', { length: 20 }),
    newHealth: varchar('new_health', { length: 20 }),
    diffReason: varchar('diff_reason', { length: 40 }).notNull().default('other'),
    metrics: jsonb('metrics'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    uniqueIdx: uniqueIndex('stock_position_compare_daily_unique_idx').on(
      table.snapshotDate,
      table.skuCode,
      table.warehouseCode,
    ),
    dateReasonIdx: index('stock_position_compare_daily_date_reason_idx').on(
      table.snapshotDate,
      table.diffReason,
    ),
  }),
);

/**
 * 分仓库存影子长表：SKU × 仓库 × 状态。
 * 由库存查询 / 全链库存日快照拆列构建；默认不写 inventory_records、不驱动规划。
 */
export const warehouseStockFacts = pgTable(
  'warehouse_stock_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    snapshotDate: date('snapshot_date').notNull(),
    skuId: uuid('sku_id').references(() => skus.id, { onDelete: 'set null' }),
    skuCode: varchar('sku_code', { length: 100 }).notNull(),
    warehouseRaw: varchar('warehouse_raw', { length: 100 }).notNull(),
    warehouseCode: varchar('warehouse_code', { length: 100 }).notNull(),
    mapped: boolean('mapped').notNull().default(true),
    bucket: varchar('bucket', { length: 40 }).notNull(),
    bucketName: varchar('bucket_name', { length: 80 }).notNull(),
    qty: integer('qty').notNull().default(0),
    source: varchar('source', { length: 40 }).notNull(),
    selected: boolean('selected').notNull().default(false),
    columnName: varchar('column_name', { length: 200 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dateSkuIdx: index('warehouse_stock_facts_date_sku_idx').on(
      table.snapshotDate,
      table.skuCode,
    ),
    dateWhBucketIdx: index('warehouse_stock_facts_date_wh_bucket_idx').on(
      table.snapshotDate,
      table.warehouseCode,
      table.bucket,
    ),
    dateSelectedIdx: index('warehouse_stock_facts_date_selected_idx').on(
      table.snapshotDate,
      table.selected,
      table.skuId,
    ),
  }),
);

export const salesHistory = pgTable(
  'sales_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id),
    saleDate: date('sale_date').notNull(),
    qtySold: integer('qty_sold').notNull(),
    channel: varchar('channel', { length: 100 }),
    /** 导入原文站点，如 Amazon美国、wayfair英国；不在入库时收成 US / EU / UK */
    station: varchar('station', { length: 100 }).notNull().default(''),
    /**
     * 销售区域码（US/CA/EU/UK/MX/BR/OTHER）。
     * 飞书同步优先写入；为空时由站点映射补齐；仍未知可空。
     */
    salesRegion: varchar('sales_region', { length: 20 }),
    /** 宽表「仓库」或飞书仓库原文，如 HK-西部美东仓；未提供则为空 */
    warehouseCode: varchar('warehouse_code', { length: 100 }),
    /** 品类快照，导入时从 SKU 主数据写入 */
    category: varchar('category', { length: 200 }),
    source: dataSourceEnum('source').notNull().default('manual'),
    importBatchId: uuid('import_batch_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    skuDateIdx: index('sales_history_sku_id_sale_date_idx').on(table.skuId, table.saleDate),
    skuWarehouseIdx: index('sales_history_sku_warehouse_idx').on(table.skuId, table.warehouseCode),
    categoryIdx: index('sales_history_category_idx').on(table.category),
    saleDateIdx: index('sales_history_sale_date_idx').on(table.saleDate),
    stationIdx: index('sales_history_station_idx').on(table.station),
    importBatchIdx: index('sales_history_import_batch_id_idx').on(table.importBatchId),
    sourceSkuDateIdx: index('sales_history_source_sku_date_idx').on(
      table.source,
      table.skuId,
      table.saleDate,
    ),
    skuDateChannelStationWarehouseUnique: unique(
      'sales_history_sku_date_channel_station_warehouse_key',
    )
      .on(table.skuId, table.saleDate, table.channel, table.station, table.warehouseCode)
      .nullsNotDistinct(),
  }),
);

/** SKU 月销量汇总：由日销量聚合或 SKU 月宽表导入，支撑 24～36 月同比与准确率回测 */
export const salesHistoryMonthly = pgTable(
  'sales_history_monthly',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    channel: varchar('channel', { length: 100 }).notNull().default('UNKNOWN'),
    saleYear: integer('sale_year').notNull(),
    month: integer('month').notNull(),
    qtySold: integer('qty_sold').notNull(),
    /** 品类快照，导入时从 SKU 主数据写入 */
    category: varchar('category', { length: 200 }),
    source: dataSourceEnum('source').notNull().default('import'),
    importBatchId: uuid('import_batch_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    skuChannelMonthUnique: uniqueIndex('sales_history_monthly_sku_channel_month_unique_idx').on(
      table.skuId,
      table.channel,
      table.saleYear,
      table.month,
    ),
    skuYearMonthIdx: index('sales_history_monthly_sku_year_month_idx').on(
      table.skuId,
      table.saleYear,
      table.month,
    ),
  }),
);

export const safetyStockConfig = pgTable(
  'safety_stock_config',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id),
    warehouseCode: varchar('warehouse_code', { length: 100 }).notNull().default('ALL'),
    safetyStockQty: integer('safety_stock_qty').notNull(),
    reorderPoint: integer('reorder_point').notNull(),
    reorderQty: integer('reorder_qty').notNull(),
    reviewCycleDays: integer('review_cycle_days'),
    /** 安全库存天数（覆盖天数模型） */
    safetyStockDays: integer('safety_stock_days').default(14),
    /** 目标库存覆盖天数；未设时由总提前期推导 */
    targetCoverageDays: integer('target_coverage_days'),
    /** 超备阈值（覆盖天数） */
    overstockThresholdDays: integer('overstock_threshold_days').default(180),
    /** 安全库存计算方法；默认覆盖天数，可选 Z 值法 */
    safetyStockMethod: safetyStockMethodEnum('safety_stock_method').notNull().default('coverage_days'),
    /** 服务水平（Z 值法），如 0.950 */
    serviceLevel: numeric('service_level', { precision: 4, scale: 3 }),
    /** 需求标准差 σ_d（Z 值法） */
    demandStdDev: numeric('demand_std_dev'),
    /** 提前期标准差 σ_L（Z 值法，含需求与提前期波动） */
    leadTimeStdDev: numeric('lead_time_std_dev'),
    calcMethod: calcMethodEnum('calc_method').notNull().default('manual'),
    lastCalcAt: timestamp('last_calc_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    skuWarehouseUnique: uniqueIndex('safety_stock_config_sku_warehouse_idx').on(
      table.skuId,
      table.warehouseCode,
    ),
  }),
);

/** 业务销量预测：按站点+月份维护预测日均（宽表导入后归一化） */
export const salesForecastMonthly = pgTable(
  'sales_forecast_monthly',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id, { onDelete: 'cascade' }),
    /** 站点，如 US / DE。新行写 ALL，仅作遗留标记；业务过滤用 sales_region */
    station: varchar('station', { length: 20 }).notNull(),
    /** 销售区域。ALL 表示迁移前全站口径 */
    salesRegion: varchar('sales_region', { length: 20 }).notNull().default('ALL'),
    /** 在售平台，如 AMAZON / WALMART / ALL（全平台汇总） */
    platform: varchar('platform', { length: 50 }).notNull().default('ALL'),
    forecastYear: integer('forecast_year').notNull(),
    month: integer('month').notNull(),
    forecastDailyAvg: numeric('forecast_daily_avg', { precision: 12, scale: 4 }).notNull(),
    baselineDailyAvg: numeric('baseline_daily_avg', { precision: 12, scale: 4 }),
    manualDailyAvg: numeric('manual_daily_avg', { precision: 12, scale: 4 }),
    adjustReason: varchar('adjust_reason', { length: 200 }),
    confidenceLevel: varchar('confidence_level', { length: 20 }),
    versionId: uuid('version_id'),
    lifecycle: varchar('lifecycle', { length: 50 }),
    horizonFactors: jsonb('horizon_factors'),
    forecastProfileClass: varchar('forecast_profile_class', { length: 1 }),
    profileSegment: varchar('profile_segment', { length: 20 }),
    horizonBand: varchar('horizon_band', { length: 20 }),
    continuity12m: numeric('continuity_12m', { precision: 8, scale: 4 }),
    cv12m: numeric('cv_12m', { precision: 8, scale: 4 }),
    forecastDailyP10: numeric('forecast_daily_p10', { precision: 12, scale: 4 }),
    forecastDailyP90: numeric('forecast_daily_p90', { precision: 12, scale: 4 }),
    forecastModel: varchar('forecast_model', { length: 50 }),
    ownerName: varchar('owner_name', { length: 100 }),
    source: dataSourceEnum('source').notNull().default('import'),
    importBatchId: uuid('import_batch_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    skuStationMonthUnique: uniqueIndex('sales_forecast_monthly_version_unique_idx').on(
      table.skuId,
      table.salesRegion,
      table.platform,
      table.forecastYear,
      table.month,
      table.versionId,
    ),
    platformIdx: index('sales_forecast_monthly_platform_idx').on(table.platform, table.station),
    skuStationIdx: index('sales_forecast_monthly_sku_station_idx').on(table.skuId, table.station),
    versionSkuIdx: index('sales_forecast_monthly_version_sku_idx')
      .on(table.versionId, table.station, table.skuId)
      .where(sql`${table.versionId} IS NOT NULL`),
  }),
);

export const skusRelations = relations(skus, ({ many, one }) => ({
  spu: one(spus, { fields: [skus.spuId], references: [spus.id] }),
  bomAsFinished: many(bom, { relationName: 'finishedSku' }),
  bomAsMaterial: many(bom, { relationName: 'materialSku' }),
  inventoryRecords: many(inventoryRecords),
  salesHistory: many(salesHistory),
  salesHistoryMonthly: many(salesHistoryMonthly),
  salesForecastMonthly: many(salesForecastMonthly),
  safetyStockConfig: one(safetyStockConfig),
}));

export const bomRelations = relations(bom, ({ one }) => ({
  finishedSku: one(skus, {
    fields: [bom.finishedSkuId],
    references: [skus.id],
    relationName: 'finishedSku',
  }),
  materialSku: one(skus, {
    fields: [bom.materialSkuId],
    references: [skus.id],
    relationName: 'materialSku',
  }),
}));

export const inventoryRecordsRelations = relations(inventoryRecords, ({ one }) => ({
  sku: one(skus, { fields: [inventoryRecords.skuId], references: [skus.id] }),
  creator: one(users, { fields: [inventoryRecords.createdBy], references: [users.id] }),
}));

export const inventorySnapshotRunsRelations = relations(inventorySnapshotRuns, ({ many }) => ({
  snapshots: many(inventoryDailySnapshots),
}));

export const inventoryDailySnapshotsRelations = relations(
  inventoryDailySnapshots,
  ({ one }) => ({
    run: one(inventorySnapshotRuns, {
      fields: [inventoryDailySnapshots.runId],
      references: [inventorySnapshotRuns.id],
    }),
    sku: one(skus, {
      fields: [inventoryDailySnapshots.skuId],
      references: [skus.id],
    }),
  }),
);

export const salesHistoryRelations = relations(salesHistory, ({ one }) => ({
  sku: one(skus, { fields: [salesHistory.skuId], references: [skus.id] }),
}));

export const salesHistoryMonthlyRelations = relations(salesHistoryMonthly, ({ one }) => ({
  sku: one(skus, { fields: [salesHistoryMonthly.skuId], references: [skus.id] }),
}));

export const salesForecastMonthlyRelations = relations(salesForecastMonthly, ({ one }) => ({
  sku: one(skus, { fields: [salesForecastMonthly.skuId], references: [skus.id] }),
}));

export const safetyStockConfigRelations = relations(safetyStockConfig, ({ one }) => ({
  sku: one(skus, { fields: [safetyStockConfig.skuId], references: [skus.id] }),
}));
