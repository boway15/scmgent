# Task 6 报告

## 完成
- `inventory-query-service`：`filterItemsByCategoryKeys`（SKU `category` + `normalizeCategoryKey`）；`buildEmptyInventoryQueryListResponse`
- `procurement-ops-service`：同上 + `buildEmptyProcurementOpsListResponse`
- `inventory.ts`：query / procurement-ops 列表经 `resolveLogicalProjectGroupCategoryFilter`，`empty` 早退
- `download-exporters`：`inventory_query` / `inventory_procurement_ops` 解析 `projectGroups` → `categoryKeys`
- `InventoryQueryPage`：`useInventoryProjectGroupsParam` + `ProjectGroupSearchSelect` `source="scoped"`
- `ProcurementOpsPage`：同上

## 测试
`pnpm --filter @scm/web exec tsx --test server/lib/data-scope.test.ts server/lib/inventory-query-service.test.ts server/lib/procurement-ops-service.test.ts` — 24 pass

## Docker
已执行 `pnpm docker:up`

## 未做
无 commit；未动 Task 7（pools/transfer/unallocated）