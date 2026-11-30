-- 下线库存「数据问题」菜单。表 inventory_data_issues 保留，不再由流水线写入。
DELETE FROM role_menus
WHERE menu_id IN (SELECT id FROM menus WHERE code = 'inventory.data_issues');

DELETE FROM menus WHERE code = 'inventory.data_issues';
