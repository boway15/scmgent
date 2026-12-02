-- 健康快照只应保留每个 SKU×仓最新一行。历史「先插后删」失败留下约 3× 冗余。
-- 1) 去重  2) 唯一索引，配合应用侧 upsert，避免再次膨胀。

WITH keep AS (
  SELECT DISTINCT ON (sku_id, warehouse_code) id
  FROM inventory_health_snapshots
  ORDER BY sku_id, warehouse_code, computed_at DESC, id DESC
)
DELETE FROM inventory_health_snapshots h
WHERE NOT EXISTS (SELECT 1 FROM keep k WHERE k.id = h.id);

CREATE UNIQUE INDEX IF NOT EXISTS "inventory_health_snapshots_sku_wh_unique_idx"
  ON "inventory_health_snapshots" ("sku_id", "warehouse_code");
