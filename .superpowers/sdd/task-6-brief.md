### Task 6: 分仓明细 + 全链库存

**Files:**
- Modify: `apps/web/server/lib/inventory-query-service.ts` — `filterItemsByProjectGroups` 改为按 **SKU 类目 ∈ categoryKeys**（logical 已在路由展开）；或路由只传 `categoryKeys`
- Modify: `apps/web/server/lib/procurement-ops-service.ts`（及 list 入参）— 同样挂 categoryKeys
- Modify: `apps/web/server/routes/inventory.ts` — query / procurement-ops / export 走 helper
- Modify: `apps/web/server/lib/download-exporters.ts` — 对应 job
- Modify: `apps/web/src/pages/InventoryQueryPage.tsx`
- Modify: `apps/web/src/pages/ProcurementOpsPage.tsx`

- [ ] **Step 1: 改 `filterItemsByProjectGroups`（或重命名）**

```ts
async function filterItemsByCategoryKeys(
  items: InventoryQueryListItem[],
  categoryKeys?: string[],
): Promise<InventoryQueryListItem[]> {
  const wanted = new Set(categoryKeys ?? []);
  if (!wanted.size) return items;
  // load skuId/code → category（规范化 /），保留 category ∈ wanted
}
```

`empty` 时路由直接返回空，不必进 service。

- [ ] **Step 2: 两页 UI** 同 Task 5 挂 Select + 传参

- [ ] **Step 3: 导出带同一 `projectGroups` query**

- [ ] **Step 4: Commit（可选）**

---

