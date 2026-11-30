# 库存三类口径对齐 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or subagent-driven-development task-by-task.

**Goal:** 对外统一为「海外库存 / 在途 / 国内未发」；收紧跟单白名单与调拨已上架过滤；补调拨明细查看页。

**Architecture:** 权威仍写 `stock_position_daily`（保留 `overseas`/`platform` stage）；读侧与 UI 合计为海外库存。国内未发用跟单状态白名单；在途构建时跳过运输状态=已上架（快照保留）。新增调拨明细只读 API + Tab 页。

**Tech Stack:** Hono、React、Drizzle、Node `tsx --test`

## Global Constraints

- 国内未发白名单：待入库、部分入库、生产中
- 部分入库数量：未入库数量；待入库/生产中：未调拨口径
- 已上架：不进权威在途；快照/页面可见可筛
- 海外库存 = overseas + platform；API 兼容旧字段

---

### Task 1: 国内未发白名单 + 数量

**Files:** `procurement-feishu-supply.ts` + test；`stock-position.ts` + test

- [x] 白名单与 `resolveDomesticUnshippedQty`
- [x] `authorityRowsFromFollowUp` 只用白名单
- [x] 测试通过

### Task 2: 在途剔除已上架

**Files:** `stock-position.ts` + `stock-position-build.ts` + test

- [x] `isTransferShelved` / 列别名
- [x] 构建 transfer authority 时跳过已上架
- [x] 测试通过

### Task 3: 当前库存 API/UI

**Files:** `inventory-current-stock.ts`；`CurrentStockPage.tsx`；`api.ts`

- [x] `qtyOverseasStock`；文案三列

### Task 4: 调拨明细查看页

**Files:** routes + snapshot list API；`TransferDetailPage.tsx`；`InventoryMergedPages.tsx`；`api.ts`

- [x] dates/list API；默认筛未上架；已上架灰显

### Task 5: 文档与回归

- [x] 更新业务文档要点；跑相关单测
