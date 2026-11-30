# 存销分析页 UI 打磨 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 按 `docs/superpowers/specs/2026-11-27-inventory-sales-analytics-ui-polish-design.md` 统一存销分析页布局对齐与数字排版，不改业务逻辑。

**Architecture:** 仅改 `InventorySalesAnalyticsPage.tsx` 内联样式与 KPI 短标签；筛选/表格/抽屉共用同一套数字与 padding 约定。

**Tech Stack:** React、Tailwind、现有 `DataQuery*` / `Card` 组件。

---

### Task 1: 筛选栏与页头对齐

**Files:** `apps/web/src/pages/InventorySalesAnalyticsPage.tsx`

- [x] `FilterMultiSelect` 标签改为与 `DataQueryField` 一致（`gap-1` / `text-sm text-text-sub`），触发器 `h-9` + 合理 `min-w`
- [x] 操作按钮（查询/清除/导出）包成一组，与筛选项底对齐
- [x] PageHeader 右侧快照与主按钮垂直居中

### Task 2: KPI 四卡等高与短标签

**Files:** 同上（`CommandTotals`）

- [x] 短标签 + tip 保留长说明
- [x] `items-stretch`、卡内 flex、`font-numeric tabular-nums`、副文案 `line-clamp-2`

### Task 3: 归类表 / 明细表 / 抽屉数字对齐

**Files:** 同上（`BreakdownPanel`、明细 table、`SkuDetailDialog`）

- [x] 统一 `px-3 py-2`、数字列右齐 + `font-numeric`
- [x] 明细标题行 checkbox 与 CardTitle 基线对齐

### Task 4: 验收与 Docker 重建

- [x] 目视检查布局；`pnpm docker:up`（或仅 build web）后确认 Up
