# Task 4 Report: 详情页撤回 + 下线合入入口

**Status:** DONE

## What changed

- `apps/web/src/lib/api.ts`
  - Added `unpublishSalesForecastVersion` → `POST /api/sales-forecast-versions/:id/unpublish`.
- `apps/web/src/pages/SalesForecastVersionDetailPage.tsx`
  - Published formal versions show「撤回为草稿」with confirm copy `撤回后补货将不再使用本版，确认？`.
  - Removed merge-to-published flow (query, mutation, buttons, guard branch, success/error UI).
  - Backtest draft hint:不可发布，并注明「不占用正式月名额」; publish remains single「发布草稿」.
- `apps/web/src/pages/HelpCenterPage.tsx`
  - §9 同步每月一版、撤回后再改、回测不占正式月名额；无合入主路径说明。

## Tests

No frontend unit test framework for these pages. Manual QA (per brief):

| Case | Expected |
|------|----------|
| 草稿（正式月） | 「复核与发布」有「发布草稿」，无合入 |
| 已发布（正式月） | 页头「撤回为草稿」 |
| 回测草稿 | 不可发布提示 + 不占用正式月名额；无撤回 |

## Commit

```
feat: add forecast unpublish and remove merge-into-published entry
```

Author: `scm-agent <scm-agent@local>` (env only; git config unchanged).

Staged `api.ts` hunk isolated from unrelated WIP via stash/checkout/stage/pop.

## Docker

`pnpm docker:up` — web/cron rebuilt; `web` Up/healthy.

## Files

| File | Action |
|------|--------|
| `apps/web/src/lib/api.ts` | modified (committed: unpublish client only) |
| `apps/web/src/pages/SalesForecastVersionDetailPage.tsx` | modified, committed |
| `apps/web/src/pages/HelpCenterPage.tsx` | modified, committed |