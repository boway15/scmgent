-- 加速库存概览分类：开放预警按 SKU 取数，避免全表扫已处理历史行
CREATE INDEX IF NOT EXISTS "stock_alerts_open_sku_idx"
  ON "stock_alerts" ("sku_id")
  WHERE "is_resolved" = false;
