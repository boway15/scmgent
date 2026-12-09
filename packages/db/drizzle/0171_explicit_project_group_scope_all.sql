-- 未配置项目组范围的非超级管理员，上线时记为显式「全部」（*）。
-- 超级管理员靠角色绕过，不写 *。已有具体编号的用户不动。
INSERT INTO "user_data_scopes" ("user_id", "dimension", "value")
SELECT u."id", 'project_group', '*'
FROM "users" u
JOIN "roles" r ON r."id" = u."role_id"
WHERE r."code" <> 'super_admin'
  AND NOT EXISTS (
    SELECT 1
    FROM "user_data_scopes" s
    WHERE s."user_id" = u."id"
      AND s."dimension" = 'project_group'
  );
