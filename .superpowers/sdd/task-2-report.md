# Task 2 Report: 国内 SKU 事实表

## Status

**DONE_WITH_CONCERNS**

## Summary

按 `task-2-brief.md` 在存销分析 schema 中新增 `inventorySalesDomesticSkus` 表定义，并添加 Drizzle SQL 迁移 `0161_inventory_sales_domestic_skus.sql` 与 journal 条目（idx 163）。

## Files Changed

| Path | Action |
|------|--------|
| `packages/db/src/schema/inventory-sales-analytics.ts` | Modified — 在 `inventorySalesCubeRows` 之后追加 `inventorySalesDomesticSkus` |
| `packages/db/drizzle/0161_inventory_sales_domestic_skus.sql` | Created — CREATE TABLE、FK、唯一索引与普通索引 |
| `packages/db/drizzle/meta/_journal.json` | Modified — 追加 idx 163，`tag`: `0161_inventory_sales_domestic_skus` |

## Unchanged (per brief)

- `apps/web/server/lib/inventory-sales-domestic.ts`（Task 1，已暂存）
- `packages/db/src/schema/index.ts`（已有 `export * from './inventory-sales-analytics'`，自动导出新表）
- 分析页、cube rebuild、spec

## Self-Review

### Drizzle schema

- 表名 `inventory_sales_domestic_skus`，列名与 brief 一致（10 列，无额外列）。
- `runId` → `inventorySalesCubeRuns.id`，`onDelete: 'cascade'`。
- `skuId` → `skus.id`（默认 `no action`）。
- 索引：`inventory_sales_domestic_skus_run_sku_uidx`（run_id, sku_id 唯一）、`inventory_sales_domestic_skus_run_idx`（run_id）。
- 复用既有 import（`uniqueIndex`, `index`, `skus` 等），无新增 import。

### SQL migration

- 与 brief 逐字一致：`IF NOT EXISTS`、`DO $$ ... duplicate_object` FK 模式、`statement-breakpoint` 分隔。

### Journal

- 变更前最后一项：`idx` 162，`tag` `0160_drop_inventory_data_issues_menu`。
- 已追加 brief 规定的 idx 163 条目；JSON 解析通过。

## Commit

**Skipped.** 本仓库未配置 `git.user.name` / `git.user.email`；按任务说明不得修改 git config，且提交会把已暂存的 Task 1 文件一并纳入。Task 2 相关文件保持**未暂存**（`git status`：`M` schema/journal，`??` 新 SQL）。

建议本地配置身份后仅暂存 Task 2 路径再提交：

```bash
git add packages/db/src/schema/inventory-sales-analytics.ts packages/db/drizzle/0161_inventory_sales_domestic_skus.sql packages/db/drizzle/meta/_journal.json
git commit -m "feat: add inventory sales domestic SKU snapshot"
```

## Verification

本任务无专用测试命令。已执行：

- `ReadLints` on `inventory-sales-analytics.ts` — 无报错
- `node -e` 校验 `_journal.json` 合法且末项为 idx 163
- 人工对照 brief 中 TypeScript / SQL / journal 片段

未运行：`pnpm docker:up`、数据库 migrate（仅 schema/SQL 交付）。

## Concerns

1. **未提交**：缺少 git author 配置，避免误含 Task 1 暂存区。
2. **未在 DB 上应用迁移**：需在后续任务或部署前执行 migrate。

## Handoff

下游（Task 3+）可通过 `@scm/db` 的 `inventorySalesDomesticSkus` 写入/查询国内 SKU 快照事实。