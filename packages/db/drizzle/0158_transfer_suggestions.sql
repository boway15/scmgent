-- 调拨建议草稿（不写入调拨明细快照；导出后由调拨人员导入迅捷）
CREATE TABLE IF NOT EXISTS "transfer_suggestions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "sku_id" uuid NOT NULL REFERENCES "skus"("id"),
  "qty" integer DEFAULT 0 NOT NULL,
  "source_warehouse" varchar(100),
  "dest_warehouse" varchar(100),
  "ship_method" varchar(50) DEFAULT '海运' NOT NULL,
  "fulfillment_region" varchar(20),
  "platform" varchar(50),
  "remark" text,
  "status" "reorder_status" DEFAULT 'pending' NOT NULL,
  "generated_at" timestamptz DEFAULT now() NOT NULL,
  "reviewed_by" uuid REFERENCES "users"("id"),
  "superseded_at" timestamptz
);

CREATE INDEX IF NOT EXISTS "transfer_suggestions_pending_sku_idx"
  ON "transfer_suggestions" ("sku_id")
  WHERE "status" = 'pending' AND "superseded_at" IS NULL;

INSERT INTO menus (name, code, icon, path, parent_id, sort_order, is_leaf)
SELECT '调拨建议', 'pmc.transfer_suggestion', NULL, '/pmc/transfer-suggestions',
       (SELECT id FROM menus WHERE code = 'supply' LIMIT 1), 11, true
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE code = 'pmc.transfer_suggestion');

INSERT INTO role_menus (role_id, menu_id)
SELECT rm.role_id, dest.id
FROM role_menus rm
JOIN menus src ON src.id = rm.menu_id AND src.code = 'pmc.suggestion'
JOIN menus dest ON dest.code = 'pmc.transfer_suggestion'
WHERE NOT EXISTS (
  SELECT 1 FROM role_menus existing
  WHERE existing.role_id = rm.role_id AND existing.menu_id = dest.id
);
