CREATE TABLE IF NOT EXISTS "inventory_sales_region_summary" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "sku_id" uuid NOT NULL,
  "sku_code" varchar(64) NOT NULL,
  "region" varchar(20) NOT NULL,
  "warehouse_count" integer DEFAULT 0 NOT NULL,
  "qty_available" integer DEFAULT 0 NOT NULL,
  "qty_in_transit" integer DEFAULT 0 NOT NULL,
  "effective_qty" integer DEFAULT 0 NOT NULL,
  "sales_7d" integer DEFAULT 0 NOT NULL,
  "sales_14d" integer DEFAULT 0 NOT NULL,
  "sales_30d" integer DEFAULT 0 NOT NULL,
  "avg_daily_30d" double precision,
  "on_hand_cover_days" double precision,
  "cover_days" double precision,
  "sell_through_30d" double precision,
  "min_warehouse_cover_days" double precision,
  "max_warehouse_cover_days" double precision,
  "min_warehouse_code" varchar(32),
  "max_warehouse_code" varchar(32),
  "region_lead_days" integer,
  "stock_source" varchar(32) DEFAULT 'cube_rows' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inventory_sales_region_summary"
    ADD CONSTRAINT "inventory_sales_region_summary_run_id_inventory_sales_cube_runs_id_fk"
    FOREIGN KEY ("run_id") REFERENCES "public"."inventory_sales_cube_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inventory_sales_region_summary"
    ADD CONSTRAINT "inventory_sales_region_summary_sku_id_skus_id_fk"
    FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_sales_region_summary_run_sku_region_uidx"
  ON "inventory_sales_region_summary" ("run_id", "sku_id", "region");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_sales_region_summary_run_sku_idx"
  ON "inventory_sales_region_summary" ("run_id", "sku_id");
