# 存销 SKU 抽屉三段库存 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 存销分析 SKU 抽屉保留各仓存销对比，并增加与库存明细一致的三段库存 + 未匹配（未定仓）。

**Architecture:** 抽取共享 `SupplyPoolSections`（表头/行/三段区块）；存销抽屉拉 `getSupplyLots`×3 与 `getUnallocatedSupply`；对账默认折叠。

**Tech Stack:** React、TanStack Query、现有 `InventoryPoolsSkuDrawer` / pools API。

---

### Task 1: 抽取共享三段库存区块

**Files:** Create `apps/web/src/components/inventory-pool-lot-tables.tsx`；Modify `InventoryPoolsSkuDrawer.tsx`

- [ ] 抽出 PoolLotTableHead / PoolLotRow / SupplyPoolSections
- [ ] 库存明细抽屉改为调用共享组件

### Task 2: 改造存销 SkuDetailDialog

**Files:** `InventorySalesAnalyticsPage.tsx`

- [ ] 页头含 SKU + 时间轴链接；加宽 max-w-xl
- [ ] 上半存销表；下半 SupplyPoolSections；未匹配表；对账 `<details>`

### Task 3: Docker 重建验收

- [ ] `docker compose build web` + up；抽屉三段与未匹配可见
