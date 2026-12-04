### Task 6: 「重新全量预测」API + 详情按钮

**Files:**
- Modify: `apps/web/server/routes/sales-forecast.ts`
- Modify: `apps/web/server/lib/forecast-baseline-task.ts`（透传 `preserveCalibrations` / `existingVersionId`）
- Modify: `apps/web/src/lib/api.ts`
- Modify: `apps/web/src/pages/SalesForecastVersionDetailPage.tsx`

- [ ] **Step 1: Route `POST /sales-forecast-versions/:id/regenerate`**

校验：version 存在、`status==='draft'`、正式月（回测可另议：允许同草稿重算也 preserve）、非 pipeline busy。

```ts
const taskInput = {
  existingVersionId: version.id,
  forceNewVersion: false,
  preserveCalibrations: true,
  monthCount: /* 从现有行或默认地平线 */,
  startMonth: version.startMonth,
  excludeAccessories: version.excludeAccessories,
  createdBy: user.id,
  versionName: version.versionName,
};
```

审计 `sales_forecast.generate_baseline` detail 含 `mode: 'regen'`。

- [ ] **Step 2: UI「重新全量预测」**

仅草稿显示；确认文案：`将按最新销量重算系统预测，保留已有校准值。确定？`  
成功后 toast/摘要展示 `regenSummary`。

- [ ] **Step 3: Commit**

```bash
git add apps/web/server/routes/sales-forecast.ts apps/web/server/lib/forecast-baseline-task.ts apps/web/src/lib/api.ts apps/web/src/pages/SalesForecastVersionDetailPage.tsx
git commit -m "feat: add regenerate-full forecast action on draft versions"
```

---

