import {
  pgTable,
  uuid,
  varchar,
  text,
  timestamp,
  uniqueIndex,
  index,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

/** 逻辑项目组：权限与运营筛选的权威实体；可合并改号而不改商品类目。 */
export const projectGroups = pgTable(
  'project_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: varchar('code', { length: 200 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    mergedIntoId: uuid('merged_into_id').references((): AnyPgColumn => projectGroups.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    codeUnique: uniqueIndex('project_groups_code_idx').on(table.code),
    statusIdx: index('project_groups_status_idx').on(table.status),
  }),
);

/**
 * 商品主数据完整类目 → 逻辑项目组。
 * source_key = 规范化后的 skus.category（`/` 分隔）；合并时只改 project_group_id，不改 SKU/类目。
 */
export const projectGroupSourceMaps = pgTable(
  'project_group_source_maps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceKey: varchar('source_key', { length: 200 }).notNull(),
    projectGroupId: uuid('project_group_id')
      .notNull()
      .references(() => projectGroups.id, { onDelete: 'restrict' }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sourceKeyUnique: uniqueIndex('project_group_source_maps_source_key_idx').on(table.sourceKey),
    groupIdx: index('project_group_source_maps_group_idx').on(table.projectGroupId),
  }),
);

export const projectGroupsRelations = relations(projectGroups, ({ one, many }) => ({
  mergedInto: one(projectGroups, {
    fields: [projectGroups.mergedIntoId],
    references: [projectGroups.id],
    relationName: 'projectGroupMerge',
  }),
  sourceMaps: many(projectGroupSourceMaps),
}));

export const projectGroupSourceMapsRelations = relations(projectGroupSourceMaps, ({ one }) => ({
  projectGroup: one(projectGroups, {
    fields: [projectGroupSourceMaps.projectGroupId],
    references: [projectGroups.id],
  }),
}));
