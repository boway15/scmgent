### Task 7: 库存明细 / 调拨 / 未定仓

**Files:**
- Modify: `apps/web/server/routes/inventory-pools.ts`
- Modify: `apps/web/server/lib/inventory-supply-lot-summary.ts` / `inventory-supply-lot-sync.ts` — filters 增 `categoryKeys` 或在 SQL 侧 AND 类目条件
- Modify: `apps/web/server/routes/inventory-transfer-detail.ts` + `transfer-detail-snapshot.ts`
- Modify: `apps/web/server/routes/inventory-unallocated.ts` + `inventory-dest-allocation-store.ts`
- Modify: `apps/web/src/pages/InventoryPoolsPage.tsx`
- Modify: `apps/web/src/pages/TransferDetailPage.tsx`
- Modify: `apps/web/src/pages/InventoryUnallocatedPage.tsx`
- Modify: exporters 中 pools / transfer / unallocated（若有）

- [ ] **Step 1: 各路由统一样板**

```ts
const logicalCodes = readProjectGroupsQuery(c); // 抽到 data-scope 或 shared query util 避免复制
const scope = await resolveRequestProjectGroupScope(c);
const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
  scope,
  logicalCodes,
});
if (empty) return c.json({ items: [], total: 0, page, pageSize });
// filters: { ..., projectGroupScope: scope, categoryKeys }
```

将 `readProjectGroupsQuery` 从 `inventory.ts` **抽到** `apps/web/server/lib/project-group-query.ts`（或 `data-scope.ts`）供多路由复用。

- [ ] **Step 2: 详情/抽屉** — 已有 `isSkuIdInProjectGroupScope` 保留；若 URL 带 `projectGroups`，额外要求该 SKU 类目 ∈ categoryKeys，否则 404/空

- [ ] **Step 3: 三页 UI** 挂同一 hook + Select

- [ ] **Step 4: Commit（可选）**

---

