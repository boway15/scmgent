### Task 4: 详情页撤回 + 下线合入入口

**Files:**
- Modify: `apps/web/src/pages/SalesForecastVersionDetailPage.tsx`
- Modify: `apps/web/src/lib/api.ts`（`unpublishSalesForecastVersion`）
- Modify: `apps/web/src/pages/HelpCenterPage.tsx`（去掉合入主路径说明）

- [ ] **Step 1: Add API client**

```ts
unpublishSalesForecastVersion: (id: string) =>
  request(`/api/sales-forecast-versions/${id}/unpublish`, { method: 'POST', body: '{}' }),
```

- [ ] **Step 2: UI**

- 已发布正式版显示「撤回为草稿」按钮；确认文案：`撤回后补货将不再使用本版，确认？`
- 删除 / 隐藏「合入当前生效预测」及 `mergeToPublished` 主按钮；护栏分支里的 merge 同步去掉。
- 回测草稿保持「不可发布」提示，并注明「不占用正式月名额」。

- [ ] **Step 3: Manual check list in commit message / QA note** — 无前端单测框架则用手工：草稿有发布、已发布有撤回、回测无撤回。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/pages/SalesForecastVersionDetailPage.tsx apps/web/src/lib/api.ts apps/web/src/pages/HelpCenterPage.tsx
git commit -m "feat: add forecast unpublish and remove merge-into-published entry"
```

---

