-- 菜单文案：物流 → 物流订单；质检 → 质检验货；异常订单推送 → 异常订单
UPDATE "menus"
SET "name" = '物流订单'
WHERE "code" = 'logistics';

UPDATE "menus"
SET "name" = '质检验货'
WHERE "code" = 'quality';

UPDATE "menus"
SET "name" = '异常订单'
WHERE "code" = 'logistics.exception_push';
