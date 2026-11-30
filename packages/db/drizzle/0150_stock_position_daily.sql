-- 调拨明细日快照 + 库存统一事实表 + Phase 2 对比表
-- supply_lot_source 增加 stock_position（Phase 2 三池切读）

DO $$ BEGIN
  ALTER TYPE "public"."supply_lot_source" ADD VALUE IF NOT EXISTS 'stock_position';
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TYPE "public"."inventory_data_issue_type" ADD VALUE IF NOT EXISTS 'stale_source';
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TYPE "public"."inventory_data_issue_type" ADD VALUE IF NOT EXISTS 'unknown_follow_up_status';
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TYPE "public"."inventory_data_issue_type" ADD VALUE IF NOT EXISTS 'stage_source_mismatch';
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TYPE "public"."inventory_data_issue_type" ADD VALUE IF NOT EXISTS 'unassigned_transit';
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TYPE "public"."inventory_data_issue_type" ADD VALUE IF NOT EXISTS 'unknown_warehouse_zone';
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  ALTER TYPE "public"."inventory_data_issue_type" ADD VALUE IF NOT EXISTS 'unassigned_stock';
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "transfer_detail_snapshot_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "snapshot_date" date NOT NULL,
  "synced_at" timestamptz DEFAULT now() NOT NULL,
  "source" varchar(50) DEFAULT 'feishu-bitable' NOT NULL,
  "status" varchar(20) DEFAULT 'published' NOT NULL,
  "row_count" integer NOT NULL,
  "columns" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "transfer_detail_snapshot_runs_date_status_idx"
  ON "transfer_detail_snapshot_runs" ("snapshot_date", "status");

CREATE TABLE IF NOT EXISTS "transfer_detail_daily_snapshots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "snapshot_date" date NOT NULL,
  "sku_id" uuid,
  "sku_code" varchar(100) NOT NULL,
  "payload" jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "transfer_detail_daily_snapshots"
    ADD CONSTRAINT "transfer_detail_daily_snapshots_run_id_transfer_detail_snapshot_runs_id_fk"
    FOREIGN KEY ("run_id") REFERENCES "public"."transfer_detail_snapshot_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "transfer_detail_daily_snapshots"
    ADD CONSTRAINT "transfer_detail_daily_snapshots_sku_id_skus_id_fk"
    FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "transfer_detail_daily_snapshots_date_sku_code_idx"
  ON "transfer_detail_daily_snapshots" ("snapshot_date", "sku_code");
CREATE INDEX IF NOT EXISTS "transfer_detail_daily_snapshots_sku_code_date_idx"
  ON "transfer_detail_daily_snapshots" ("sku_code", "snapshot_date");
CREATE INDEX IF NOT EXISTS "transfer_detail_daily_snapshots_run_id_idx"
  ON "transfer_detail_daily_snapshots" ("run_id");

CREATE TABLE IF NOT EXISTS "stock_position_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "snapshot_date" date NOT NULL,
  "status" varchar(20) DEFAULT 'published' NOT NULL,
  "sources" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "row_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "stock_position_runs_date_status_idx"
  ON "stock_position_runs" ("snapshot_date", "status");

CREATE TABLE IF NOT EXISTS "stock_position_daily" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid,
  "snapshot_date" date NOT NULL,
  "sku_id" uuid,
  "sku_code" varchar(100) NOT NULL,
  "stage" varchar(40) NOT NULL,
  "location_code" varchar(100) NOT NULL,
  "location_basis" varchar(40) NOT NULL DEFAULT 'actual',
  "qty" integer NOT NULL DEFAULT 0,
  "available_at" date,
  "date_basis" varchar(40) NOT NULL DEFAULT 'unknown',
  "role" varchar(20) NOT NULL DEFAULT 'authority',
  "source" varchar(40) NOT NULL,
  "source_ref" varchar(200) NOT NULL DEFAULT '',
  "is_residual" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "stock_position_daily"
    ADD CONSTRAINT "stock_position_daily_run_id_stock_position_runs_id_fk"
    FOREIGN KEY ("run_id") REFERENCES "public"."stock_position_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "stock_position_daily"
    ADD CONSTRAINT "stock_position_daily_sku_id_skus_id_fk"
    FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "stock_position_daily_unique_idx"
  ON "stock_position_daily" (
    "snapshot_date",
    "sku_code",
    "stage",
    "location_code",
    "role",
    "source",
    "source_ref"
  );

CREATE INDEX IF NOT EXISTS "stock_position_daily_date_sku_idx"
  ON "stock_position_daily" ("snapshot_date", "sku_id");
CREATE INDEX IF NOT EXISTS "stock_position_daily_date_stage_idx"
  ON "stock_position_daily" ("snapshot_date", "stage", "role");

CREATE TABLE IF NOT EXISTS "stock_position_compare_daily" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "snapshot_date" date NOT NULL,
  "sku_id" uuid,
  "sku_code" varchar(100) NOT NULL,
  "warehouse_code" varchar(100) NOT NULL DEFAULT 'ALL',
  "old_effective_qty" integer NOT NULL DEFAULT 0,
  "new_effective_qty" integer NOT NULL DEFAULT 0,
  "old_stockout_date" date,
  "new_stockout_date" date,
  "old_suggested_qty" integer NOT NULL DEFAULT 0,
  "new_suggested_qty" integer NOT NULL DEFAULT 0,
  "old_health" varchar(20),
  "new_health" varchar(20),
  "diff_reason" varchar(40) NOT NULL DEFAULT 'other',
  "metrics" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "stock_position_compare_daily"
    ADD CONSTRAINT "stock_position_compare_daily_sku_id_skus_id_fk"
    FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "stock_position_compare_daily_unique_idx"
  ON "stock_position_compare_daily" ("snapshot_date", "sku_code", "warehouse_code");
CREATE INDEX IF NOT EXISTS "stock_position_compare_daily_date_reason_idx"
  ON "stock_position_compare_daily" ("snapshot_date", "diff_reason");
