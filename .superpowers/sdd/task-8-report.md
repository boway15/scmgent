# Task 8 Report: 主工具栏清除校准 UI

## Done

- **`ForecastCalibrationClearFilters`** + `preview/commitForecastCalibrationClear(versionId, filters?)`（`api.ts` 仅提交本任务 diff，工作区保留其它 WIP）
- **`forecast-calibration-clear.ts`**：矩阵筛选 → API filters、`runForecastCalibrationClear`（preview → confirm → commit + invalidate）
- **`useForecastCalibrationClear`**：整版 / 按筛选清除
- **`ForecastHorizonPanel`**：草稿矩阵工具栏「清除全部校准」「清除筛选内校准」（与导入并列；已发布无 `calibrationImportEnabled` 不渲染）
- **`ForecastCalibrationImportDialog`**：「撤销全部校准」改走同一 flow
- **`SalesForecastVersionDetailPage`**：复核说明补充批量清除文案

## Commit

```
feat: expose scoped calibration clear on forecast draft toolbar
```

## Verify

- 手动：草稿详情 → 复核/数据明细 → 矩阵工具栏两枚清除按钮 + 导入弹窗撤销；已发布版无清除按钮

## api.ts 注意

已 `git add` 仅含 `ForecastCalibrationClearFilters` 与 clear API 形参；工作树仍为合并后 WIP。