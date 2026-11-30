import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  integer,
  numeric,
  jsonb,
  date,
  boolean,
  timestamp,
  index,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { users } from './auth';
import { skus } from './inventory';
import { pmcPlans } from './pmc';

export const reorderStatusEnum = pgEnum('reorder_status', ['pending', 'accepted', 'ignored']);
export const alertTypeEnum = pgEnum('alert_type', [
  'below_safety',
  'below_rop',
  'stockout',
  'stockout_horizon',
  'coverage_short',
  'overstock',
  'uncoverable_by_new_po',
]);
/** 库存健康灯：红=必须补货，黄=有风险，绿=健康，蓝=超多，灰=滞销/停售 */
export const inventoryHealthEnum = pgEnum('inventory_health', [
  'red',
  'yellow',
  'green',
  'blue',
  'gray',
]);

export const reorderSuggestions = pgTable('reorder_suggestions', {
  id: uuid('id').primaryKey().defaultRandom(),
  skuId: uuid('sku_id')
    .notNull()
    .references(() => skus.id),
  suggestedQty: integer('suggested_qty').notNull(),
  warehouseCode: varchar('warehouse_code', { length: 100 }),
  fulfillmentRegion: varchar('fulfillment_region', { length: 20 }),
  platform: varchar('platform', { length: 50 }),
  suggestedDate: date('suggested_date').notNull(),
  reason: text('reason'),
  healthStatus: inventoryHealthEnum('health_status'),
  coverageDays: numeric('coverage_days', { precision: 10, scale: 2 }),
  totalLeadDays: integer('total_lead_days'),
  latestOrderDays: numeric('latest_order_days', { precision: 10, scale: 2 }),
  metrics: jsonb('metrics'),
  status: reorderStatusEnum('status').notNull().default('pending'),
  planId: uuid('plan_id').references(() => pmcPlans.id),
  generatedAt: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
  reviewedBy: uuid('reviewed_by').references(() => users.id),
  supersededAt: timestamp('superseded_at', { withTimezone: true }),
});

export const stockAlerts = pgTable(
  'stock_alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id),
    warehouseCode: varchar('warehouse_code', { length: 100 }),
    fulfillmentRegion: varchar('fulfillment_region', { length: 20 }),
    platform: varchar('platform', { length: 50 }),
    alertType: alertTypeEnum('alert_type').notNull(),
    currentQty: integer('current_qty').notNull(),
    safetyQty: integer('safety_qty').notNull(),
    /** 未来缺口预警窗口（天）；即时预警为 null */
    horizonDays: integer('horizon_days'),
    projectedQty: integer('projected_qty'),
    projectedStockoutDate: date('projected_stockout_date'),
    notifiedAt: timestamp('notified_at', { withTimezone: true }).notNull().defaultNow(),
    isResolved: boolean('is_resolved').notNull().default(false),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => users.id),
  },
  (table) => ({
    openSkuIdx: index('stock_alerts_open_sku_idx')
      .on(table.skuId)
      .where(sql`${table.isResolved} = false`),
  }),
);

/**
 * 调拨建议草稿。与飞书调拨明细快照分开：这里只给导出后由调拨人员导入迅捷。
 */
export const transferSuggestions = pgTable(
  'transfer_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skuId: uuid('sku_id')
      .notNull()
      .references(() => skus.id),
    qty: integer('qty').notNull().default(0),
    sourceWarehouse: varchar('source_warehouse', { length: 100 }),
    destWarehouse: varchar('dest_warehouse', { length: 100 }),
    shipMethod: varchar('ship_method', { length: 50 }).notNull().default('海运'),
    fulfillmentRegion: varchar('fulfillment_region', { length: 20 }),
    platform: varchar('platform', { length: 50 }),
    remark: text('remark'),
    status: reorderStatusEnum('status').notNull().default('pending'),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
  },
  (table) => ({
    pendingSkuIdx: index('transfer_suggestions_pending_sku_idx')
      .on(table.skuId)
      .where(sql`${table.status} = 'pending' AND ${table.supersededAt} IS NULL`),
  }),
);

export const reorderSuggestionsRelations = relations(reorderSuggestions, ({ one }) => ({
  sku: one(skus, { fields: [reorderSuggestions.skuId], references: [skus.id] }),
  plan: one(pmcPlans, { fields: [reorderSuggestions.planId], references: [pmcPlans.id] }),
  reviewer: one(users, { fields: [reorderSuggestions.reviewedBy], references: [users.id] }),
}));

export const transferSuggestionsRelations = relations(transferSuggestions, ({ one }) => ({
  sku: one(skus, { fields: [transferSuggestions.skuId], references: [skus.id] }),
  reviewer: one(users, { fields: [transferSuggestions.reviewedBy], references: [users.id] }),
}));

export const stockAlertsRelations = relations(stockAlerts, ({ one }) => ({
  sku: one(skus, { fields: [stockAlerts.skuId], references: [skus.id] }),
  resolver: one(users, { fields: [stockAlerts.resolvedBy], references: [users.id] }),
}));
