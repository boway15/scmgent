# Task 7 报告

## 完成
- 抽取 `readProjectGroupsQuery` → `apps/web/server/lib/project-group-query.ts`；`inventory.ts` 改引用
- 三池/调拨/未定仓路由：`resolveRequestProjectGroupScope` + `resolveLogicalProjectGroupCategoryFilter`；`empty` 返空列表
- Service：`inventory-supply-lot-summary|sync`、`inventory-dest-allocation-store` SQL 增 `skuCategoryKeysInCondition`
- 调拨快照内存过滤增 `categoryKeys`；`data-scope` 增 `isSkuIdInProjectGroupCategoryFilter`（批次/未定仓 `skuId`）
- 导出：`download-exporters` pools 两类支持 `empty`
- UI：`InventoryPoolsPage`、`TransferDetailPage`、`InventoryUnallocatedPage` + 抽屉传 `projectGroups`

## 验证
- `tsx --test server/lib/data-scope.test.ts` 20/20
- `pnpm docker:up` web/cron Healthy

## 建议手测
库存明细 / 调拨明细 / 待补目的仓：选项目组后列表与导出一致；抽屉批次随 URL 项目组过滤