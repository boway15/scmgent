-- 墨西哥、巴西并入欧洲区。站点原文保留，销售区域和履约区域改为 EU。
UPDATE "station_sales_region_maps"
SET "sales_region" = 'EU', "updated_at" = now()
WHERE "sales_region" IN ('MX', 'BR')
   OR "station" LIKE '%墨西哥%'
   OR "station" LIKE '%巴西%'
   OR lower("station") IN ('mexico', 'brazil');

UPDATE "warehouse_fulfillment_region_maps"
SET
  "fulfillment_region" = 'EU',
  "zone_code" = CASE
    WHEN "warehouse_code" ~ 'FBA|亚马逊|Tiktok|Walmart|Wayfair' THEN 'PLATFORM-EU'
    ELSE "zone_code"
  END,
  "stock_role" = CASE
    WHEN "warehouse_code" ~ 'FBA|亚马逊|Tiktok|Walmart|Wayfair' THEN 'platform_on_hand'
    ELSE "stock_role"
  END,
  "updated_at" = now()
WHERE "fulfillment_region" IN ('MX', 'BR')
   OR "warehouse_code" LIKE '%墨西哥%'
   OR "warehouse_code" LIKE '%巴西%';

UPDATE "sales_history"
SET "sales_region" = 'EU'
WHERE "sales_region" IN ('MX', 'BR')
   OR "station" LIKE '%墨西哥%'
   OR "station" LIKE '%巴西%'
   OR lower("station") IN ('mexico', 'brazil');
