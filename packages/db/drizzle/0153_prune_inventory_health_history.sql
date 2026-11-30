-- 健康快照历史曾只插不删，膨胀到百万级会拖垮库存概览分类。
-- 仅保留每个 SKU×仓最新一行；后续由 saveHealthSnapshots 写入后清理旧行。
WITH keep AS (
  SELECT DISTINCT ON (sku_id, warehouse_code) id
  FROM inventory_health_snapshots
  ORDER BY sku_id, warehouse_code, computed_at DESC
)
DELETE FROM inventory_health_snapshots h
WHERE NOT EXISTS (SELECT 1 FROM keep k WHERE k.id = h.id);
