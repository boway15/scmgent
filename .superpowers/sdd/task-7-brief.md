### Task 7: 按筛选批量清校准

**Files:**
- Modify: `apps/web/server/lib/forecast-calibration-import.ts`
- Modify: `apps/web/server/lib/forecast-calibration-import.test.ts`
- Modify: `apps/web/server/routes/sales-forecast.ts`

**Interfaces:**
- Extends `clearForecastVersionCalibrations(input: { versionId; commit; filters?: CalibrationClearFilters })`
- `CalibrationClearFilters = { skuCode?; platforms?; salesRegions?; projectGroups?; profileSegment?; monthLabels? }`

- [ ] **Step 1: Failing test for filter predicate**

```ts
it('builds AND filters for platform and month', () => {
  const where = buildCalibrationClearConditions('v1', {
    platforms: ['AMAZON'],
    monthLabels: ['2026-12'],
  });
  // 用 sql 字符串或导出的 normalizeFilters 断言
  assert.deepEqual(normalizeCalibrationClearFilters({ platforms: ['amazon'], monthLabels: ['2026-12'] }), {
    platforms: ['AMAZON'],
    monthLabels: ['2026-12'],
  });
});
```

- [ ] **Step 2: Implement filter where**

在原 `calibrationClearWhere` 上追加：

- `platforms` → `inArray(platform, ...)` 且仍 `ne(platform,'ALL')`
- `salesRegions` → `inArray(salesRegion, ...)`
- `monthLabels` → `(year,month) in ...`
- `skuCode` → join skus + ilike/eq code
- `projectGroups` → join skus + project_group 过滤（复用现有 project group filter helper）
- `profileSegment` → `eq(profileSegment, ...)`

preview/commit 共用 where；审计 detail 写入 `filters` 与 `cleared`。

- [ ] **Step 3: Route body 解析 filters JSON**

- [ ] **Step 4: Commit**

```bash
git add apps/web/server/lib/forecast-calibration-import.ts apps/web/server/lib/forecast-calibration-import.test.ts apps/web/server/routes/sales-forecast.ts
git commit -m "feat: support filtered forecast calibration clear"
```

---

