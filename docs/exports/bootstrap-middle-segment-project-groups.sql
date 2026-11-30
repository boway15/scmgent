BEGIN;

DELETE FROM project_group_source_maps;
DELETE FROM project_groups;

WITH cats AS (
  SELECT DISTINCT replace(trim(category), chr(92), '/') AS cat
  FROM skus
  WHERE category IS NOT NULL AND trim(category) <> ''
),
parsed AS (
  SELECT cat,
    CASE
      WHEN array_length(string_to_array(cat, '/'), 1) >= 3
        THEN array_to_string(
          (string_to_array(cat, '/'))[2:greatest(array_length(string_to_array(cat, '/'), 1) - 1, 1)],
          chr(92)
        )
      WHEN array_length(string_to_array(cat, '/'), 1) = 2
        THEN (string_to_array(cat, '/'))[2]
      ELSE NULL
    END AS mid
  FROM cats
),
keys AS (
  SELECT mid
  FROM parsed
  WHERE mid IS NOT NULL AND mid <> ''
  GROUP BY mid
),
numbered AS (
  SELECT
    mid,
    lpad((99 + row_number() OVER (ORDER BY mid))::text, 3, '0') AS code,
    mid AS name
  FROM keys
)
INSERT INTO project_groups (code, name, status)
SELECT code, name, 'active' FROM numbered;

WITH cats AS (
  SELECT DISTINCT replace(trim(category), chr(92), '/') AS cat
  FROM skus
  WHERE category IS NOT NULL AND trim(category) <> ''
),
parsed AS (
  SELECT cat,
    CASE
      WHEN array_length(string_to_array(cat, '/'), 1) >= 3
        THEN array_to_string(
          (string_to_array(cat, '/'))[2:greatest(array_length(string_to_array(cat, '/'), 1) - 1, 1)],
          chr(92)
        )
      WHEN array_length(string_to_array(cat, '/'), 1) = 2
        THEN (string_to_array(cat, '/'))[2]
      ELSE NULL
    END AS mid
  FROM cats
)
INSERT INTO project_group_source_maps (source_key, project_group_id, note)
SELECT p.cat, g.id, 'bootstrap:middle-segment'
FROM parsed p
JOIN project_groups g ON g.name = p.mid AND g.status = 'active'
WHERE p.mid IS NOT NULL AND p.mid <> '';

COMMIT;

SELECT COUNT(*) AS groups FROM project_groups;
SELECT COUNT(*) AS maps FROM project_group_source_maps;
SELECT
  (SELECT COUNT(*) FROM (
    SELECT DISTINCT replace(trim(category), chr(92), '/') AS cat
    FROM skus WHERE category IS NOT NULL AND trim(category) <> ''
  ) c
  LEFT JOIN project_group_source_maps m ON m.source_key = c.cat
  WHERE m.id IS NULL
  ) AS still_unmapped;
