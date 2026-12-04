### Task 2: 发布归档同月碎片 + 撤回发布

**Files:**
- Modify: `apps/web/server/lib/forecast-version.ts`
- Create: `apps/web/server/lib/forecast-version-unpublish.test.ts`（纯函数抽出可测部分）
- Modify: `apps/web/server/routes/sales-forecast.ts`（`POST /sales-forecast-versions/:id/unpublish`）

**Interfaces:**
- Consumes: `assertForecastVersionEligibleForReplenishment`, `isFormalForecastStartMonth`
- Produces:
  - `unpublishForecastVersion(versionId: string, userId: string)`
  - `publishForecastVersion` 在设 published 前调用 `archiveOtherPublishedForStartMonth(startMonth, exceptId)`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildUnpublishPatch, assertCanUnpublish } from './forecast-version.js';

describe('unpublish helpers', () => {
  it('clears publish metadata', () => {
    const patch = buildUnpublishPatch(new Date('2026-12-03T00:00:00.000Z'));
    assert.equal(patch.status, 'draft');
    assert.equal(patch.publishedAt, null);
    assert.equal(patch.publishedBy, null);
  });

  it('rejects backtest versions', () => {
    assert.throws(
      () =>
        assertCanUnpublish({
          status: 'published',
          startMonth: '2026-11',
          now: new Date('2026-12-03T00:00:00.000Z'),
        }),
      /正式/,
    );
  });

  it('rejects non-published', () => {
    assert.throws(
      () =>
        assertCanUnpublish({
          status: 'draft',
          startMonth: '2026-12',
          now: new Date('2026-12-03T00:00:00.000Z'),
        }),
      /已发布/,
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-version-unpublish.test.ts`  
Expected: FAIL missing exports

- [ ] **Step 3: Implement helpers + unpublish + publish archive peers**

在 `forecast-version.ts`：

```ts
export function buildUnpublishPatch(now = new Date()) {
  return {
    status: 'draft' as const,
    publishedAt: null,
    publishedBy: null,
    updatedAt: now,
  };
}

export function assertCanUnpublish(input: {
  status: string;
  startMonth: string | null | undefined;
  now?: Date;
}) {
  if (input.status !== 'published') {
    throw Object.assign(new Error('仅已发布正式版可撤回为草稿'), { status: 400 as const });
  }
  const month = input.startMonth?.trim();
  if (!month || isForecastStartMonthBacktest(month, input.now)) {
    throw Object.assign(new Error('仅正式月度版可撤回发布'), { status: 400 as const });
  }
}

export async function archiveOtherPublishedForStartMonth(
  startMonth: string,
  exceptVersionId: string,
) {
  await db
    .update(salesForecastVersions)
    .set({ status: 'archived', updatedAt: new Date() })
    .where(
      and(
        eq(salesForecastVersions.startMonth, startMonth),
        eq(salesForecastVersions.status, 'published'),
        ne(salesForecastVersions.id, exceptVersionId),
      ),
    );
}

export async function unpublishForecastVersion(versionId: string, _userId: string) {
  const [version] = await db
    .select()
    .from(salesForecastVersions)
    .where(eq(salesForecastVersions.id, versionId))
    .limit(1);
  if (!version) throw Object.assign(new Error('Forecast version not found'), { status: 404 as const });
  assertCanUnpublish({ status: version.status, startMonth: version.startMonth });
  const [row] = await db
    .update(salesForecastVersions)
    .set(buildUnpublishPatch())
    .where(eq(salesForecastVersions.id, versionId))
    .returning();
  invalidateForecastDownstreamCaches();
  return row;
}
```

在 `publishForecastVersion` 成功更新前：若 `version.startMonth` 存在，先 `await archiveOtherPublishedForStartMonth(version.startMonth, versionId)`。

Route：

```ts
salesForecastRoutes.post(
  '/sales-forecast-versions/:id/unpublish',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const row = await unpublishForecastVersion(c.req.param('id'), user.id);
    await writeAuditLog(c, {
      action: 'sales_forecast.unpublish',
      resourceType: 'sales_forecast_version',
      resourceId: row.id,
      user,
    });
    return c.json(row);
  },
);
```

- [ ] **Step 4: Run tests**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-version-unpublish.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-version.ts apps/web/server/lib/forecast-version-unpublish.test.ts apps/web/server/routes/sales-forecast.ts
git commit -m "feat: unpublish formal forecast and archive same-month published peers"
```

---

