-- 数据分析改名为数据预测，并排在库存运营之后。
-- 销售分析看板改名为趋势看板；销量历史改名为销售历史。
-- 二级顺序：趋势看板、销售预测、需求计划-周、销售历史、商品主数据。

UPDATE menus SET name = '数据预测', sort_order = 15 WHERE code = 'data';
UPDATE menus SET name = '趋势看板', sort_order = 10 WHERE code = 'data.sales_analytics';
UPDATE menus SET name = '销售预测', sort_order = 20 WHERE code = 'data.forecast';
UPDATE menus SET name = '需求计划-周', sort_order = 30 WHERE code = 'data.demand_plan';
UPDATE menus SET name = '销售历史', sort_order = 40 WHERE code = 'data.sales';
UPDATE menus SET name = '商品主数据', sort_order = 50 WHERE code = 'data.products';
