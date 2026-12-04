6bc7612 fix: deterministic formal version pick and reject unexpected status
0c16aad feat: gate formal forecast to one active version per start month

## Diff stat

 apps/web/server/lib/forecast-formal-month.test.ts | 58 +++++++++++++++++++++++
 apps/web/server/lib/forecast-formal-month.ts      | 57 ++++++++++++++++++++++
 2 files changed, 115 insertions(+)

## Diff

diff --git a/apps/web/server/lib/forecast-formal-month.test.ts b/apps/web/server/lib/forecast-formal-month.test.ts
new file mode 100644
index 0000000..aeee2f1
--- /dev/null
+++ b/apps/web/server/lib/forecast-formal-month.test.ts
@@ -0,0 +1,58 @@
+import { describe, it } from 'node:test';
+import assert from 'node:assert/strict';
+import {
+  isFormalForecastStartMonth,
+  decideFormalGenerateAction,
+} from './forecast-formal-month.js';
+
+describe('isFormalForecastStartMonth', () => {
+  it('treats current and future start months as formal', () => {
+    const now = new Date('2026-12-03T04:00:00.000Z');
+    assert.equal(isFormalForecastStartMonth('2026-12', now), true);
+    assert.equal(isFormalForecastStartMonth('2026-11', now), false);
+  });
+});
+
+describe('decideFormalGenerateAction', () => {
+  it('creates when none exists', () => {
+    assert.deepEqual(
+      decideFormalGenerateAction({ startMonth: '2026-12', existing: null }),
+      { action: 'create' },
+    );
+  });
+
+  it('opens existing draft', () => {
+    assert.deepEqual(
+      decideFormalGenerateAction({
+        startMonth: '2026-12',
+        existing: { id: 'v1', status: 'draft', startMonth: '2026-12' },
+      }),
+      { action: 'open_draft', versionId: 'v1' },
+    );
+  });
+
+  it('requires unpublish when published exists', () => {
+    const result = decideFormalGenerateAction({
+      startMonth: '2026-12',
+      existing: { id: 'v1', status: 'published', startMonth: '2026-12' },
+    });
+    assert.equal(result.action, 'require_unpublish');
+    assert.equal(result.versionId, 'v1');
+  });
+
+  it('throws on unexpected version status', () => {
+    assert.throws(
+      () =>
+        decideFormalGenerateAction({
+          startMonth: '2026-12',
+          existing: { id: 'v1', status: 'landing', startMonth: '2026-12' },
+        }),
+      (err: unknown) => {
+        assert.ok(err instanceof Error);
+        assert.match(err.message, /状态异常/);
+        assert.match(err.message, /landing/);
+        return true;
+      },
+    );
+  });
+});
\ No newline at end of file
diff --git a/apps/web/server/lib/forecast-formal-month.ts b/apps/web/server/lib/forecast-formal-month.ts
new file mode 100644
index 0000000..69fcf69
--- /dev/null
+++ b/apps/web/server/lib/forecast-formal-month.ts
@@ -0,0 +1,57 @@
+import { and, desc, eq, ne, sql } from 'drizzle-orm';
+import { db, salesForecastVersions } from '@scm/db';
+import { isForecastStartMonthBacktest } from './forecast-start-month.js';
+
+export function isFormalForecastStartMonth(startMonth: string, now = new Date()): boolean {
+  return !isForecastStartMonthBacktest(startMonth, now);
+}
+
+export function decideFormalGenerateAction(input: {
+  startMonth: string;
+  existing: { id: string; status: string; startMonth: string | null } | null;
+}): { action: 'create' | 'open_draft' | 'require_unpublish'; versionId?: string; message?: string } {
+  if (!input.existing) return { action: 'create' };
+  if (input.existing.status === 'draft') {
+    return { action: 'open_draft', versionId: input.existing.id };
+  }
+  if (input.existing.status === 'published') {
+    return {
+      action: 'require_unpublish',
+      versionId: input.existing.id,
+      message: `开始月 ${input.startMonth} 已有已发布正式版，请先撤回后再修改`,
+    };
+  }
+  throw new Error(
+    `开始月 ${input.startMonth} 存在状态异常的正式版（status=${input.existing.status}，id=${input.existing.id}），无法继续生成`,
+  );
+}
+
+export async function findActiveFormalVersionByStartMonth(startMonth: string) {
+  const [row] = await db
+    .select()
+    .from(salesForecastVersions)
+    .where(
+      and(
+        eq(salesForecastVersions.startMonth, startMonth),
+        ne(salesForecastVersions.status, 'archived'),
+      ),
+    )
+    .orderBy(
+      sql`CASE ${salesForecastVersions.status}
+        WHEN 'draft' THEN 0
+        WHEN 'published' THEN 1
+        ELSE 2
+      END`,
+      desc(salesForecastVersions.updatedAt),
+    )
+    .limit(1);
+  return row ?? null;
+}
+
+export async function resolveFormalGenerateAction(startMonth: string, now = new Date()) {
+  if (!isFormalForecastStartMonth(startMonth, now)) {
+    return { action: 'create' as const };
+  }
+  const existing = await findActiveFormalVersionByStartMonth(startMonth);
+  return decideFormalGenerateAction({ startMonth, existing });
+}
\ No newline at end of file
