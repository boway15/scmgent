CREATE TABLE IF NOT EXISTS "project_groups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "code" varchar(200) NOT NULL,
  "name" varchar(200) NOT NULL,
  "status" varchar(20) DEFAULT 'active' NOT NULL,
  "merged_into_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "project_groups"
    ADD CONSTRAINT "project_groups_merged_into_id_project_groups_id_fk"
    FOREIGN KEY ("merged_into_id") REFERENCES "public"."project_groups"("id")
    ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_groups_code_idx" ON "project_groups" ("code");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_groups_status_idx" ON "project_groups" ("status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_group_source_maps" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "source_key" varchar(200) NOT NULL,
  "project_group_id" uuid NOT NULL,
  "note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "project_group_source_maps"
    ADD CONSTRAINT "project_group_source_maps_project_group_id_project_groups_id_fk"
    FOREIGN KEY ("project_group_id") REFERENCES "public"."project_groups"("id")
    ON DELETE restrict ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_group_source_maps_source_key_idx"
  ON "project_group_source_maps" ("source_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_group_source_maps_group_idx"
  ON "project_group_source_maps" ("project_group_id");
--> statement-breakpoint
-- Bootstrap: distinct skus.project_group → identity 逻辑组 + 源键映射（code=name=source_key）
INSERT INTO "project_groups" ("code", "name", "status")
SELECT DISTINCT trim(s.project_group), trim(s.project_group), 'active'
FROM "skus" s
WHERE s.project_group IS NOT NULL
  AND trim(s.project_group) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM "project_groups" g WHERE g.code = trim(s.project_group)
  );
--> statement-breakpoint
INSERT INTO "project_group_source_maps" ("source_key", "project_group_id", "note")
SELECT DISTINCT trim(s.project_group), g.id, 'bootstrap identity'
FROM "skus" s
JOIN "project_groups" g ON g.code = trim(s.project_group)
WHERE s.project_group IS NOT NULL
  AND trim(s.project_group) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM "project_group_source_maps" m WHERE m.source_key = trim(s.project_group)
  );
--> statement-breakpoint
-- 将无法匹配逻辑 code 的旧 scope 尽量对齐到已有 code（identity 后源键=code，多数已匹配）
-- 无法匹配的行保留原值，由管理端重配
UPDATE "user_data_scopes" uds
SET "value" = g.code
FROM "project_groups" g
WHERE uds.dimension = 'project_group'
  AND uds.value = g.code;
--> statement-breakpoint
INSERT INTO menus (name, code, icon, path, parent_id, sort_order, is_leaf)
SELECT '项目组', 'system.project_groups', 'Settings', '/system/project-groups',
       (SELECT id FROM menus WHERE code = 'system' LIMIT 1), 15, true
WHERE NOT EXISTS (SELECT 1 FROM menus WHERE code = 'system.project_groups');
--> statement-breakpoint
INSERT INTO role_menus (role_id, menu_id)
SELECT r.id, m.id
FROM roles r
JOIN menus m ON m.code = 'system.project_groups'
WHERE r.code = 'super_admin'
  AND NOT EXISTS (
    SELECT 1 FROM role_menus rm WHERE rm.role_id = r.id AND rm.menu_id = m.id
  );
