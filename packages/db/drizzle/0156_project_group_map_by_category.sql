-- 映射键改为商品主数据完整类目路径（规范化为 /）
-- 用 skus.project_group（中间段）对齐已有逻辑组 code，写入完整 category 作为 source_key
--> statement-breakpoint
DELETE FROM "project_group_source_maps";
--> statement-breakpoint
INSERT INTO "project_group_source_maps" ("source_key", "project_group_id", "note")
SELECT DISTINCT ON (replace(trim(s.category), '\', '/'))
  replace(trim(s.category), '\', '/'),
  g.id,
  'migrate category path'
FROM "skus" s
JOIN "project_groups" g
  ON g.code = trim(s.project_group)
 AND g.status = 'active'
WHERE s.category IS NOT NULL
  AND trim(s.category) <> ''
  AND s.project_group IS NOT NULL
  AND trim(s.project_group) <> ''
ORDER BY replace(trim(s.category), '\', '/'), g.id;
