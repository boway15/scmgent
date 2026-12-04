3d1217b feat: support filtered forecast calibration clear
 .../server/lib/forecast-calibration-import.test.ts |  20 +++
 apps/web/server/lib/forecast-calibration-import.ts | 156 ++++++++++++++++++---
 apps/web/server/routes/sales-forecast.ts           |  16 ++-
 3 files changed, 172 insertions(+), 20 deletions(-)
diff --git a/apps/web/server/lib/forecast-calibration-import.test.ts b/apps/web/server/lib/forecast-calibration-import.test.ts
index fac3cbc..b8f016b 100644
--- a/apps/web/server/lib/forecast-calibration-import.test.ts
+++ b/apps/web/server/lib/forecast-calibration-import.test.ts
@@ -1,9 +1,11 @@
 import { describe, it } from 'node:test';
 import assert from 'node:assert/strict';
 import {
+  buildCalibrationClearConditions,
   dailyImportEquals,
   detectCalibrationImportFormat,
+  normalizeCalibrationClearFilters,
   normalizeImportMonthLabel,
   parseCalibrationDaily,
   parseCalibrationImportCsvBuffer,
   parseCalibrationImportPlatform,
@@ -186,4 +188,22 @@ describe('parseCalibrationImportCsvBuffer wide', () => {
     assert.equal(parsed.rows[0]?.calibrationRaw, '1.50');
     assert.equal(parsed.rows[1]?.calibrationRaw, '');
   });
 });
+
+describe('calibration clear filters', () => {
+  it('builds AND filters for platform and month', () => {
+    const { where, needsSkuJoin } = buildCalibrationClearConditions('v1', {
+      platforms: ['AMAZON'],
+      monthLabels: ['2026-12'],
+    });
+    assert.ok(where);
+    assert.equal(needsSkuJoin, false);
+    assert.deepEqual(
+      normalizeCalibrationClearFilters({ platforms: ['amazon'], monthLabels: ['2026-12'] }),
+      {
+        platforms: ['AMAZON'],
+        monthLabels: ['2026-12'],
+      },
+    );
+  });
+});
diff --git a/apps/web/server/lib/forecast-calibration-import.ts b/apps/web/server/lib/forecast-calibration-import.ts
index 6e0e692..7a45a6c 100644
--- a/apps/web/server/lib/forecast-calibration-import.ts
+++ b/apps/web/server/lib/forecast-calibration-import.ts
@@ -1,5 +1,5 @@
-import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
+import { and, eq, ilike, inArray, isNotNull, ne, or, sql, type SQL } from 'drizzle-orm';
 import { db, salesForecastMonthly, skus } from '@scm/db';
 import { roundDaily } from './forecast-baseline.js';
 import { isForecastV41PlatformCode } from './forecast-platform-scope.js';
 import {
@@ -7,8 +7,10 @@ import {
   normalizeSalesPlatform,
   parseForecastMonth,
 } from './forecast-demand.js';
 import { assertVersionIsDraft } from './forecast-version.js';
+import { parseForecastSkuQuery } from './forecast-sku-query.js';
+import { resolveProjectGroupFilters } from './sku-category.js';
 import { wideCsvBufferToRowObjects } from './sales-report-parser.js';
 
 export const DEFAULT_CALIBRATION_IMPORT_REASON = '导入';
 export const CALIBRATION_IMPORT_MAX_UPDATES = 50_000;
@@ -647,28 +649,137 @@ export type ForecastCalibrationClearResult = {
   cleared?: number;
   samples: ForecastCalibrationClearSample[];
 };
 
-function calibrationClearWhere(versionId: string) {
-  return and(
+export type CalibrationClearFilters = {
+  skuCode?: string;
+  platforms?: string[];
+  salesRegions?: string[];
+  projectGroups?: string[];
+  profileSegment?: string;
+  monthLabels?: string[];
+};
+
+/** 标准化批量清校准筛选（与矩阵筛选字段对齐） */
+export function normalizeCalibrationClearFilters(
+  raw: CalibrationClearFilters | undefined,
+): CalibrationClearFilters | undefined {
+  if (!raw) return undefined;
+  const out: CalibrationClearFilters = {};
+
+  const skuCode = raw.skuCode?.trim();
+  if (skuCode) out.skuCode = skuCode;
+
+  if (raw.platforms?.length) {
+    const platforms = [
+      ...new Set(
+        raw.platforms
+          .map((item) => normalizeSalesPlatform(item.trim()))
+          .filter((code) => isForecastV41PlatformCode(code)),
+      ),
+    ];
+    if (platforms.length) out.platforms = platforms;
+  }
+
+  if (raw.salesRegions?.length) {
+    const salesRegions = [
+      ...new Set(raw.salesRegions.map((item) => item.trim().toUpperCase()).filter(Boolean)),
+    ];
+    if (salesRegions.length) out.salesRegions = salesRegions;
+  }
+
+  if (raw.monthLabels?.length) {
+    const monthLabels = [
+      ...new Set(
+        raw.monthLabels
+          .map((label) => normalizeImportMonthLabel(label))
+          .filter((label) => parseForecastMonth(label) != null),
+      ),
+    ];
+    if (monthLabels.length) out.monthLabels = monthLabels;
+  }
+
+  const projectGroups = resolveProjectGroupFilters({ projectGroups: raw.projectGroups });
+  if (projectGroups.length) out.projectGroups = projectGroups;
+
+  const profileSegment = raw.profileSegment?.trim().toUpperCase();
+  if (profileSegment) out.profileSegment = profileSegment;
+
+  return Object.keys(out).length ? out : undefined;
+}
+
+export function buildCalibrationClearConditions(
+  versionId: string,
+  filters?: CalibrationClearFilters,
+): { where: SQL | undefined; needsSkuJoin: boolean } {
+  const conditions: SQL[] = [
     eq(salesForecastMonthly.versionId, versionId),
     ne(salesForecastMonthly.platform, 'ALL'),
     isNotNull(salesForecastMonthly.manualDailyAvg),
-  );
+  ];
+  let needsSkuJoin = false;
+
+  if (filters?.platforms?.length) {
+    conditions.push(inArray(salesForecastMonthly.platform, filters.platforms));
+  }
+  if (filters?.salesRegions?.length) {
+    conditions.push(inArray(salesForecastMonthly.salesRegion, filters.salesRegions));
+  }
+  if (filters?.profileSegment) {
+    conditions.push(eq(salesForecastMonthly.profileSegment, filters.profileSegment));
+  }
+  if (filters?.monthLabels?.length) {
+    const monthTuples = filters.monthLabels
+      .map((label) => parseForecastMonth(label))
+      .filter((parsed): parsed is { year: number; month: number } => parsed != null);
+    if (monthTuples.length) {
+      conditions.push(
+        or(
+          ...monthTuples.map((parsed) =>
+            and(
+              eq(salesForecastMonthly.forecastYear, parsed.year),
+              eq(salesForecastMonthly.month, parsed.month),
+            ),
+          ),
+        ),
+      );
+    }
+  }
+  if (filters?.skuCode) {
+    needsSkuJoin = true;
+    const query = parseForecastSkuQuery(filters.skuCode);
+    if (query.kind === 'fuzzy') {
+      conditions.push(ilike(skus.code, `%${query.token}%`));
+    } else if (query.kind === 'exact') {
+      conditions.push(inArray(sql`upper(${skus.code})`, query.codes));
+    }
+  }
+  if (filters?.projectGroups?.length) {
+    needsSkuJoin = true;
+    conditions.push(inArray(skus.projectGroup, filters.projectGroups));
+  }
+
+  return { where: and(...conditions), needsSkuJoin };
 }
 
-/** 清空草稿版本内全部分平台 manual_daily_avg（preview 仅统计，commit 执行 UPDATE） */
+/** 清空草稿版本内分平台 manual_daily_avg（preview 仅统计，commit 执行 UPDATE） */
 export async function clearForecastVersionCalibrations(input: {
   versionId: string;
   commit: boolean;
+  filters?: CalibrationClearFilters;
 }): Promise<ForecastCalibrationClearResult> {
   await assertVersionIsDraft(input.versionId);
 
-  const where = calibrationClearWhere(input.versionId);
-  const [countRow] = await db
-    .select({ count: sql<number>`count(*)::int` })
-    .from(salesForecastMonthly)
-    .where(where);
+  const normalizedFilters = normalizeCalibrationClearFilters(input.filters);
+  const { where, needsSkuJoin } = buildCalibrationClearConditions(input.versionId, normalizedFilters);
+
+  const countFrom = needsSkuJoin
+    ? db
+        .select({ count: sql<number>`count(*)::int` })
+        .from(salesForecastMonthly)
+        .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
+    : db.select({ count: sql<number>`count(*)::int` }).from(salesForecastMonthly);
+  const [countRow] = await countFrom.where(where);
   const rowsWithManual = countRow?.count ?? 0;
 
   const sampleRows =
     rowsWithManual > 0
@@ -711,16 +822,25 @@ export async function clearForecastVersionCalibrations(input: {
     };
   }
 
   const now = new Date();
-  await db
-    .update(salesForecastMonthly)
-    .set({
-      manualDailyAvg: null,
-      adjustReason: null,
-      updatedAt: now,
-    })
-    .where(where);
+  const idQuery = needsSkuJoin
+    ? db
+        .select({ id: salesForecastMonthly.id })
+        .from(salesForecastMonthly)
+        .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
+    : db.select({ id: salesForecastMonthly.id }).from(salesForecastMonthly);
+  const targetIds = (await idQuery.where(where)).map((row) => row.id);
+  if (targetIds.length > 0) {
+    await db
+      .update(salesForecastMonthly)
+      .set({
+        manualDailyAvg: null,
+        adjustReason: null,
+        updatedAt: now,
+      })
+      .where(inArray(salesForecastMonthly.id, targetIds));
+  }
 
   return {
     versionId: input.versionId,
     rowsWithManual,
diff --git a/apps/web/server/routes/sales-forecast.ts b/apps/web/server/routes/sales-forecast.ts
index c5c0fc9..1605a0a 100644
--- a/apps/web/server/routes/sales-forecast.ts
+++ b/apps/web/server/routes/sales-forecast.ts
@@ -64,8 +64,10 @@ import {
 } from '../lib/forecast-accuracy-diagnostics.js';
 import { type ForecastHorizonExportMode } from '../lib/forecast-horizon-export.js';
 import {
   clearForecastVersionCalibrations,
+  normalizeCalibrationClearFilters,
+  type CalibrationClearFilters,
   runForecastCalibrationImport,
 } from '../lib/forecast-calibration-import.js';
 import {
   assertCalibrationWritableLeaf,
@@ -1657,21 +1659,31 @@ salesForecastRoutes.post(
   requireForecastWrite,
   (c) => handleCalibrationImport(c, true),
 );
 
+async function readCalibrationClearFilters(c: Context): Promise<CalibrationClearFilters | undefined> {
+  const body = await c.req.json<CalibrationClearFilters>().catch(() => ({}));
+  return normalizeCalibrationClearFilters(body);
+}
+
 async function handleCalibrationClear(c: Context, commit: boolean) {
   const versionId = c.req.param('id')?.trim();
   if (!versionId) return c.json({ message: 'version id required' }, 400);
 
   try {
-    const result = await clearForecastVersionCalibrations({ versionId, commit });
+    const filters = await readCalibrationClearFilters(c);
+    const result = await clearForecastVersionCalibrations({ versionId, commit, filters });
     if (commit && (result.cleared ?? 0) > 0) {
       const user = await getCurrentUser(c);
       await writeAuditLog(c, {
         action: 'sales_forecast.calibration_clear',
         resourceType: 'sales_forecast_version',
         resourceId: versionId,
-        detail: { cleared: result.cleared, rowsWithManual: result.rowsWithManual },
+        detail: {
+          cleared: result.cleared,
+          rowsWithManual: result.rowsWithManual,
+          filters: filters ?? null,
+        },
         user,
       });
     }
     return c.json(result);
