-- 历史销售预测版本名称统一为 yyyy-mm-三位序号（按站点 + 开始月 + 创建时间排序）。
-- 无 start_month 时回填为创建日（Asia/Shanghai）所在月。

UPDATE "sales_forecast_versions" AS v
SET
  "start_month" = to_char(v."created_at" AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM'),
  "updated_at" = NOW()
WHERE v."start_month" IS NULL
   OR btrim(v."start_month") = ''
   OR v."start_month" !~ '^\d{4}-\d{2}$';

WITH ranked AS (
  SELECT
    v."id",
    v."version_name" AS old_name,
    v."start_month" AS month_key,
    ROW_NUMBER() OVER (
      PARTITION BY COALESCE(NULLIF(upper(btrim(v."station")), ''), '__NULL__'), v."start_month"
      ORDER BY v."created_at" ASC, v."id" ASC
    ) AS seq
  FROM "sales_forecast_versions" AS v
  WHERE v."start_month" ~ '^\d{4}-\d{2}$'
),
planned AS (
  SELECT
    "id",
    old_name,
    month_key || '-' || lpad(seq::text, 3, '0') AS new_name
  FROM ranked
)
UPDATE "sales_forecast_versions" AS v
SET
  "version_name" = p.new_name,
  "updated_at" = NOW()
FROM planned AS p
WHERE v."id" = p."id"
  AND v."version_name" IS DISTINCT FROM p.new_name;
