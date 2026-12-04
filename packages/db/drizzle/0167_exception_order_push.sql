-- 异常订单飞书推送：配置 / 目标 / 规则 / 账本 / 日志 + 菜单

CREATE TABLE IF NOT EXISTS "exception_push_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "base_app_token" varchar(100) NOT NULL,
  "test_chat_id" varchar(100) NOT NULL,
  "test_chat_name" varchar(200) NOT NULL DEFAULT '迅捷订单&时效测试',
  "global_test_mode" boolean NOT NULL DEFAULT true,
  "self_clear_accounts" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "country_warehouse_rules" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "feishu_push_targets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "target_type" varchar(20) NOT NULL,
  "feishu_id" varchar(100) NOT NULL,
  "name" varchar(200) NOT NULL,
  "aliases" jsonb DEFAULT '[]'::jsonb,
  "email" varchar(200),
  "is_active" boolean NOT NULL DEFAULT true,
  "synced_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "feishu_push_targets_type_id_uq"
  ON "feishu_push_targets" ("target_type", "feishu_id");
CREATE INDEX IF NOT EXISTS "feishu_push_targets_active_idx"
  ON "feishu_push_targets" ("is_active", "target_type");

CREATE TABLE IF NOT EXISTS "exception_push_rules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "code" varchar(80) NOT NULL,
  "name" varchar(200) NOT NULL,
  "source_table_key" varchar(80) NOT NULL,
  "source_table_id" varchar(80) NOT NULL,
  "source_view_id" varchar(80),
  "match_mode" varchar(20) NOT NULL DEFAULT 'first_match',
  "priority" integer NOT NULL DEFAULT 100,
  "filter_ast" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "routing_mode" varchar(20) NOT NULL DEFAULT 'static',
  "routing_config" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "schedule_type" varchar(20) NOT NULL DEFAULT 'interval',
  "schedule_config" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "cooldown_hours" numeric(8, 2) NOT NULL DEFAULT 24,
  "card_fields" jsonb DEFAULT '[]'::jsonb,
  "run_mode" varchar(20) NOT NULL DEFAULT 'test',
  "last_run_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "exception_push_rules_code_uq"
  ON "exception_push_rules" ("code");
CREATE INDEX IF NOT EXISTS "exception_push_rules_source_idx"
  ON "exception_push_rules" ("source_table_key", "run_mode");
CREATE INDEX IF NOT EXISTS "exception_push_rules_priority_idx"
  ON "exception_push_rules" ("source_table_key", "priority", "code");

CREATE TABLE IF NOT EXISTS "exception_push_ledger" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "rule_id" uuid NOT NULL REFERENCES "exception_push_rules"("id") ON DELETE CASCADE,
  "order_key" varchar(200) NOT NULL,
  "formal_target_key" varchar(200) NOT NULL,
  "formal_target_name" varchar(200),
  "status" varchar(20) NOT NULL DEFAULT 'open',
  "first_pushed_at" timestamptz NOT NULL DEFAULT now(),
  "last_pushed_at" timestamptz NOT NULL DEFAULT now(),
  "push_count" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "exception_push_ledger_uq"
  ON "exception_push_ledger" ("rule_id", "order_key", "formal_target_key");
CREATE INDEX IF NOT EXISTS "exception_push_ledger_status_idx"
  ON "exception_push_ledger" ("status", "last_pushed_at");

CREATE TABLE IF NOT EXISTS "exception_push_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "task_run_id" varchar(100),
  "rule_id" uuid REFERENCES "exception_push_rules"("id") ON DELETE SET NULL,
  "rule_code" varchar(80),
  "trigger_mode" varchar(20) NOT NULL DEFAULT 'cron',
  "formal_target_name" varchar(200),
  "actual_target_name" varchar(200),
  "actual_target_id" varchar(100),
  "is_test_push" boolean NOT NULL DEFAULT true,
  "order_count" integer NOT NULL DEFAULT 0,
  "order_keys" jsonb DEFAULT '[]'::jsonb,
  "unmatched_keys" jsonb DEFAULT '[]'::jsonb,
  "status" varchar(20) NOT NULL DEFAULT 'success',
  "feishu_message_id" varchar(100),
  "error_message" text,
  "preview_payload" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "exception_push_logs_created_idx"
  ON "exception_push_logs" ("created_at");
CREATE INDEX IF NOT EXISTS "exception_push_logs_rule_idx"
  ON "exception_push_logs" ("rule_id", "created_at");

-- 菜单
INSERT INTO menus (name, code, icon, path, parent_id, sort_order, is_leaf)
SELECT '异常订单推送', 'logistics.exception_push', NULL, '/logistics/exception-push',
       (SELECT id FROM menus WHERE code = 'logistics' LIMIT 1), 20, true
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE code = 'logistics.exception_push');

INSERT INTO role_menus (role_id, menu_id)
SELECT r.id, m.id
FROM roles r
JOIN menus m ON m.code = 'logistics.exception_push'
WHERE r.code IN ('super_admin', 'pmc_planner', 'warehouse', 'purchaser', 'viewer')
  AND NOT EXISTS (
    SELECT 1 FROM role_menus rm WHERE rm.role_id = r.id AND rm.menu_id = m.id
  );

-- 默认 settings
INSERT INTO exception_push_settings (
  base_app_token, test_chat_id, test_chat_name, global_test_mode, self_clear_accounts, country_warehouse_rules
)
SELECT
  'RrAJbqFEPaL4dSsCA4ecJPz6nJc',
  'oc_f2e840f7dfc2d76f509afada56d3453d',
  '迅捷订单&时效测试',
  true,
  '["xingmsm","Yijia","yiyudz","Yuemh","luoji","Xiuben","wuxiadao","CAca","MoJIa"]'::jsonb,
  '{"US":"美国仓","United States":"美国仓","GB":"英国仓","United Kingdom":"英国仓","CA_Amazon":"加拿大仓","CA_wayfair":"美国仓","DE":"德国仓","EU":"德国仓"}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM exception_push_settings LIMIT 1);

-- 测试群目标
INSERT INTO feishu_push_targets (target_type, feishu_id, name, is_active, synced_at)
SELECT 'chat', 'oc_f2e840f7dfc2d76f509afada56d3453d', '迅捷订单&时效测试', true, now()
WHERE NOT EXISTS (
  SELECT 1 FROM feishu_push_targets
  WHERE target_type = 'chat' AND feishu_id = 'oc_f2e840f7dfc2d76f509afada56d3453d'
);

-- 一期规则 seed（run_mode=test；静态目标留空，靠全局测试模式改写）
INSERT INTO exception_push_rules (
  code, name, source_table_key, source_table_id, match_mode, priority,
  filter_ast, routing_mode, routing_config, schedule_type, schedule_config,
  cooldown_hours, card_fields, run_mode
)
SELECT * FROM (VALUES
(
  'unmatched_logistics_temu',
  '未匹配物流·TEMU面单',
  'unmatched_logistics',
  'tbl8mRJvEacPUNsX',
  'first_match',
  10,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"平台","op":"eq","value":"TEMU"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_ops","name":"平台Fedex面单切换对接群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","平台","仓库","SKU","二级团队","异常原因"]'::jsonb,
  'test'
),
(
  'unmatched_logistics_dongguan',
  '未匹配物流·东莞仓客服',
  'unmatched_logistics',
  'tbl8mRJvEacPUNsX',
  'first_match',
  20,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"仓库","op":"contains","value":"东莞"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_cs","name":"客服处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","平台","仓库","SKU","店铺负责人","异常原因"]'::jsonb,
  'test'
),
(
  'unmatched_logistics_default',
  '未匹配物流·物流兜底',
  'unmatched_logistics',
  'tbl8mRJvEacPUNsX',
  'first_match',
  100,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_logistics","name":"物流处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","平台","仓库","SKU","国家","二级团队"]'::jsonb,
  'test'
),
(
  'other_exception_remote',
  '其他异常·偏远地址',
  'other_exception',
  'tbl6C3ihyyJVfzGU',
  'first_match',
  10,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"op":"or","children":[{"field":"异常原因","op":"contains","value":"偏远地址（不可发）"},{"field":"异常原因","op":"contains","value":"偏远地址（有岛屿附加费）"},{"field":"异常原因","op":"contains","value":"偏远地址（运费高不建议发）"}]}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_logistics","name":"物流处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","平台","仓库","SKU","异常原因","国家"]'::jsonb,
  'test'
),
(
  'other_exception_cs',
  '其他异常·客服',
  'other_exception',
  'tbl6C3ihyyJVfzGU',
  'first_match',
  100,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_cs","name":"客服处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","平台","异常原因","店铺负责人","二级团队"]'::jsonb,
  'test'
),
(
  'new_package_locked',
  '新包裹·锁定有库客服',
  'new_package',
  'tbl2YYhBlTnw8dB0',
  'first_match',
  10,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"_is_locked","op":"eq","value":true},{"field":"_avail_stock_num","op":"gte_field","value":"_qty_num"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_cs","name":"客服处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":60,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","SKU","仓库","是否锁定","区域可用库存之和"]'::jsonb,
  'test'
),
(
  'new_package_other_wh',
  '新包裹·他仓有货换仓',
  'new_package',
  'tbl2YYhBlTnw8dB0',
  'first_match',
  20,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"_other_warehouse_has_stock","op":"eq","value":true}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_logistics","name":"物流处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":60,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","SKU","仓库","数量","站点区域"]'::jsonb,
  'test'
),
(
  'new_package_self_clear',
  '新包裹·自清不一致',
  'new_package',
  'tbl2YYhBlTnw8dB0',
  'first_match',
  30,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"_self_clear_mismatch","op":"eq","value":true}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_logistics","name":"物流处理群"}],"at":[{"type":"label","name":"财务"}]}'::jsonb,
  'interval',
  '{"minutes":60,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","SKU","账号","订单类型","仓库"]'::jsonb,
  'test'
),
(
  'new_package_presale',
  '新包裹·有在途预售客服',
  'new_package',
  'tbl2YYhBlTnw8dB0',
  'first_match',
  40,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"_has_in_transit","op":"eq","value":true}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_cs","name":"客服处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":60,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","SKU","仓库","在途海外仓"]'::jsonb,
  'test'
),
(
  'new_package_oversell',
  '新包裹·无货超售客服',
  'new_package',
  'tbl2YYhBlTnw8dB0',
  'first_match',
  100,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_cs","name":"客服处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":60,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","SKU","仓库","区域可用库存之和"]'::jsonb,
  'test'
),
(
  'push_fail_label',
  '推送失败·缺面单运营',
  'overseas_package',
  'tbloFXkxSA4bQml8',
  'first_match',
  10,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"包裹状态","op":"contains","value":"推送失败"},{"op":"or","children":[{"field":"失败原因","op":"contains","value":"自提渠道缺少面单"},{"field":"失败原因","op":"contains","value":"分配wayfair追踪号失败"},{"field":"包裹备注","op":"contains","value":"分配wayfair追踪号失败"}]}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_ops","name":"平台Fedex面单切换对接群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","包裹号","平台","失败原因","账号"]'::jsonb,
  'test'
),
(
  'push_fail_logistics',
  '推送失败·物流兜底',
  'overseas_package',
  'tbloFXkxSA4bQml8',
  'first_match',
  100,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"包裹状态","op":"contains","value":"推送失败"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_logistics","name":"物流处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","包裹号","平台","失败原因","配送仓"]'::jsonb,
  'test'
),
(
  'neg_margin_by_team',
  '负毛利·按二级团队',
  'neg_margin',
  'tblJEbHP9kGTTgTa',
  'independent',
  10,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'by_field',
  '{"field":"二级团队","match":"exact","mappings":[],"unmatched":"skip"}'::jsonb,
  'daily_times',
  '{"times":["10:00","16:00"]}'::jsonb,
  24::numeric,
  '["订单号","平台","SKU","毛利","毛利率","二级团队"]'::jsonb,
  'test'
),
(
  'unmatched_warehouse_disabled',
  '未匹配仓库（停用预置）',
  'unmatched_warehouse',
  'tblGUec3JFnakZZg',
  'first_match',
  100,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"chat","key":"label_cs","name":"客服处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":60}'::jsonb,
  24::numeric,
  '["订单号","SKU","国家","平台","区域可用库存之和"]'::jsonb,
  'disabled'
),
(
  'size_exception_disabled',
  '全部待处理-含尺寸异常（停用预置）',
  'size_exception',
  'tbl3PJULUUwNfBR2',
  'independent',
  100,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'static',
  '{"targets":[{"type":"user","key":"label_buyer","name":"弋芸哲"},{"type":"chat","key":"label_cs","name":"客服处理群"}],"at":[]}'::jsonb,
  'interval',
  '{"minutes":60}'::jsonb,
  24::numeric,
  '["订单号","SKU","异常原因","店铺负责人"]'::jsonb,
  'disabled'
)
) AS v(code, name, source_table_key, source_table_id, match_mode, priority, filter_ast, routing_mode, routing_config, schedule_type, schedule_config, cooldown_hours, card_fields, run_mode)
WHERE NOT EXISTS (SELECT 1 FROM exception_push_rules r WHERE r.code = v.code);
