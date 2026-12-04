-- 异常订单推送 V2：只读镜像快照表 + 数据源元信息 + 规则聚合/模板/场景内条件分支

CREATE TABLE IF NOT EXISTS "exception_order_snapshots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "source_table_key" varchar(80) NOT NULL,
  "source_table_id" varchar(80) NOT NULL,
  "record_id" varchar(100) NOT NULL,
  "order_key" varchar(200) NOT NULL,
  "processing_status" varchar(50) NOT NULL DEFAULT '待处理',
  "platform" varchar(100),
  "site" varchar(100),
  "country" varchar(100),
  "warehouse" varchar(150),
  "team" varchar(150),
  "sku" varchar(150),
  "reason" text,
  "account" varchar(150),
  "order_created_at" varchar(80),
  "gross_margin" numeric(12, 4),
  "qty" numeric(12, 2),
  "row_url" text,
  "raw_fields" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "synced_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "exception_order_snapshots_source_rec_uq"
  ON "exception_order_snapshots" ("source_table_key", "record_id");
CREATE INDEX IF NOT EXISTS "exception_order_snapshots_source_status_idx"
  ON "exception_order_snapshots" ("source_table_key", "processing_status");
CREATE INDEX IF NOT EXISTS "exception_order_snapshots_team_idx"
  ON "exception_order_snapshots" ("team");
CREATE INDEX IF NOT EXISTS "exception_order_snapshots_platform_site_idx"
  ON "exception_order_snapshots" ("platform", "site");
CREATE INDEX IF NOT EXISTS "exception_order_snapshots_order_key_idx"
  ON "exception_order_snapshots" ("order_key");

CREATE TABLE IF NOT EXISTS "exception_source_sync_states" (
  "source_table_key" varchar(80) PRIMARY KEY NOT NULL,
  "source_table_id" varchar(80) NOT NULL,
  "source_label" varchar(120) NOT NULL,
  "row_count" integer NOT NULL DEFAULT 0,
  "pending_count" integer NOT NULL DEFAULT 0,
  "field_schema" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "last_synced_at" timestamptz,
  "last_status" varchar(20) NOT NULL DEFAULT 'idle',
  "last_error" text,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE "exception_push_rules"
  ADD COLUMN IF NOT EXISTS "description" text,
  ADD COLUMN IF NOT EXISTS "aggregation_mode" varchar(30) NOT NULL DEFAULT 'detail_list',
  ADD COLUMN IF NOT EXISTS "aggregation_config" jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "card_template" jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 预置 7 张数据源状态行
INSERT INTO "exception_source_sync_states" ("source_table_key", "source_table_id", "source_label")
VALUES
  ('unmatched_warehouse', 'tblGUec3JFnakZZg', '1.未匹配仓库'),
  ('size_exception',      'tbl3PJULUUwNfBR2', '全部待处理-含尺寸异常'),
  ('neg_margin',          'tblJEbHP9kGTTgTa', '3.负毛利'),
  ('unmatched_logistics', 'tbl8mRJvEacPUNsX', '4.未匹配物流'),
  ('other_exception',     'tbl6C3ihyyJVfzGU', '4.其他异常'),
  ('new_package',         'tbl2YYhBlTnw8dB0', '5.新包裹-近7天'),
  ('overseas_package',    'tbloFXkxSA4bQml8', '6.海外包裹管理-近3天')
ON CONFLICT ("source_table_key") DO NOTHING;

-- 将一期 12 条碎片规则整合为 4 条「场景内条件分支」规则（逻辑完全等价、页面更清爽）
DELETE FROM "exception_push_rules"
WHERE "code" IN (
  'unmatched_logistics_temu',
  'unmatched_logistics_dongguan',
  'unmatched_logistics_default',
  'other_exception_remote',
  'other_exception_cs',
  'new_package_locked',
  'new_package_other_wh',
  'new_package_self_clear',
  'new_package_presale',
  'new_package_oversell',
  'push_fail_label',
  'push_fail_logistics'
);

INSERT INTO "exception_push_rules" (
  "code", "name", "description", "source_table_key", "source_table_id", "match_mode", "priority",
  "filter_ast", "routing_mode", "routing_config", "aggregation_mode", "aggregation_config", "card_template",
  "schedule_type", "schedule_config", "cooldown_hours", "card_fields", "run_mode"
)
SELECT * FROM (VALUES
(
  'unmatched_logistics_scene',
  '未匹配物流 · 场景分流推送',
  '自动排除已完成订单，按 TEMU 面单 → 东莞仓 → 物流兜底依次分流到对应处理群',
  'unmatched_logistics',
  'tbl8mRJvEacPUNsX',
  'independent',
  10,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'branches',
  '{
    "branches": [
      {
        "id": "b_temu",
        "name": "TEMU 面单",
        "filterAst": {"op":"and","children":[{"field":"平台","op":"eq","value":"TEMU"}]},
        "targets": [{"type":"chat","key":"label_ops","name":"平台Fedex面单切换对接群"}],
        "cardFields": ["订单号","平台","仓库","SKU","二级团队","异常原因"]
      },
      {
        "id": "b_dg",
        "name": "东莞仓客服",
        "filterAst": {"op":"and","children":[{"field":"仓库","op":"contains","value":"东莞"}]},
        "targets": [{"type":"chat","key":"label_cs","name":"客服处理群"}],
        "cardFields": ["订单号","平台","仓库","SKU","店铺负责人","异常原因"]
      }
    ],
    "defaultBranchName": "物流兜底",
    "defaultTargets": [{"type":"chat","key":"label_logistics","name":"物流处理群"}]
  }'::jsonb,
  'detail_list',
  '{"topN":15}'::jsonb,
  '{"includeBaseLink":true,"maxLines":15}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","平台","仓库","SKU","国家","二级团队","异常原因"]'::jsonb,
  'test'
),
(
  'other_exception_scene',
  '其他异常 · 偏远/客服分流',
  '偏远地址相关异常推物流群，其余推客服群',
  'other_exception',
  'tbl6C3ihyyJVfzGU',
  'independent',
  20,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'branches',
  '{
    "branches": [
      {
        "id": "b_remote",
        "name": "偏远地址",
        "filterAst": {"op":"or","children":[
          {"field":"异常原因","op":"contains","value":"偏远地址（不可发）"},
          {"field":"异常原因","op":"contains","value":"偏远地址（有岛屿附加费）"},
          {"field":"异常原因","op":"contains","value":"偏远地址（运费高不建议发）"}
        ]},
        "targets": [{"type":"chat","key":"label_logistics","name":"物流处理群"}],
        "cardFields": ["订单号","平台","仓库","SKU","异常原因","国家"]
      }
    ],
    "defaultBranchName": "其余异常",
    "defaultTargets": [{"type":"chat","key":"label_cs","name":"客服处理群"}]
  }'::jsonb,
  'detail_list',
  '{"topN":15}'::jsonb,
  '{"includeBaseLink":true,"maxLines":15}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","平台","异常原因","店铺负责人","二级团队"]'::jsonb,
  'test'
),
(
  'new_package_scene',
  '新包裹 · 库存/换仓/预售分流',
  '依次按锁定有库 → 他仓有货 → 自清不一致 → 有在途预售 → 无货超售分流到客服/物流群',
  'new_package',
  'tbl2YYhBlTnw8dB0',
  'independent',
  30,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"}]}'::jsonb,
  'branches',
  '{
    "branches": [
      {
        "id": "b_locked",
        "name": "锁定有库",
        "filterAst": {"op":"and","children":[{"field":"_is_locked","op":"eq","value":true},{"field":"_avail_stock_num","op":"gte_field","value":"_qty_num"}]},
        "targets": [{"type":"chat","key":"label_cs","name":"客服处理群"}],
        "cardFields": ["订单号","SKU","仓库","是否锁定","区域可用库存之和"]
      },
      {
        "id": "b_other_wh",
        "name": "他仓有货换仓",
        "filterAst": {"op":"and","children":[{"field":"_other_warehouse_has_stock","op":"eq","value":true}]},
        "targets": [{"type":"chat","key":"label_logistics","name":"物流处理群"}],
        "cardFields": ["订单号","SKU","仓库","数量","站点区域"]
      },
      {
        "id": "b_self_clear",
        "name": "自清不一致",
        "filterAst": {"op":"and","children":[{"field":"_self_clear_mismatch","op":"eq","value":true}]},
        "targets": [{"type":"chat","key":"label_logistics","name":"物流处理群"}],
        "at": [{"type":"label","name":"财务"}],
        "cardFields": ["订单号","SKU","账号","订单类型","仓库"]
      },
      {
        "id": "b_presale",
        "name": "有在途预售",
        "filterAst": {"op":"and","children":[{"field":"_has_in_transit","op":"eq","value":true}]},
        "targets": [{"type":"chat","key":"label_cs","name":"客服处理群"}],
        "cardFields": ["订单号","SKU","仓库","在途海外仓"]
      }
    ],
    "defaultBranchName": "无货超售",
    "defaultTargets": [{"type":"chat","key":"label_cs","name":"客服处理群"}]
  }'::jsonb,
  'summary_plus_top',
  '{"groupByField":"仓库","topN":12}'::jsonb,
  '{"includeBaseLink":true,"maxLines":12}'::jsonb,
  'interval',
  '{"minutes":60,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","SKU","仓库","区域可用库存之和","数量"]'::jsonb,
  'test'
),
(
  'overseas_push_fail_scene',
  '海外包裹推送失败 · 分流',
  '筛选近3天推送失败包裹：缺面单/Wayfair追踪号推运营面单群，其余推物流群',
  'overseas_package',
  'tbloFXkxSA4bQml8',
  'independent',
  40,
  '{"op":"and","children":[{"field":"_processing_status","op":"neq","value":"已完成"},{"field":"包裹状态","op":"contains","value":"推送失败"}]}'::jsonb,
  'branches',
  '{
    "branches": [
      {
        "id": "b_label",
        "name": "缺面单/Wayfair追踪号",
        "filterAst": {"op":"or","children":[
          {"field":"失败原因","op":"contains","value":"自提渠道缺少面单"},
          {"field":"失败原因","op":"contains","value":"分配wayfair追踪号失败"},
          {"field":"包裹备注","op":"contains","value":"分配wayfair追踪号失败"}
        ]},
        "targets": [{"type":"chat","key":"label_ops","name":"平台Fedex面单切换对接群"}],
        "cardFields": ["订单号","包裹号","平台","失败原因","账号"]
      }
    ],
    "defaultBranchName": "物流兜底",
    "defaultTargets": [{"type":"chat","key":"label_logistics","name":"物流处理群"}]
  }'::jsonb,
  'detail_list',
  '{"topN":15}'::jsonb,
  '{"includeBaseLink":true,"maxLines":15}'::jsonb,
  'interval',
  '{"minutes":30,"activeHours":{"start":"09:00","end":"21:00"}}'::jsonb,
  24::numeric,
  '["订单号","包裹号","平台","失败原因","配送仓"]'::jsonb,
  'test'
)
) AS v(code, name, description, source_table_key, source_table_id, match_mode, priority, filter_ast, routing_mode, routing_config, aggregation_mode, aggregation_config, card_template, schedule_type, schedule_config, cooldown_hours, card_fields, run_mode)
WHERE NOT EXISTS (SELECT 1 FROM "exception_push_rules" r WHERE r.code = v.code);

-- 升级负毛利规则描述与汇总模板
UPDATE "exception_push_rules"
SET
  "name" = '负毛利 · 按二级团队定时播报',
  "description" = '按二级团队精确拆分推送，每天 10:00 和 16:00 发送汇总与 Top 异常明细',
  "aggregation_mode" = 'summary_plus_top',
  "aggregation_config" = '{"groupByField":"站点","topN":15}'::jsonb,
  "card_template" = '{"includeBaseLink":true,"maxLines":15}'::jsonb,
  "updated_at" = now()
WHERE "code" = 'neg_margin_by_team';
