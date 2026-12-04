# Task 1 Report: 正式月查找与创建门禁

## Status

DONE

## TDD

### RED

Command:

```bash
pnpm --filter @scm/web exec tsx --test server/lib/forecast-formal-month.test.ts
```

Result: **FAIL** — `ERR_MODULE_NOT_FOUND` for `forecast-formal-month.js` (module not implemented yet).

### GREEN

Same command after implementing `forecast-formal-month.ts`:

```
▶ isFormalForecastStartMonth — 1 pass
▶ decideFormalGenerateAction — 3 pass
ℹ tests 4, pass 4, fail 0
```

## Files

| File | Action |
|------|--------|
| `apps/web/server/lib/forecast-formal-month.ts` | Created |
| `apps/web/server/lib/forecast-formal-month.test.ts` | Created |
| `apps/web/server/lib/forecast-start-month.ts` | No change — `isForecastStartMonthBacktest` / `formatForecastStartMonth` already present; consumed via import |

## Implementation Summary

- **`isFormalForecastStartMonth`**: negation of `isForecastStartMonthBacktest` (current/future `startMonth` → formal).
- **`decideFormalGenerateAction`**: pure decision on `existing` row — `create` | `open_draft` | `require_unpublish` (+ optional `versionId`, Chinese message for published).
- **`findActiveFormalVersionByStartMonth`**: Drizzle query on `salesForecastVersions` by `startMonth`, `status != 'archived'`, `limit 1`.
- **`resolveFormalGenerateAction`**: backtest months short-circuit to `{ action: 'create' }`; otherwise loads active version and delegates to `decideFormalGenerateAction`.

## Commit

- `0c16aad` — `feat: gate formal forecast to one active version per start month`

## Self-Review

- Matches brief signatures and test cases verbatim.
- No route/UI wiring (out of scope for Task 1).
- `resolveFormalGenerateAction` is async DB-backed; unit tests cover sync helpers only per brief (appropriate for TDD scope).
- Published path includes `message` per implementation snippet; tests only assert `action` and `versionId` as specified.
- ~~Other statuses besides `draft`/`published` fall through to `create`~~ **Fixed in `6bc7612`**: unexpected status now throws.

## Concerns

None blocking.

---

## Reviewer Fixes (post-approval)

### Changes

1. **`findActiveFormalVersionByStartMonth`**: added `orderBy` — `CASE` ranks `draft` (0) before `published` (1), then `desc(updatedAt)` for tie-break before `limit(1)`.
2. **`decideFormalGenerateAction`**: removed silent `{ action: 'create' }` fallback for unknown `status`; now throws `Error` with Chinese message including `startMonth`, `status`, and `id`.
3. **Tests**: added `throws on unexpected version status` (e.g. `landing`).

### Test evidence

```bash
pnpm --filter @scm/web exec tsx --test server/lib/forecast-formal-month.test.ts
```

```
ℹ tests 5, pass 5, fail 0
```

### Additional commit

- `6bc7612` — `fix: deterministic formal version pick and reject unexpected status`