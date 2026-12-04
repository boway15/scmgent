import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  numeric,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

/** 异常订单推送全局配置（单行） */
export const exceptionPushSettings = pgTable('exception_push_settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  baseAppToken: varchar('base_app_token', { length: 100 }).notNull(),
  testChatId: varchar('test_chat_id', { length: 100 }).notNull(),
  testChatName: varchar('test_chat_name', { length: 200 }).notNull().default('迅捷订单&时效测试'),
  globalTestMode: boolean('global_test_mode').notNull().default(true),
  selfClearAccounts: jsonb('self_clear_accounts').notNull().$type<string[]>().default([]),
  countryWarehouseRules: jsonb('country_warehouse_rules')
    .notNull()
    .$type<Record<string, unknown>>()
    .default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 飞书群 / 个人推送目标缓存 */
export const feishuPushTargets = pgTable(
  'feishu_push_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    targetType: varchar('target_type', { length: 20 }).notNull(),
    feishuId: varchar('feishu_id', { length: 100 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    aliases: jsonb('aliases').$type<string[]>().default([]),
    email: varchar('email', { length: 200 }),
    isActive: boolean('is_active').notNull().default(true),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    typeIdUq: uniqueIndex('feishu_push_targets_type_id_uq').on(table.targetType, table.feishuId),
    activeIdx: index('feishu_push_targets_active_idx').on(table.isActive, table.targetType),
  }),
);

/** 异常订单只读快照（镜像飞书 Base 原表，供看板跨表查询与规则实时试算） */
export const exceptionOrderSnapshots = pgTable(
  'exception_order_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceTableKey: varchar('source_table_key', { length: 80 }).notNull(),
    sourceTableId: varchar('source_table_id', { length: 80 }).notNull(),
    recordId: varchar('record_id', { length: 100 }).notNull(),
    orderKey: varchar('order_key', { length: 200 }).notNull(),
    processingStatus: varchar('processing_status', { length: 50 }).notNull().default('待处理'),
    platform: varchar('platform', { length: 100 }),
    site: varchar('site', { length: 100 }),
    country: varchar('country', { length: 100 }),
    warehouse: varchar('warehouse', { length: 150 }),
    team: varchar('team', { length: 150 }),
    sku: varchar('sku', { length: 150 }),
    reason: text('reason'),
    account: varchar('account', { length: 150 }),
    orderCreatedAt: varchar('order_created_at', { length: 80 }),
    grossMargin: numeric('gross_margin', { precision: 12, scale: 4 }),
    qty: numeric('qty', { precision: 12, scale: 2 }),
    rowUrl: text('row_url'),
    rawFields: jsonb('raw_fields').notNull().$type<Record<string, unknown>>().default({}),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sourceRecUq: uniqueIndex('exception_order_snapshots_source_rec_uq').on(
      table.sourceTableKey,
      table.recordId,
    ),
    sourceStatusIdx: index('exception_order_snapshots_source_status_idx').on(
      table.sourceTableKey,
      table.processingStatus,
    ),
    teamIdx: index('exception_order_snapshots_team_idx').on(table.team),
    platformSiteIdx: index('exception_order_snapshots_platform_site_idx').on(
      table.platform,
      table.site,
    ),
    orderKeyIdx: index('exception_order_snapshots_order_key_idx').on(table.orderKey),
  }),
);

export type SourceFieldMeta = {
  name: string;
  label?: string;
  kind: 'text' | 'number' | 'bool';
  sampleValues: string[];
};

/** 异常数据源同步状态与自动探测的字段元信息 */
export const exceptionSourceSyncStates = pgTable('exception_source_sync_states', {
  sourceTableKey: varchar('source_table_key', { length: 80 }).primaryKey(),
  sourceTableId: varchar('source_table_id', { length: 80 }).notNull(),
  sourceLabel: varchar('source_label', { length: 120 }).notNull(),
  rowCount: integer('row_count').notNull().default(0),
  pendingCount: integer('pending_count').notNull().default(0),
  fieldSchema: jsonb('field_schema').notNull().$type<SourceFieldMeta[]>().default([]),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  lastStatus: varchar('last_status', { length: 20 }).notNull().default('idle'),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 推送规则 */
export const exceptionPushRules = pgTable(
  'exception_push_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: varchar('code', { length: 80 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    description: text('description'),
    sourceTableKey: varchar('source_table_key', { length: 80 }).notNull(),
    sourceTableId: varchar('source_table_id', { length: 80 }).notNull(),
    sourceViewId: varchar('source_view_id', { length: 80 }),
    matchMode: varchar('match_mode', { length: 20 }).notNull().default('independent'),
    priority: integer('priority').notNull().default(100),
    filterAst: jsonb('filter_ast').notNull().$type<Record<string, unknown>>().default({}),
    routingMode: varchar('routing_mode', { length: 20 }).notNull().default('static'),
    routingConfig: jsonb('routing_config').notNull().$type<Record<string, unknown>>().default({}),
    aggregationMode: varchar('aggregation_mode', { length: 30 }).notNull().default('detail_list'),
    aggregationConfig: jsonb('aggregation_config')
      .notNull()
      .$type<Record<string, unknown>>()
      .default({}),
    cardTemplate: jsonb('card_template').notNull().$type<Record<string, unknown>>().default({}),
    scheduleType: varchar('schedule_type', { length: 20 }).notNull().default('interval'),
    scheduleConfig: jsonb('schedule_config').notNull().$type<Record<string, unknown>>().default({}),
    cooldownHours: numeric('cooldown_hours', { precision: 8, scale: 2 }).notNull().default('24'),
    cardFields: jsonb('card_fields').$type<string[]>().default([]),
    runMode: varchar('run_mode', { length: 20 }).notNull().default('test'),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    codeUq: uniqueIndex('exception_push_rules_code_uq').on(table.code),
    sourceIdx: index('exception_push_rules_source_idx').on(table.sourceTableKey, table.runMode),
    priorityIdx: index('exception_push_rules_priority_idx').on(
      table.sourceTableKey,
      table.priority,
      table.code,
    ),
  }),
);

/** 去重与冷却账本 */
export const exceptionPushLedger = pgTable(
  'exception_push_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => exceptionPushRules.id, { onDelete: 'cascade' }),
    orderKey: varchar('order_key', { length: 200 }).notNull(),
    formalTargetKey: varchar('formal_target_key', { length: 200 }).notNull(),
    formalTargetName: varchar('formal_target_name', { length: 200 }),
    status: varchar('status', { length: 20 }).notNull().default('open'),
    firstPushedAt: timestamp('first_pushed_at', { withTimezone: true }).notNull().defaultNow(),
    lastPushedAt: timestamp('last_pushed_at', { withTimezone: true }).notNull().defaultNow(),
    pushCount: integer('push_count').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    uq: uniqueIndex('exception_push_ledger_uq').on(
      table.ruleId,
      table.orderKey,
      table.formalTargetKey,
    ),
    statusIdx: index('exception_push_ledger_status_idx').on(table.status, table.lastPushedAt),
  }),
);

/** 发送与试运行审计 */
export const exceptionPushLogs = pgTable(
  'exception_push_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskRunId: varchar('task_run_id', { length: 100 }),
    ruleId: uuid('rule_id').references(() => exceptionPushRules.id, { onDelete: 'set null' }),
    ruleCode: varchar('rule_code', { length: 80 }),
    triggerMode: varchar('trigger_mode', { length: 20 }).notNull().default('cron'),
    formalTargetName: varchar('formal_target_name', { length: 200 }),
    actualTargetName: varchar('actual_target_name', { length: 200 }),
    actualTargetId: varchar('actual_target_id', { length: 100 }),
    isTestPush: boolean('is_test_push').notNull().default(true),
    orderCount: integer('order_count').notNull().default(0),
    orderKeys: jsonb('order_keys').$type<string[]>().default([]),
    unmatchedKeys: jsonb('unmatched_keys').$type<string[]>().default([]),
    status: varchar('status', { length: 20 }).notNull().default('success'),
    feishuMessageId: varchar('feishu_message_id', { length: 100 }),
    errorMessage: text('error_message'),
    previewPayload: jsonb('preview_payload').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    createdIdx: index('exception_push_logs_created_idx').on(table.createdAt),
    ruleIdx: index('exception_push_logs_rule_idx').on(table.ruleId, table.createdAt),
  }),
);
