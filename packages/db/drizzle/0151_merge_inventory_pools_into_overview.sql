-- 供给池并入库存查询：角色授权迁到 inventory.overview，再删 inventory.pools

INSERT INTO role_menus (role_id, menu_id)
SELECT DISTINCT rm.role_id, keep.id
FROM role_menus rm
JOIN menus old ON old.id = rm.menu_id
JOIN menus keep ON keep.code = 'inventory.overview'
WHERE old.code = 'inventory.pools'
ON CONFLICT (role_id, menu_id) DO NOTHING;

DELETE FROM role_menus
WHERE menu_id IN (SELECT id FROM menus WHERE code = 'inventory.pools');

DELETE FROM menus WHERE code = 'inventory.pools';
