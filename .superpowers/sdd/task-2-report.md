# Task 2 Report: 发布归档同月碎片 + 撤回发布

## Status
**Done** — TDD helpers, `unpublishForecastVersion`, publish peer archive, route wired.

## Commits
- `e93fad3` — `feat: unpublish formal forecast and archive same-month published peers`

## Tests
```
pnpm --filter @scm/web exec tsx --test server/lib/forecast-version-unpublish.test.ts
```
- 3/3 pass: `buildUnpublishPatch`, `assertCanUnpublish` (backtest + non-published)

## Changes
| File | Change |
|------|--------|
| `forecast-version.ts` | `buildUnpublishPatch`, `assertCanUnpublish`, `archiveOtherPublishedForStartMonth`, `unpublishForecastVersion`; `publishForecastVersion` archives same-`startMonth` published peers before publish |
| `forecast-version-unpublish.test.ts` | New per brief |
| `sales-forecast.ts` | `POST /sales-forecast-versions/:id/unpublish` + audit `sales_forecast.unpublish` |

## Self-review
- **Scope**: Matches brief; uses existing `isForecastStartMonthBacktest` (not `isFormalForecastStartMonth` in assert — equivalent negation).
- **Route error handling**: Added try/catch for `err.status` 400/404; global `onError` does not propagate custom status — consistent with merge-to-published route.
- **Cache**: `unpublishForecastVersion` and publish both call `invalidateForecastDownstreamCaches`; `archiveOtherPublishedForStartMonth` does not — brief omitted it; consider adding if archived published versions affect cache keys (low risk if only one published per month after publish).
- **Not in scope**: Frontend `unpublishSalesForecastVersion` (Task 4+), integration/DB tests for archive peers.

## Concerns
1. Legacy published versions without `startMonth` skip peer archive on publish (conditional `if (version.startMonth?.trim())`).
2. Audit action naming: publish uses `forecast_version.publish`; unpublish uses `sales_forecast.unpublish` per spec/brief — intentional inconsistency until unified audit catalog.