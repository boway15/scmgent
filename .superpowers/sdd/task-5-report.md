# Task 5 Report: 重算保校准

## Done

- Added `forecast-regen-preserve.ts` + TDD tests: `classifyRegenStaleRow`, `SYSTEM_FORECAST_UPDATE_KEYS`, `buildSystemOnlyForecastUpdate`, touched-key helper, gap sample helper, `resolvePreserveCalibrationsOnRegen` (formal draft full regen on existing version defaults preserve).
- `forecast-collaboration.ts`:
  - `preserveCalibrations` on `generateBaselineForecastVersion` chain.
  - When preserve: skip `purgeForecastVersionScope` / `purgeSkuForecastScopeForVersion`.
  - Track `touchedKeys`, upsert counts, stale cleanup (delete uncalibrated / zero system + keep manual), return `regenSummary` (merged multi-platform/region).
  - `upsertForecastMonthlyRow` uses `buildSystemOnlyForecastUpdate` — never writes `manualDailyAvg` / `adjustReason`.
- SI reshape path unchanged (already system-only).

## Tests

```bash
pnpm --filter @scm/web exec tsx --test server/lib/forecast-regen-preserve.test.ts
```

7/7 pass.

## Notes

- Stale cleanup is scoped per `version × platform × salesRegion` (optional SKU filter for single-SKU regen).
- Docker rebuild deferred to Task 6+ or user verification (API wiring in Task 6).

## Concerns

- `forecast-collaboration.ts` remains large; regen logic is localized but further extraction (e.g. stale cleanup module) could help maintainability.

## Review fix (insert versionId)

- **Bug**: `buildSystemOnlyForecastUpdate` 过滤掉 `versionId`，INSERT 路径未单独补回 → 新行 `version_id` 为 NULL。
- **Fix**: `assembleForecastMonthlyInsertRow` 合并身份列（含 `versionId`）与系统 patch；`upsertForecastMonthlyRow` INSERT 改用它。
- **Tests**: `forecast-regen-preserve.test.ts` 9/9 pass（含 insert 组装回归）。