# Task 7 Report: 按筛选批量清校准

## Done

- **`CalibrationClearFilters`** + `normalizeCalibrationClearFilters` / `buildCalibrationClearConditions`
- **`clearForecastVersionCalibrations`**：可选 `filters`；preview/commit 共用 where；SKU/项目组条件时 join `skus`；commit 按 id 批量 UPDATE
- **Route**：`calibration-clear/preview|commit` 解析 JSON body 筛选；审计 `detail.filters` + `cleared`

## Commit

```
feat: support filtered forecast calibration clear
```

## Verify

- `pnpm --filter @scm/web exec tsx --test server/lib/forecast-calibration-import.test.ts` → 21/21 pass

## API body（可选，缺省=整版）

`skuCode`, `platforms`, `salesRegions`, `projectGroups`, `profileSegment`, `monthLabels`