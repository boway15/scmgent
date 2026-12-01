# Task 8 报告

## §7 验收清单
1–6：URL/下拉/权限/切签 — 前序 Task 已覆盖，审计无回退。
7：六 Tab 列表+导出均 `resolveRequestProjectGroupScope` + `resolveLogicalProjectGroupCategoryFilter`（含 pools `empty` 短路）；调拨无独立导出。

## 补洞
- `GET /inventory/overview/:skuId/trend`：补逻辑项目组交集校验（与 SKU 详情一致）。

## 测试
- `data-scope.test.ts`：20 pass
- `inventory-project-groups-url.test.ts`：8 pass

## Docker
- `pnpm docker:up` 完成；`scm-agent-web-1` **Healthy**

## Spec
- 状态已改为 **已实现**；未 commit。

## Final review（2026-11-27）
- `GET /api/me/project-groups` 增加 `requireMenu('inventory.overview')`（未登录仍 401；无菜单 403）。
- `InventoryQueryPage` / `ProcurementOpsPage` 项目组标签文案与其它库存 Tab 对齐：`项目组（可多选，不选为全部）`。
- 测试：`node --test` 复跑上述两文件 → 28 pass。
- Docker：`pnpm docker:up` 完成，web **Healthy**。
- 未 commit；浏览器冒烟由用户自验。