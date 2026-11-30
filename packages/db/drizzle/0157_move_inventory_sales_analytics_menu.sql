-- 存销分析挪到「库存运营」下，紧挨库存概览下方
UPDATE "menus"
SET
  "parent_id" = (SELECT "id" FROM "menus" WHERE "code" = 'inventory' LIMIT 1),
  "sort_order" = 25,
  "name" = '存销分析',
  "path" = '/data/inventory-sales-analytics',
  "is_leaf" = true
WHERE "code" = 'data.inventory_sales_analytics';
