CREATE TABLE IF NOT EXISTS "inventory_sales_domestic_skus" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "sku_id" uuid NOT NULL,
  "sku_code" varchar(64) NOT NULL,
  "product_scope" varchar(32) NOT NULL,
  "lifecycle" varchar(64),
  "sales_country" varchar(64),
  "qty_domestic_unshipped" integer NOT NULL,
  "network_sales_30d" integer NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inventory_sales_domestic_skus"
    ADD CONSTRAINT "inventory_sales_domestic_skus_run_id_inventory_sales_cube_runs_id_fk"
    FOREIGN KEY ("run_id") REFERENCES "public"."inventory_sales_cube_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inventory_sales_domestic_skus"
    ADD CONSTRAINT "inventory_sales_domestic_skus_sku_id_skus_id_fk"
    FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_sales_domestic_skus_run_sku_uidx"
  ON "inventory_sales_domestic_skus" ("run_id", "sku_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_sales_domestic_skus_run_idx"
  ON "inventory_sales_domestic_skus" ("run_id");