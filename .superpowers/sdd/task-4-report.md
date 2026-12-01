# Task 4 Report: 概览接口返回 domestic

**Status:** DONE_WITH_CONCERNS

## What changed

- `apps/web/server/lib/inventory-sales-domestic.ts`
  - Kept Task 1 pure functions (`buildDomesticSkuFact`, `summarizeDomesticSkuFacts`, `inactiveDomesticOverview`, `isDomesticOverviewApplicable`, types).
  - Added `queryDomesticOverview(runId, filters)`: skips the domestic table when warehouse or fulfillment-region filters make the overview inapplicable; otherwise filters only by runId, SKU `q`, project groups, lifecycle (incl. `__none__`), productScope, salesCountry, and `projectGroupScope`. Does not apply `primaryRisk`, `coverBand`, `includeIdle`, category, warehouse, or fulfillment region.
- `apps/web/server/lib/inventory-sales-cube.ts`
  - Extended the Task 3 domestic import with `queryDomesticOverview`, `inactiveDomesticOverview`, `isDomesticOverviewApplicable`, `summarizeDomesticSkuFacts`, `DomesticOverviewNumbers`.
  - `InventorySalesAnalyticsOverview` now includes sibling field `domestic: DomesticOverviewNumbers`.
  - Empty overview seeds `domestic` with applicable zeros; `if (!runId)` returns inactive vs empty summary via `isDomesticOverviewApplicable`.
  - `getInventorySalesAnalyticsOverview` `Promise.all` adds `queryDomesticOverview(runId, filters)` and puts the result on the response. Totals SQL unchanged.
- Did **not** query the domestic table when warehouse/fulfillment filters are set (early return). Did **not** touch `InventorySalesAnalyticsPage.tsx` or client API types.

## Tests

No new tests in this task. Brief Step 3 only.

Command:

```bash
pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts server/lib/inventory-sales-cube.test.ts
```

Exit code 0:

```
ℹ tests 18
ℹ suites 7
ℹ pass 18
ℹ fail 0
```

## Commit

**Skipped.** Git author identity is not configured; instruction was not to change git config, not to use `--no-verify`, and not to run `git commit`. Edits left **unstaged**.

## Concerns

1. Commit skipped (author identity).
2. Frontend `InventorySalesAnalyticsOverview` in `apps/web/src/lib/api.ts` still lacks `domestic`; analytics page untouched by instruction, so the new field is backend-only until a later task.
3. No Docker rebuild: this task is an intermediate SDD step with unit tests only; page verification was forbidden.

## Files

| File | Action |
|------|--------|
| `apps/web/server/lib/inventory-sales-domestic.ts` | modified, unstaged |
| `apps/web/server/lib/inventory-sales-cube.ts` | modified, unstaged |
