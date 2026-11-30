-- 下线产品成本核算（采购成本分析）：菜单、业务表与枚举
DELETE FROM role_menus
WHERE menu_id IN (SELECT id FROM menus WHERE code = 'procurement.costing');

DELETE FROM menus WHERE code = 'procurement.costing';

DROP TABLE IF EXISTS costing_bom_lines CASCADE;
DROP TABLE IF EXISTS costing_extract_runs CASCADE;
DROP TABLE IF EXISTS costing_attachments CASCADE;
DROP TABLE IF EXISTS costing_factory_fee_rates CASCADE;
DROP TABLE IF EXISTS material_price_book CASCADE;
DROP TABLE IF EXISTS costing_factories CASCADE;
DROP TABLE IF EXISTS costing_regions CASCADE;
DROP TABLE IF EXISTS costing_projects CASCADE;

DROP TYPE IF EXISTS costing_bom_confidence;
DROP TYPE IF EXISTS costing_extract_run_status;
DROP TYPE IF EXISTS costing_attachment_kind;
DROP TYPE IF EXISTS costing_project_status;
