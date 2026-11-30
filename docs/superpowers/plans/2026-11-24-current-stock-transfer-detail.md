# 库存统一事实表 Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 接入飞书调拨明细，并按「阶段 × 位置」发布 `stock_position_daily`（权威行 + 对照行）。补货 / 预警 / 三池本阶段仍读库存周转；Phase 2 再开关切读。

**Architecture:** 调拨明细沿用库存查询日快照模式（视图 `vewnE7iSY4`）。纯函数从库存查询、调拨明细、采购跟单写出权威阶段行；周转 / 全链写出 `role=reference` 对照行。一件货只进一个阶段。

**Tech Stack:** PostgreSQL、Drizzle、Hono、React、TanStack Query、Node `tsx --test`、Compose cron sidecar。

## Global Constraints

- 阶段：`factory_pending` / `factory_wip` / `factory_ready` / `transit` / `overseas` / `platform` / `excluded`。
- 海外仓 / 平台仓只读当日已发布库存查询快照。列前缀 `海外仓库存_`、后缀非 `合计`。仓名经 `classifyWarehouseZone` / `warehouse_fulfillment_region_maps.zone_code`：`overseas_on_hand` → `overseas`，`platform_on_hand` → `platform`；`ocean_transit` / `domestic_unshipped` / `return_sample` → `excluded`；无法归类 → `excluded` + `location_code=UNKNOWN` 并出工单。
- 同一 SKU 多行时，每个仓库列取最大值，不把多行相加。
- 在途只读调拨明细（表 `tblGAdexKRQdDIzA`，视图 `vewnE7iSY4`；env 可覆盖）。按视图拉取，不再用状态二次过滤。目的仓可映射 → `location_basis=actual`；否则 `UNASSIGNED` + `unassigned`。
- 国内工厂只读采购跟单镜像。复用 `resolveFeishuFollowUpStatus` / `resolveFollowUpOpenQty`。完结单据不计；未发用未调拨数量；在途跟单不进本表在途（在途只来自调拨明细）。
- 三个权威源齐全 → run `published`；缺任一 → `partial`，缺失阶段不写、不沿用旧值。
- 定时：调拨明细 `30 7 * * *`；事实表在每日流水线 `warehouse_stock_facts` 之后构建。
- 本 Phase 不改 `resolveInventoryPosition` / `syncInventorySupplyLots` 默认读路径。

## 文件职责

| 文件 | 职责 |
|------|------|
| `apps/web/server/lib/stock-position.ts` | 阶段 × 位置纯函数 |
| `apps/web/server/lib/stock-position-build.ts` | 读三源 + 对照源并发布 |
| `packages/db/src/schema/inventory.ts` | 调拨明细快照、`stock_position_*`、对比表 |
| `packages/db/drizzle/0150_stock_position_daily.sql` | 迁移 |
| `apps/web/server/lib/transfer-detail-*.ts` | 调拨明细按视图拉取 |
| `apps/web/server/routes/inventory-current-stock.ts` | 只读列表 |
| `apps/web/src/pages/CurrentStockPage.tsx` | 当前库存 Tab |

Phase 2 / 3 见 Cursor plan「库存统一事实表三阶段」。

---

### Task 1: 调拨明细列解析 + 阶段纯函数

**Files:** `apps/web/server/lib/stock-position.ts` + `.test.ts`

- [x] `resolveTransferDetailColumns`
- [x] 海外 / 平台 / excluded 从查询行
- [x] 在途从调拨行
- [x] 工厂阶段从跟单
- [x] `assembleStockPositionRows` 汇总权威 + 对照

### Task 2: Schema 0150

- [x] `transfer_detail_snapshot_runs` / `transfer_detail_daily_snapshots`
- [x] `stock_position_runs` / `stock_position_daily`
- [x] `stock_position_compare_daily`（Phase 2 对比用，一并建表）

### Task 3: 调拨明细拉取

- [x] 按视图拉取、发布日快照、cron、task 路由

### Task 4: 构建与流水线

- [x] `buildStockPosition` + 流水线步骤 + 手动 task
- [x] 数据问题 5 类工单

### Task 5: 当前库存页

- [x] Tab + API：按阶段权威数 / 对照数

### Task 6: 文档

- [x] `scm-demand-supply-inventory-logic.md` 数据来源表补充调拨明细与事实表
