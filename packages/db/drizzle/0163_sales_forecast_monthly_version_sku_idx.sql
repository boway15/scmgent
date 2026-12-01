-- 月预测按版本读取时，唯一索引以 sku_id 开头，version_id 在最后，Bitmap Scan 会扫完整棵索引。
CREATE INDEX IF NOT EXISTS "sales_forecast_monthly_version_sku_idx"
  ON "sales_forecast_monthly" ("version_id", "station", "sku_id")
  WHERE "version_id" IS NOT NULL;
