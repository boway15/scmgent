e93fad3 feat: unpublish formal forecast and archive same-month published peers

## Diff stat

 .../server/lib/forecast-version-unpublish.test.ts  | 36 +++++++++++++
 apps/web/server/lib/forecast-version.ts            | 62 +++++++++++++++++++++-
 apps/web/server/routes/sales-forecast.ts           | 27 ++++++++++
 3 files changed, 124 insertions(+), 1 deletion(-)

## Diff

diff --git a/apps/web/server/lib/forecast-version-unpublish.test.ts b/apps/web/server/lib/forecast-version-unpublish.test.ts
new file mode 100644
index 0000000..342be8a
--- /dev/null
+++ b/apps/web/server/lib/forecast-version-unpublish.test.ts
@@ -0,0 +1,36 @@
+import { describe, it } from 'node:test';
+import assert from 'node:assert/strict';
+import { buildUnpublishPatch, assertCanUnpublish } from './forecast-version.js';
+
+describe('unpublish helpers', () => {
+  it('clears publish metadata', () => {
+    const patch = buildUnpublishPatch(new Date('2026-12-03T00:00:00.000Z'));
+    assert.equal(patch.status, 'draft');
+    assert.equal(patch.publishedAt, null);
+    assert.equal(patch.publishedBy, null);
+  });
+
+  it('rejects backtest versions', () => {
+    assert.throws(
+      () =>
+        assertCanUnpublish({
+          status: 'published',
+          startMonth: '2026-11',
+          now: new Date('2026-12-03T00:00:00.000Z'),
+        }),
+      /正式/,
+    );
+  });
+
+  it('rejects non-published', () => {
+    assert.throws(
+      () =>
+        assertCanUnpublish({
+          status: 'draft',
+          startMonth: '2026-12',
+          now: new Date('2026-12-03T00:00:00.000Z'),
+        }),
+      /已发布/,
+    );
+  });
+});
\ No newline at end of file
diff --git a/apps/web/server/lib/forecast-version.ts b/apps/web/server/lib/forecast-version.ts
index 0860a73..2241557 100644
--- a/apps/web/server/lib/forecast-version.ts
+++ b/apps/web/server/lib/forecast-version.ts
@@ -1,9 +1,9 @@
-import { eq, and, desc, isNull, inArray, sql, ilike, or } from 'drizzle-orm';
+import { eq, and, desc, isNull, inArray, sql, ilike, or, ne } from 'drizzle-orm';
 import {
   db,
   salesForecastVersions,
   salesForecastMonthly,
   salesForecastReviewItems,
   forecastAccuracyMonthly,
   LEGACY_FORECAST_VERSION_ID,
   users,
@@ -161,27 +161,87 @@ export async function allocateUniqueDraftVersionName(
   for (let suffix = 2; suffix <= 99; suffix += 1) {
     const candidate = clampDraftVersionName(`${trimmed} · #${suffix}`);
     if (!(await exists(candidate))) return candidate;
   }
 
   return clampDraftVersionName(`${trimmed} · ${Date.now()}`);
 }
 
+export function buildUnpublishPatch(now = new Date()) {
+  return {
+    status: 'draft' as const,
+    publishedAt: null,
+    publishedBy: null,
+    updatedAt: now,
+  };
+}
+
+export function assertCanUnpublish(input: {
+  status: string;
+  startMonth: string | null | undefined;
+  now?: Date;
+}) {
+  if (input.status !== 'published') {
+    throw Object.assign(new Error('仅已发布正式版可撤回为草稿'), { status: 400 as const });
+  }
+  const month = input.startMonth?.trim();
+  if (!month || isForecastStartMonthBacktest(month, input.now)) {
+    throw Object.assign(new Error('仅正式月度版可撤回发布'), { status: 400 as const });
+  }
+}
+
+export async function archiveOtherPublishedForStartMonth(
+  startMonth: string,
+  exceptVersionId: string,
+) {
+  await db
+    .update(salesForecastVersions)
+    .set({ status: 'archived', updatedAt: new Date() })
+    .where(
+      and(
+        eq(salesForecastVersions.startMonth, startMonth),
+        eq(salesForecastVersions.status, 'published'),
+        ne(salesForecastVersions.id, exceptVersionId),
+      ),
+    );
+}
+
+export async function unpublishForecastVersion(versionId: string, _userId: string) {
+  const [version] = await db
+    .select()
+    .from(salesForecastVersions)
+    .where(eq(salesForecastVersions.id, versionId))
+    .limit(1);
+  if (!version) throw Object.assign(new Error('Forecast version not found'), { status: 404 as const });
+  assertCanUnpublish({ status: version.status, startMonth: version.startMonth });
+  const [row] = await db
+    .update(salesForecastVersions)
+    .set(buildUnpublishPatch())
+    .where(eq(salesForecastVersions.id, versionId))
+    .returning();
+  invalidateForecastDownstreamCaches();
+  return row;
+}
+
 export async function publishForecastVersion(versionId: string, publishedBy: string) {
   const [version] = await db
     .select()
     .from(salesForecastVersions)
     .where(eq(salesForecastVersions.id, versionId))
     .limit(1);
 
   if (!version) throw new Error('Forecast version not found');
   if (version.status !== 'draft') throw new Error('Only draft versions can be published');
   assertForecastVersionEligibleForReplenishment(version.startMonth);
 
+  if (version.startMonth?.trim()) {
+    await archiveOtherPublishedForStartMonth(version.startMonth.trim(), versionId);
+  }
+
   const [published] = await db
     .update(salesForecastVersions)
     .set({
       status: 'published',
       publishedBy,
       publishedAt: new Date(),
       updatedAt: new Date(),
     })
diff --git a/apps/web/server/routes/sales-forecast.ts b/apps/web/server/routes/sales-forecast.ts
index 75bd254..c3122ce 100644
--- a/apps/web/server/routes/sales-forecast.ts
+++ b/apps/web/server/routes/sales-forecast.ts
@@ -24,16 +24,17 @@ import {
   parseForecastMonth,
 } from '../lib/forecast-demand.js';
 import { roundDaily } from '../lib/forecast-baseline.js';
 import { resolveSalesPlatformCode, listActiveSalesPlatforms } from '../lib/sales-platform.js';
 import { countBaselineForecastPlatforms } from '../lib/forecast-platform-scope.js';
 import {
   getOrCreateDraftVersion,
   publishForecastVersion,
+  unpublishForecastVersion,
   archiveForecastVersion,
   deleteDraftForecastVersion,
   listForecastVersionsPage,
   getForecastVersionWithStats,
   type ForecastVersionStatus,
   assertVersionIsDraft,
   getPrimaryPublishedVersionId,
   getForecastVersionById,
@@ -1802,16 +1803,42 @@ salesForecastRoutes.post(
         guardWaivers: guardWaivers.map((issue) => issue.message),
       },
       user,
     });
     return c.json({ version: published, issues: validation.issues });
   },
 );
 
+salesForecastRoutes.post(
+  '/sales-forecast-versions/:id/unpublish',
+  requireMenu('data.forecast'),
+  requireForecastWrite,
+  async (c) => {
+    const user = await getCurrentUser(c);
+    try {
+      const row = await unpublishForecastVersion(c.req.param('id'), user.id);
+      await writeAuditLog(c, {
+        action: 'sales_forecast.unpublish',
+        resourceType: 'sales_forecast_version',
+        resourceId: row.id,
+        user,
+      });
+      return c.json(row);
+    } catch (err) {
+      const message = err instanceof Error ? err.message : '撤回发布失败';
+      const status =
+        err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
+          ? err.status
+          : 500;
+      return c.json({ message }, status);
+    }
+  },
+);
+
 salesForecastRoutes.post(
   '/sales-forecast-versions/:id/merge-to-published',
   requireMenu('data.forecast'),
   requireForecastWrite,
   async (c) => {
     const user = await getCurrentUser(c);
     const versionId = c.req.param('id');
     const body = await c.req.json().catch(() => ({} as { guardOverrideReason?: string }));
