-- 日销宽表粒度改为 SKU + 日期 + 平台 + 站点 + 仓库。
-- 旧唯一索引不含仓库，同一站点下的不同仓库无法并存。
-- NULLS NOT DISTINCT：仓库或平台为空时仍按一行覆盖，避免重复插入。

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY sku_id, sale_date, channel, station, warehouse_code
      ORDER BY created_at DESC, id DESC
    ) AS rn
  FROM sales_history
)
DELETE FROM sales_history AS sh
USING ranked AS r
WHERE sh.id = r.id
  AND r.rn > 1;

DROP INDEX IF EXISTS "sales_history_sku_date_channel_station_unique_idx";

ALTER TABLE "sales_history"
  ADD CONSTRAINT "sales_history_sku_date_channel_station_warehouse_key"
  UNIQUE NULLS NOT DISTINCT ("sku_id", "sale_date", "channel", "station", "warehouse_code");
