# Task 6 Report: 重新全量预测 API + 详情按钮

## Done

- **`POST /api/sales-forecast-versions/:id/regenerate`**
  - 校验：版本存在、`status === 'draft'`、`pipelineStatus` 非 generating/landing
  - `taskInput`：`existingVersionId`、`forceNewVersion: false`、`preserveCalibrations: true`、`startMonth` / `excludeAccessories` 取自版本，`monthCount` 取自统计或默认地平线
  - 后台 `forecast_baseline` 任务；审计 `sales_forecast.generate_baseline` 含 `mode: 'regen'` 与 `regenSummary`（后台）

- **`forecast-baseline-task.ts`**
  - `BaselineTaskInput` 透传 `preserveCalibrations`、`excludeAccessories`
  - `BaselineTaskResult` 含 `regenSummary`；后台审计带 `mode: 'regen'`

- **`api.ts`**（仅此任务增量；原有 inventory/exception-push WIP 已 stash，未纳入提交）
  - `ForecastRegenSummary`、`regenerateSalesForecastVersion`、`getSalesForecastBaselineTask.result.regenSummary`

- **`SalesForecastVersionDetailPage.tsx`**
  - 草稿复核区「重新全量预测」；确认文案按 PRD
  - 轮询 baseline task，成功后展示 `regenSummary` 摘要

## Commit

```
feat: add regenerate-full forecast action on draft versions
```

## Verify

- 打开草稿详情 → 复核与发布 → 点击「重新全量预测」→ 确认 → 等待完成 → 见摘要行
- 生成中页面应显示 pipeline 忙状态并自动轮询

## Notes

- 仅异步后台；与列表页全量生成共用 task 查询端点
- `api.ts` 其他 WIP 在 stash `wip-api-task6`，`git stash pop` 可恢复