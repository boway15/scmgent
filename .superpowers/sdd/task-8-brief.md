### Task 8: 主工具栏清除校准 UI

**Files:**
- Modify: `apps/web/src/components/ForecastHorizonPanel.tsx`（或详情页工具条）
- Modify: `apps/web/src/components/ForecastCalibrationImportDialog.tsx`（保留弹窗内整版撤销，或改为调用同一 hook）
- Modify: `apps/web/src/pages/SalesForecastVersionDetailPage.tsx`

- [ ] **Step 1: 草稿详情主工具栏增加「清除校准」**

两种确认：

1. 清除本版全部  
2. 清除当前筛选结果（把 horizon 当前 filters 传给 API）

流程同现有 preview → confirm → commit。

已发布：不渲染。

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/components/ForecastHorizonPanel.tsx apps/web/src/components/ForecastCalibrationImportDialog.tsx apps/web/src/pages/SalesForecastVersionDetailPage.tsx apps/web/src/lib/api.ts
git commit -m "feat: expose scoped calibration clear on forecast draft toolbar"
```

---

