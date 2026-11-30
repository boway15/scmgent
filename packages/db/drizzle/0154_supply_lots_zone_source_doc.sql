ALTER TABLE "inventory_supply_lots" ADD COLUMN IF NOT EXISTS "zone_code" varchar(40);
--> statement-breakpoint
ALTER TABLE "inventory_supply_lots" ADD COLUMN IF NOT EXISTS "source_doc_no" varchar(100);