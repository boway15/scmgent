e0b52aa docs: explain monthly single-version forecast operating model
550e858 feat: prefer formal monthly published forecast over SKU mosaic
c647b15 feat: expose scoped calibration clear on forecast draft toolbar
3d1217b feat: support filtered forecast calibration clear
6b2bb8c feat: add regenerate-full forecast action on draft versions
745e01e fix: set versionId on forecast monthly insert after regen refactor
f3718da feat: regenerate forecast system values without clearing calibrations
ab7abf0 feat: add forecast unpublish and remove merge-into-published entry
d8af189 fix: scope api.ts baseline typing to open_existing only
af8921d feat: open existing formal draft instead of creating duplicates
e93fad3 feat: unpublish formal forecast and archive same-month published peers
6bc7612 fix: deterministic formal version pick and reject unexpected status
0c16aad feat: gate formal forecast to one active version per start month

## Diff stat

 .superpowers/sdd/task-6-report.md                  |  45 ++--
 apps/web/server/lib/forecast-baseline-task.ts      |   7 +
 .../server/lib/forecast-calibration-import.test.ts |  20 ++
 apps/web/server/lib/forecast-calibration-import.ts | 156 +++++++++++--
 apps/web/server/lib/forecast-collaboration.ts      | 216 +++++++++++++++---
 apps/web/server/lib/forecast-formal-month.test.ts  |  74 +++++++
 apps/web/server/lib/forecast-formal-month.ts       |  69 ++++++
 .../server/lib/forecast-published-resolve.test.ts  |  81 +++++++
 apps/web/server/lib/forecast-published-resolve.ts  |  86 +++++++-
 .../web/server/lib/forecast-regen-preserve.test.ts | 117 ++++++++++
 apps/web/server/lib/forecast-regen-preserve.ts     | 146 +++++++++++++
 .../server/lib/forecast-version-unpublish.test.ts  |  36 +++
 apps/web/server/lib/forecast-version.ts            |  62 +++++-
 apps/web/server/routes/sales-forecast.ts           | 149 ++++++++++++-
 .../components/ForecastCalibrationImportDialog.tsx |  73 ++-----
 apps/web/src/components/ForecastHorizonPanel.tsx   |  37 +++-
 apps/web/src/lib/api.ts                            |  61 +++++-
 apps/web/src/lib/forecast-calibration-clear.ts     | 114 ++++++++++
 apps/web/src/lib/forecast-methodology.ts           |  34 ++-
 apps/web/src/lib/useForecastCalibrationClear.ts    |  47 ++++
 apps/web/src/pages/HelpCenterPage.tsx              |  37 +++-
 apps/web/src/pages/SalesForecastListPage.tsx       |  78 +++++--
 .../src/pages/SalesForecastVersionDetailPage.tsx   | 243 ++++++++++++---------
 23 files changed, 1716 insertions(+), 272 deletions(-)

## Full diff

diff --git a/apps/web/server/lib/forecast-baseline-task.ts b/apps/web/server/lib/forecast-baseline-task.ts
index f8d7349..2bc8c8d 100644
--- a/apps/web/server/lib/forecast-baseline-task.ts
+++ b/apps/web/server/lib/forecast-baseline-task.ts
@@ -16,9 +16,12 @@ export type BaselineTaskInput = {
   createdBy?: string;
   existingVersionId?: string;
   forceNewVersion?: boolean;
+  preserveCalibrations?: boolean;
+  excludeAccessories?: boolean;
 };
 
 import type { EligibilityStats } from './forecast-collaboration.js';
+import type { ForecastRegenSummary } from './forecast-regen-preserve.js';
 
 export type BaselineTaskResult = {
   version: {
@@ -32,6 +35,7 @@ export type BaselineTaskResult = {
   reviewRows: number;
   eligibilityStats?: EligibilityStats;
   platformsGenerated?: string[];
+  regenSummary?: ForecastRegenSummary;
 };
 
 export function parseBaselineTaskResult(summary: string | null | undefined): BaselineTaskResult | null {
@@ -58,6 +62,7 @@ export async function runBaselineForecastTask(runId: string, input: BaselineTask
       reviewRows: result.reviewRows,
       eligibilityStats: result.eligibilityStats,
       platformsGenerated: result.platformsGenerated,
+      regenSummary: result.regenSummary,
     };
     await finishTaskRun(runId, {
       success: true,
@@ -73,6 +78,8 @@ export async function runBaselineForecastTask(runId: string, input: BaselineTask
         background: true,
         taskRunId: runId,
         createdBy: input.createdBy,
+        ...(input.preserveCalibrations ? { mode: 'regen' as const } : {}),
+        ...(result.regenSummary ? { regenSummary: result.regenSummary } : {}),
       },
     });
     return payload;
diff --git a/apps/web/server/lib/forecast-calibration-import.test.ts b/apps/web/server/lib/forecast-calibration-import.test.ts
index fac3cbc..b8f016b 100644
--- a/apps/web/server/lib/forecast-calibration-import.test.ts
+++ b/apps/web/server/lib/forecast-calibration-import.test.ts
@@ -1,8 +1,10 @@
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
@@ -187,3 +189,21 @@ describe('parseCalibrationImportCsvBuffer wide', () => {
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
@@ -1,4 +1,4 @@
-import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
+import { and, eq, ilike, inArray, isNotNull, ne, or, sql, type SQL } from 'drizzle-orm';
 import { db, salesForecastMonthly, skus } from '@scm/db';
 import { roundDaily } from './forecast-baseline.js';
 import { isForecastV41PlatformCode } from './forecast-platform-scope.js';
@@ -8,6 +8,8 @@ import {
   parseForecastMonth,
 } from './forecast-demand.js';
 import { assertVersionIsDraft } from './forecast-version.js';
+import { parseForecastSkuQuery } from './forecast-sku-query.js';
+import { resolveProjectGroupFilters } from './sku-category.js';
 import { wideCsvBufferToRowObjects } from './sales-report-parser.js';
 
 export const DEFAULT_CALIBRATION_IMPORT_REASON = '导入';
@@ -648,26 +650,135 @@ export type ForecastCalibrationClearResult = {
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
@@ -712,14 +823,23 @@ export async function clearForecastVersionCalibrations(input: {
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
diff --git a/apps/web/server/lib/forecast-collaboration.ts b/apps/web/server/lib/forecast-collaboration.ts
index 21ab361..e147c13 100644
--- a/apps/web/server/lib/forecast-collaboration.ts
+++ b/apps/web/server/lib/forecast-collaboration.ts
@@ -59,6 +59,19 @@ import {
 import { horizonBandFromIndex } from './forecast-horizon-band.js';
 import { FORECAST_HORIZON_MONTHS } from './forecast-limits.js';
 import { resolveBaselineGenerationAsOf } from './forecast-start-month.js';
+import {
+  assembleForecastMonthlyInsertRow,
+  buildForecastRegenTouchedKey,
+  buildSystemOnlyForecastUpdate,
+  buildZeroSystemForecastRowPatch,
+  classifyRegenStaleRow,
+  emptyForecastRegenSummary,
+  hasManualCalibration,
+  isLargeCalibrationGap,
+  mergeForecastRegenSummary,
+  resolvePreserveCalibrationsOnRegen,
+  type ForecastRegenSummary,
+} from './forecast-regen-preserve.js';
 import {
   buildCategoryPoolKey,
   computePoolDailyFromSkus,
@@ -865,6 +878,8 @@ export async function generateBaselineForecastVersion(input: {
   forceNewVersion?: boolean;
   /** 走步 --replace：在已有版本上继续生成 */
   existingVersionId?: string;
+  /** 重算时保留 manual/adjustReason；正式草稿全量重算默认 true */
+  preserveCalibrations?: boolean;
   /** 柔性窗偏差校正；默认读 forecast-calibration.json */
   flexBiasShadow?: boolean;
   /** 类目季节指数。默认 shadow，不改变预测值。 */
@@ -897,6 +912,7 @@ async function generateBaselineForecastVersionForStation(input: {
   createdBy?: string;
   algoMode?: ForecastAlgoMode;
   existingVersionId?: string;
+  preserveCalibrations?: boolean;
   useGlobalVersion?: boolean;
   purgeSkuScope?: boolean;
   forceNewVersion?: boolean;
@@ -988,6 +1004,7 @@ async function generateBaselineForecastVersionForStation(input: {
   let lastResult: Awaited<ReturnType<typeof generateBaselineForStationPlatform>> | undefined;
   let totalForecastRows = 0;
   let totalReviewRows = 0;
+  let mergedRegenSummary: ForecastRegenSummary | undefined;
   const mergedEligibilityStats = emptyEligibilityStats();
   const regionBuckets = await resolveSalesRegionBuckets();
 
@@ -1017,6 +1034,11 @@ async function generateBaselineForecastVersionForStation(input: {
         mergedEligibilityStats.byTier[tier] += part.eligibilityStats.byTier[tier];
       }
     }
+    if (part.regenSummary) {
+      mergedRegenSummary = mergedRegenSummary
+        ? mergeForecastRegenSummary(mergedRegenSummary, part.regenSummary)
+        : { ...part.regenSummary };
+    }
   }
 
   if (!lastResult) {
@@ -1029,6 +1051,7 @@ async function generateBaselineForecastVersionForStation(input: {
     reviewRows: totalReviewRows,
     eligibilityStats: mergedEligibilityStats,
     platformsGenerated: [...platforms],
+    regenSummary: mergedRegenSummary,
   });
 }
 
@@ -1071,11 +1094,13 @@ async function generateBaselineForPlatformRegions(input: {
   flexBiasShadow?: boolean;
   seasonalIndexMode?: SeasonalIndexMode;
   excludeAccessories?: boolean;
+  preserveCalibrations?: boolean;
 }) {
   let versionId = input.existingVersionId;
   let lastResult: Awaited<ReturnType<typeof generateBaselineForStationPlatform>> | undefined;
   let totalForecastRows = 0;
   let totalReviewRows = 0;
+  let mergedRegenSummary: ForecastRegenSummary | undefined;
   const mergedEligibilityStats = emptyEligibilityStats();
   const generatedRegions: string[] = [];
   const regionMappingTables = await loadRegionMappingTables(db);
@@ -1114,6 +1139,11 @@ async function generateBaselineForPlatformRegions(input: {
         mergedEligibilityStats.byTier[tier] += part.eligibilityStats.byTier[tier];
       }
     }
+    if (part.regenSummary) {
+      mergedRegenSummary = mergedRegenSummary
+        ? mergeForecastRegenSummary(mergedRegenSummary, part.regenSummary)
+        : { ...part.regenSummary };
+    }
   }
 
   // 本平台结束即可回收；下一平台会重新加载。区域之间仍复用这两份。
@@ -1131,6 +1161,7 @@ async function generateBaselineForPlatformRegions(input: {
     eligibilityStats: mergedEligibilityStats,
     platformsGenerated: [input.platform],
     regionsGenerated: generatedRegions,
+    regenSummary: mergedRegenSummary,
   };
 }
 
@@ -1147,6 +1178,7 @@ async function generateBaselineForStationPlatform(input: {
   createdBy?: string;
   algoMode?: ForecastAlgoMode;
   existingVersionId?: string;
+  preserveCalibrations?: boolean;
   useGlobalVersion?: boolean;
   purgeSkuScope?: boolean;
   purgePlatformScope?: 'all' | 'current';
@@ -1205,6 +1237,15 @@ async function generateBaselineForStationPlatform(input: {
     }),
     today: input.today,
   });
+  const preserveCalibrations = resolvePreserveCalibrationsOnRegen({
+    preserveCalibrations: input.preserveCalibrations,
+    existingVersionId: input.existingVersionId ?? version.id,
+    purgeSkuScope: input.purgeSkuScope,
+    startMonth,
+    now: today,
+  });
+  const regenTouchedKeys = preserveCalibrations ? new Set<string>() : undefined;
+  const regenSummary = preserveCalibrations ? emptyForecastRegenSummary() : undefined;
   const algoMode = input.algoMode ?? resolveForecastAlgoMode();
   const useMonthlyAbcd = isMonthlyAbcdAlgoMode(algoMode);
   const useAllCatV41 = isAllCatV41AlgoMode(algoMode);
@@ -1288,19 +1329,21 @@ async function generateBaselineForStationPlatform(input: {
     skuRows = skuRows.filter((sku) => !isAccessorySku({ code: sku.code, skuKind: sku.skuKind }));
   }
 
-  if (!input.purgeSkuScope) {
-    if (input.purgePlatformScope === 'all') {
-      await purgeForecastVersionScope(version.id, { station, platform: 'ALL' });
-    } else if (input.purgePlatformScope === 'current') {
-      await purgeForecastVersionScope(version.id, { station, platform });
+  if (!preserveCalibrations) {
+    if (!input.purgeSkuScope) {
+      if (input.purgePlatformScope === 'all') {
+        await purgeForecastVersionScope(version.id, { station, platform: 'ALL' });
+      } else if (input.purgePlatformScope === 'current') {
+        await purgeForecastVersionScope(version.id, { station, platform });
+      }
     }
-  }
 
-  if (input.purgeSkuScope && skuRows.length > 0) {
-    await purgeSkuForecastScopeForVersion(
-      version.id,
-      skuRows.map((sku) => sku.id),
-    );
+    if (input.purgeSkuScope && skuRows.length > 0) {
+      await purgeSkuForecastScopeForVersion(
+        version.id,
+        skuRows.map((sku) => sku.id),
+      );
+    }
   }
 
   let forecastRows = 0;
@@ -2188,9 +2231,25 @@ async function generateBaselineForStationPlatform(input: {
     }
   }
 
-  await flushForecastMonthlyRows(forecastDrafts);
+  await flushForecastMonthlyRows(forecastDrafts, {
+    touchedKeys: regenTouchedKeys,
+    regenSummary,
+  });
   forecastRows = forecastDrafts.length;
 
+  if (preserveCalibrations && regenTouchedKeys && regenSummary) {
+    const stalePart = await applyRegenStaleForecastCleanup({
+      versionId: version.id,
+      platform,
+      salesRegion,
+      touchedKeys: regenTouchedKeys,
+      skuIds: input.purgeSkuScope && skuIds.length ? skuIds : undefined,
+    });
+    regenSummary.keptCalibratedStale += stalePart.keptCalibratedStale;
+    regenSummary.deletedStale += stalePart.deletedStale;
+    regenSummary.largeCalibrationGapSamples += stalePart.largeCalibrationGapSamples;
+  }
+
   for (const item of reviewDrafts) {
     await upsertReviewItem(version.id, item);
     reviewRows++;
@@ -2228,6 +2287,7 @@ async function generateBaselineForStationPlatform(input: {
     reviewRows,
     eligibilityStats,
     platformsGenerated: [platform],
+    regenSummary,
   };
 }
 
@@ -2404,6 +2464,71 @@ function warehouseCodesForStation(
 
 const FORECAST_FLUSH_SIZE = 500;
 
+async function applyRegenStaleForecastCleanup(input: {
+  versionId: string;
+  platform: string;
+  salesRegion: string;
+  touchedKeys: Set<string>;
+  skuIds?: string[];
+}): Promise<Pick<ForecastRegenSummary, 'keptCalibratedStale' | 'deletedStale' | 'largeCalibrationGapSamples'>> {
+  const conditions = [
+    eq(salesForecastMonthly.versionId, input.versionId),
+    eq(salesForecastMonthly.platform, input.platform),
+    eq(salesForecastMonthly.salesRegion, input.salesRegion),
+  ];
+  if (input.skuIds?.length) {
+    conditions.push(inArray(salesForecastMonthly.skuId, input.skuIds));
+  }
+
+  const rows = await db
+    .select({
+      id: salesForecastMonthly.id,
+      skuId: salesForecastMonthly.skuId,
+      salesRegion: salesForecastMonthly.salesRegion,
+      platform: salesForecastMonthly.platform,
+      forecastYear: salesForecastMonthly.forecastYear,
+      month: salesForecastMonthly.month,
+      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
+    })
+    .from(salesForecastMonthly)
+    .where(and(...conditions));
+
+  let keptCalibratedStale = 0;
+  let deletedStale = 0;
+  let largeCalibrationGapSamples = 0;
+
+  for (const row of rows) {
+    const key = buildForecastRegenTouchedKey({
+      skuId: row.skuId,
+      salesRegion: row.salesRegion,
+      platform: row.platform,
+      forecastYear: row.forecastYear,
+      month: row.month,
+    });
+    if (input.touchedKeys.has(key)) continue;
+
+    const hasManual = hasManualCalibration(row.manualDailyAvg);
+    const action = classifyRegenStaleRow({ hasManual });
+    if (action === 'delete') {
+      await db.delete(salesForecastMonthly).where(eq(salesForecastMonthly.id, row.id));
+      deletedStale++;
+      continue;
+    }
+
+    await db
+      .update(salesForecastMonthly)
+      .set(buildZeroSystemForecastRowPatch())
+      .where(eq(salesForecastMonthly.id, row.id));
+    keptCalibratedStale++;
+    const manual = Number(row.manualDailyAvg);
+    if (isLargeCalibrationGap(0, manual)) {
+      largeCalibrationGapSamples++;
+    }
+  }
+
+  return { keptCalibratedStale, deletedStale, largeCalibrationGapSamples };
+}
+
 type ForecastMonthlyDraft = {
   skuId: string;
   station: string;
@@ -2427,13 +2552,18 @@ type ForecastMonthlyDraft = {
   forecastModel?: string;
 };
 
-async function flushForecastMonthlyRows(rows: ForecastMonthlyDraft[]) {
+type ForecastMonthlyUpsertContext = {
+  touchedKeys?: Set<string>;
+  regenSummary?: ForecastRegenSummary;
+};
+
+async function flushForecastMonthlyRows(rows: ForecastMonthlyDraft[], context?: ForecastMonthlyUpsertContext) {
   for (let offset = 0; offset < rows.length; offset += FORECAST_FLUSH_SIZE) {
     const chunk = rows.slice(offset, offset + FORECAST_FLUSH_SIZE);
     if (!chunk.length) continue;
 
     for (const row of chunk) {
-      await upsertForecastMonthlyRow(row);
+      await upsertForecastMonthlyRow(row, context);
     }
   }
 }
@@ -2481,10 +2611,13 @@ async function upsertReviewItem(versionId: string, item: ReviewItemDraft) {
   });
 }
 
-async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft) {
+async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft, context?: ForecastMonthlyUpsertContext) {
   assertForecastWriteAllowed();
   const [existing] = await db
-    .select({ id: salesForecastMonthly.id })
+    .select({
+      id: salesForecastMonthly.id,
+      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
+    })
     .from(salesForecastMonthly)
     .where(
       and(
@@ -2498,7 +2631,8 @@ async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft) {
     )
     .limit(1);
 
-  const values = {
+  // 系统列清单见 forecast-regen-preserve SYSTEM_FORECAST_UPDATE_KEYS；不得写入 manual/adjustReason。
+  const values = buildSystemOnlyForecastUpdate({
     forecastDailyAvg: String(roundDaily(input.forecastDailyAvg)),
     baselineDailyAvg: String(roundDaily(input.baselineDailyAvg)),
     lifecycle: input.lifecycle,
@@ -2516,22 +2650,48 @@ async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft) {
       input.forecastDailyP90 != null ? String(roundDaily(input.forecastDailyP90)) : null,
     forecastModel: input.forecastModel ?? null,
     source: 'import' as const,
-    versionId: input.versionId,
     updatedAt: new Date(),
-  };
+  });
+
+  if (context?.touchedKeys) {
+    context.touchedKeys.add(
+      buildForecastRegenTouchedKey({
+        skuId: input.skuId,
+        salesRegion: input.salesRegion,
+        platform: input.platform,
+        forecastYear: input.forecastYear,
+        month: input.month,
+      }),
+    );
+  }
 
   if (existing) {
     await db.update(salesForecastMonthly).set(values).where(eq(salesForecastMonthly.id, existing.id));
+    if (context?.regenSummary) {
+      context.regenSummary.updated++;
+      const manual = existing.manualDailyAvg != null ? Number(existing.manualDailyAvg) : NaN;
+      if (Number.isFinite(manual) && isLargeCalibrationGap(roundDaily(input.forecastDailyAvg), manual)) {
+        context.regenSummary.largeCalibrationGapSamples++;
+      }
+    }
     return;
   }
 
-  await db.insert(salesForecastMonthly).values({
-    skuId: input.skuId,
-    station: input.station,
-    salesRegion: input.salesRegion,
-    platform: input.platform,
-    forecastYear: input.forecastYear,
-    month: input.month,
-    ...values,
-  });
+  await db.insert(salesForecastMonthly).values(
+    assembleForecastMonthlyInsertRow(
+      {
+        skuId: input.skuId,
+        station: input.station,
+        salesRegion: input.salesRegion,
+        platform: input.platform,
+        forecastYear: input.forecastYear,
+        month: input.month,
+        versionId: input.versionId,
+      },
+      values,
+    ),
+  );
+  if (context?.regenSummary) {
+    context.regenSummary.inserted++;
+  }
 }
diff --git a/apps/web/server/lib/forecast-formal-month.test.ts b/apps/web/server/lib/forecast-formal-month.test.ts
new file mode 100644
index 0000000..0dc316d
--- /dev/null
+++ b/apps/web/server/lib/forecast-formal-month.test.ts
@@ -0,0 +1,74 @@
+import { describe, it } from 'node:test';
+import assert from 'node:assert/strict';
+import {
+  isFormalForecastStartMonth,
+  decideFormalGenerateAction,
+  assertFormalFullScopeAllowed,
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
+
+it('formal month rejects partial sku scope at policy layer', () => {
+  assert.equal(
+    assertFormalFullScopeAllowed({ startMonth: '2026-12', skuCode: 'DJ1', now: new Date('2026-12-03T00:00:00Z') }),
+    false,
+  );
+  assert.equal(
+    assertFormalFullScopeAllowed({ startMonth: '2026-12', projectGroups: ['G1'], now: new Date('2026-12-03T00:00:00Z') }),
+    false,
+  );
+  assert.equal(
+    assertFormalFullScopeAllowed({ startMonth: '2026-12', now: new Date('2026-12-03T00:00:00Z') }),
+    true,
+  );
+});
\ No newline at end of file
diff --git a/apps/web/server/lib/forecast-formal-month.ts b/apps/web/server/lib/forecast-formal-month.ts
new file mode 100644
index 0000000..da074e5
--- /dev/null
+++ b/apps/web/server/lib/forecast-formal-month.ts
@@ -0,0 +1,69 @@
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
+
+export function assertFormalFullScopeAllowed(input: {
+  startMonth: string;
+  skuCode?: string | null;
+  projectGroups?: string[] | null;
+  now?: Date;
+}): boolean {
+  if (!isFormalForecastStartMonth(input.startMonth, input.now)) return true;
+  if (input.skuCode?.trim()) return false;
+  if (input.projectGroups?.some((g) => g.trim())) return false;
+  return true;
+}
\ No newline at end of file
diff --git a/apps/web/server/lib/forecast-published-resolve.test.ts b/apps/web/server/lib/forecast-published-resolve.test.ts
index 8c3452d..0dbb462 100644
--- a/apps/web/server/lib/forecast-published-resolve.test.ts
+++ b/apps/web/server/lib/forecast-published-resolve.test.ts
@@ -1,7 +1,9 @@
 import { describe, it } from 'node:test';
 import assert from 'node:assert/strict';
 import {
+  findLatestFormalPublishedVersionId,
   pickLatestPublishedVersionPerSku,
+  pickPublishedVersionStrategy,
   resolvePublishedSkuProfileSegment,
   resolveT99FallbackDiscountFromFactors,
   T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT,
@@ -55,6 +57,85 @@ describe('forecast-published-resolve', () => {
     );
   });
 
+  it('prefers single formal published version for all skus when present', () => {
+    const map = pickPublishedVersionStrategy({
+      formalPublishedVersionId: 'formal-dec',
+      mosaicBySku: new Map([
+        ['s1', 'old-a'],
+        ['s2', 'old-b'],
+      ]),
+    });
+    assert.equal(map.get('s1'), 'formal-dec');
+    assert.equal(map.get('s2'), 'formal-dec');
+  });
+
+  it('falls back to mosaic when no formal published', () => {
+    const map = pickPublishedVersionStrategy({
+      formalPublishedVersionId: null,
+      mosaicBySku: new Map([['s1', 'old-a']]),
+    });
+    assert.equal(map.get('s1'), 'old-a');
+  });
+
+  it('pickPublishedVersionStrategy mosaic fallback for skus missing from formal version', () => {
+    const map = pickPublishedVersionStrategy({
+      formalPublishedVersionId: 'formal-dec',
+      mosaicBySku: new Map([
+        ['s1', 'old-a'],
+        ['s-new', 'old-mosaic'],
+      ]),
+      formalVersionSkuIds: new Set(['s1']),
+      skuIds: ['s1', 's-new'],
+    });
+    assert.equal(map.get('s1'), 'formal-dec');
+    assert.equal(map.get('s-new'), 'old-mosaic');
+  });
+
+  it('findLatestFormalPublishedVersionId picks max non-backtest start_month', () => {
+    const now = new Date('2026-12-15T00:00:00.000Z');
+    const id = findLatestFormalPublishedVersionId(
+      [
+        {
+          id: 'backtest-oct',
+          startMonth: '2026-10',
+          publishedAt: new Date('2026-11-01T00:00:00.000Z'),
+        },
+        {
+          id: 'formal-nov',
+          startMonth: '2026-11',
+          publishedAt: new Date('2026-11-20T00:00:00.000Z'),
+        },
+        {
+          id: 'formal-dec',
+          startMonth: '2026-12',
+          publishedAt: new Date('2026-12-01T00:00:00.000Z'),
+        },
+      ],
+      now,
+    );
+    assert.equal(id, 'formal-dec');
+  });
+
+  it('findLatestFormalPublishedVersionId tie-breaks by published_at on same start_month', () => {
+    const now = new Date('2026-12-15T00:00:00.000Z');
+    const id = findLatestFormalPublishedVersionId(
+      [
+        {
+          id: 'formal-dec-a',
+          startMonth: '2026-12',
+          publishedAt: new Date('2026-12-01T00:00:00.000Z'),
+        },
+        {
+          id: 'formal-dec-b',
+          startMonth: '2026-12',
+          publishedAt: new Date('2026-12-10T00:00:00.000Z'),
+        },
+      ],
+      now,
+    );
+    assert.equal(id, 'formal-dec-b');
+  });
+
   it('resolvePublishedSkuProfileSegment prefers non-T99 over ALL empty', () => {
     assert.equal(
       resolvePublishedSkuProfileSegment([
diff --git a/apps/web/server/lib/forecast-published-resolve.ts b/apps/web/server/lib/forecast-published-resolve.ts
index 32299a6..b2f4abb 100644
--- a/apps/web/server/lib/forecast-published-resolve.ts
+++ b/apps/web/server/lib/forecast-published-resolve.ts
@@ -13,6 +13,7 @@ import { resolveAnchorProfileSegment } from './forecast-horizon.js';
 import { profileClassFromSegment } from './forecast-profile-class.js';
 import { FORECAST_GLOBAL_STATION } from './forecast-station-scope.js';
 import { isForecastV41PlatformCode } from './forecast-platform-scope.js';
+import { isForecastStartMonthBacktest } from './forecast-start-month.js';
 
 export type PublishedForecastEntry = {
   map: Map<string, number>;
@@ -65,6 +66,57 @@ export function pickLatestPublishedVersionPerSku(
   return new Map([...best.entries()].map(([skuId, item]) => [skuId, item.versionId]));
 }
 
+export type FormalPublishedVersionRow = {
+  id: string;
+  startMonth: string | null;
+  publishedAt: Date | null;
+};
+
+/** 已发布版本中 start_month 最大且非回测者；并列取 published_at 最新 */
+export function findLatestFormalPublishedVersionId(
+  rows: readonly FormalPublishedVersionRow[],
+  now = new Date(),
+): string | null {
+  let best: { id: string; startMonth: string; publishedAt: number } | null = null;
+  for (const row of rows) {
+    const startMonth = row.startMonth?.trim();
+    if (!startMonth || isForecastStartMonthBacktest(startMonth, now)) continue;
+    const publishedAt = row.publishedAt?.getTime() ?? 0;
+    if (
+      !best ||
+      startMonth > best.startMonth ||
+      (startMonth === best.startMonth && publishedAt > best.publishedAt)
+    ) {
+      best = { id: row.id, startMonth, publishedAt };
+    }
+  }
+  return best?.id ?? null;
+}
+
+export function pickPublishedVersionStrategy(input: {
+  formalPublishedVersionId: string | null;
+  mosaicBySku: Map<string, string>;
+  /** 正式版内有叶子行的 SKU；未提供时凡在 skuIds 内均映射正式版 */
+  formalVersionSkuIds?: Set<string>;
+  skuIds?: string[];
+}): Map<string, string> {
+  if (!input.formalPublishedVersionId) {
+    return new Map(input.mosaicBySku);
+  }
+  const skuIds = input.skuIds ?? [...input.mosaicBySku.keys()];
+  const formalSku = input.formalVersionSkuIds;
+  const result = new Map<string, string>();
+  for (const skuId of skuIds) {
+    if (!formalSku || formalSku.has(skuId)) {
+      result.set(skuId, input.formalPublishedVersionId);
+    } else {
+      const mosaic = input.mosaicBySku.get(skuId);
+      if (mosaic) result.set(skuId, mosaic);
+    }
+  }
+  return result;
+}
+
 const SKU_IN_CHUNK = 2000;
 
 export async function resolvePublishedVersionIdBySkuIds(
@@ -80,11 +132,14 @@ export async function resolvePublishedVersionIdBySkuIds(
     .select({
       id: salesForecastVersions.id,
       publishedAt: salesForecastVersions.publishedAt,
+      startMonth: salesForecastVersions.startMonth,
     })
     .from(salesForecastVersions)
     .where(eq(salesForecastVersions.status, 'published'));
   if (!publishedVersions.length) return new Map();
 
+  const formalPublishedVersionId = findLatestFormalPublishedVersionId(publishedVersions);
+
   const publishedAtById = new Map(
     publishedVersions.map((row) => [row.id, row.publishedAt] as const),
   );
@@ -122,8 +177,37 @@ export async function resolvePublishedVersionIdBySkuIds(
     }
   }
 
+  const mosaicBySku = pickLatestPublishedVersionPerSku(rows);
+
+  let formalVersionSkuIds: Set<string> | undefined;
+  if (formalPublishedVersionId) {
+    formalVersionSkuIds = new Set<string>();
+    for (let offset = 0; offset < skuIds.length; offset += SKU_IN_CHUNK) {
+      const chunk = skuIds.slice(offset, offset + SKU_IN_CHUNK);
+      const chunkRows = await db
+        .selectDistinct({ skuId: salesForecastMonthly.skuId })
+        .from(salesForecastMonthly)
+        .where(
+          and(
+            eq(salesForecastMonthly.versionId, formalPublishedVersionId),
+            inArray(salesForecastMonthly.skuId, chunk),
+            eq(salesForecastMonthly.station, station),
+            preferRegion ? ne(salesForecastMonthly.salesRegion, 'ALL') : undefined,
+          ),
+        );
+      for (const row of chunkRows) {
+        formalVersionSkuIds.add(row.skuId);
+      }
+    }
+  }
+
   // 新主路径不回退遗留 sales_region='ALL'（迁移前全站口径仅只读查看）
-  return pickLatestPublishedVersionPerSku(rows);
+  return pickPublishedVersionStrategy({
+    formalPublishedVersionId,
+    mosaicBySku,
+    formalVersionSkuIds,
+    skuIds,
+  });
 }
 
 export async function resolvePublishedVersionIdForSku(
diff --git a/apps/web/server/lib/forecast-regen-preserve.test.ts b/apps/web/server/lib/forecast-regen-preserve.test.ts
new file mode 100644
index 0000000..92769c0
--- /dev/null
+++ b/apps/web/server/lib/forecast-regen-preserve.test.ts
@@ -0,0 +1,117 @@
+import { describe, it } from 'node:test';
+import assert from 'node:assert/strict';
+import {
+  assembleForecastMonthlyInsertRow,
+  buildForecastRegenTouchedKey,
+  buildSystemOnlyForecastUpdate,
+  classifyRegenStaleRow,
+  isLargeCalibrationGap,
+  SYSTEM_FORECAST_UPDATE_KEYS,
+} from './forecast-regen-preserve.js';
+
+describe('classifyRegenStaleRow', () => {
+  it('keeps calibrated rows', () => {
+    assert.equal(classifyRegenStaleRow({ hasManual: true }), 'keep_zero_system');
+  });
+  it('deletes uncalibrated stale rows', () => {
+    assert.equal(classifyRegenStaleRow({ hasManual: false }), 'delete');
+  });
+});
+
+describe('SYSTEM_FORECAST_UPDATE_KEYS', () => {
+  it('never includes calibration fields', () => {
+    assert.equal(SYSTEM_FORECAST_UPDATE_KEYS.includes('manualDailyAvg'), false);
+    assert.equal(SYSTEM_FORECAST_UPDATE_KEYS.includes('adjustReason'), false);
+  });
+});
+
+describe('assembleForecastMonthlyInsertRow', () => {
+  it('includes versionId with system patch', () => {
+    const system = buildSystemOnlyForecastUpdate({
+      forecastDailyAvg: '3',
+      baselineDailyAvg: '2',
+    });
+    const row = assembleForecastMonthlyInsertRow(
+      {
+        skuId: 'sku-1',
+        station: 'ALL',
+        salesRegion: 'US',
+        platform: 'AMAZON',
+        forecastYear: 2026,
+        month: 3,
+        versionId: 'ver-9',
+      },
+      system,
+    );
+    assert.equal(row.versionId, 'ver-9');
+    assert.equal(row.forecastDailyAvg, '3');
+    assert.equal('manualDailyAvg' in row, false);
+  });
+
+  it('rejects missing versionId', () => {
+    assert.throws(
+      () =>
+        assembleForecastMonthlyInsertRow(
+          {
+            skuId: 'sku-1',
+            station: 'ALL',
+            salesRegion: 'US',
+            platform: 'AMAZON',
+            forecastYear: 2026,
+            month: 3,
+            versionId: '',
+          },
+          {},
+        ),
+      /versionId/,
+    );
+  });
+});
+
+describe('buildSystemOnlyForecastUpdate', () => {
+  it('rejects calibration fields', () => {
+    assert.throws(
+      () =>
+        buildSystemOnlyForecastUpdate({
+          forecastDailyAvg: '1',
+          manualDailyAvg: '2',
+        }),
+      /manualDailyAvg/,
+    );
+  });
+
+  it('keeps only system keys', () => {
+    const patch = buildSystemOnlyForecastUpdate({
+      forecastDailyAvg: '3',
+      baselineDailyAvg: '2',
+      extra: 'drop',
+    });
+    assert.deepEqual(patch, {
+      forecastDailyAvg: '3',
+      baselineDailyAvg: '2',
+    });
+  });
+});
+
+describe('buildForecastRegenTouchedKey', () => {
+  it('formats sku region platform year-month', () => {
+    assert.equal(
+      buildForecastRegenTouchedKey({
+        skuId: 'sku-1',
+        salesRegion: 'US',
+        platform: 'AMAZON',
+        forecastYear: 2026,
+        month: 8,
+      }),
+      'sku-1::US::AMAZON::2026-08',
+    );
+  });
+});
+
+describe('isLargeCalibrationGap', () => {
+  it('flags relative gap >= 50% when manual positive', () => {
+    assert.equal(isLargeCalibrationGap(10, 20), true);
+    assert.equal(isLargeCalibrationGap(16, 20), false);
+    assert.equal(isLargeCalibrationGap(5, 0), false);
+  });
+});
\ No newline at end of file
diff --git a/apps/web/server/lib/forecast-regen-preserve.ts b/apps/web/server/lib/forecast-regen-preserve.ts
new file mode 100644
index 0000000..5b9336f
--- /dev/null
+++ b/apps/web/server/lib/forecast-regen-preserve.ts
@@ -0,0 +1,146 @@
+import { isForecastStartMonthBacktest } from './forecast-start-month.js';
+
+export type RegenStaleAction = 'keep_zero_system' | 'delete';
+
+export function classifyRegenStaleRow(input: { hasManual: boolean }): RegenStaleAction {
+  return input.hasManual ? 'keep_zero_system' : 'delete';
+}
+
+export const SYSTEM_FORECAST_UPDATE_KEYS = [
+  'forecastDailyAvg',
+  'baselineDailyAvg',
+  'lifecycle',
+  'confidenceLevel',
+  'horizonFactors',
+  'forecastProfileClass',
+  'profileSegment',
+  'horizonBand',
+  'continuity12m',
+  'cv12m',
+  'forecastDailyP10',
+  'forecastDailyP90',
+  'forecastModel',
+  'source',
+  'updatedAt',
+] as const;
+
+const FORBIDDEN_FORECAST_UPDATE_KEYS = new Set(['manualDailyAvg', 'adjustReason']);
+
+export type ForecastMonthlyInsertIdentity = {
+  skuId: string;
+  station: string;
+  salesRegion: string;
+  platform: string;
+  forecastYear: number;
+  month: number;
+  versionId: string;
+};
+
+/** INSERT 行 = 身份列 + 系统 patch（patch 不含 versionId，由 identity 携带）。 */
+export function assembleForecastMonthlyInsertRow(
+  identity: ForecastMonthlyInsertIdentity,
+  systemPatch: Record<string, unknown>,
+): ForecastMonthlyInsertIdentity & Record<string, unknown> {
+  if (!identity.versionId?.trim()) {
+    throw new Error('forecast monthly insert requires versionId');
+  }
+  return { ...identity, ...systemPatch };
+}
+
+export function buildSystemOnlyForecastUpdate<T extends Record<string, unknown>>(values: T) {
+  for (const key of Object.keys(values)) {
+    if (FORBIDDEN_FORECAST_UPDATE_KEYS.has(key)) {
+      throw new Error(`forecast system update must not include ${key}`);
+    }
+  }
+  const allowed = new Set<string>(SYSTEM_FORECAST_UPDATE_KEYS);
+  const patch: Record<string, unknown> = {};
+  for (const [key, value] of Object.entries(values)) {
+    if (allowed.has(key)) {
+      patch[key] = value;
+    }
+  }
+  return patch;
+}
+
+export function buildForecastRegenTouchedKey(input: {
+  skuId: string;
+  salesRegion: string;
+  platform: string;
+  forecastYear: number;
+  month: number;
+}): string {
+  const ym = `${input.forecastYear}-${String(input.month).padStart(2, '0')}`;
+  return `${input.skuId}::${input.salesRegion}::${input.platform}::${ym}`;
+}
+
+export function hasManualCalibration(manualDailyAvg: string | null | undefined): boolean {
+  return manualDailyAvg != null && manualDailyAvg !== '';
+}
+
+export function isLargeCalibrationGap(systemDaily: number, manualDaily: number): boolean {
+  if (!(manualDaily > 0)) return false;
+  return Math.abs(systemDaily - manualDaily) / manualDaily >= 0.5;
+}
+
+export function buildZeroSystemForecastRowPatch(now = new Date()) {
+  return buildSystemOnlyForecastUpdate({
+    forecastDailyAvg: '0',
+    baselineDailyAvg: '0',
+    forecastDailyP10: null,
+    forecastDailyP90: null,
+    continuity12m: null,
+    cv12m: null,
+    source: 'import',
+    updatedAt: now,
+  });
+}
+
+export type ForecastRegenSummary = {
+  updated: number;
+  inserted: number;
+  keptCalibratedStale: number;
+  deletedStale: number;
+  largeCalibrationGapSamples: number;
+};
+
+export function emptyForecastRegenSummary(): ForecastRegenSummary {
+  return {
+    updated: 0,
+    inserted: 0,
+    keptCalibratedStale: 0,
+    deletedStale: 0,
+    largeCalibrationGapSamples: 0,
+  };
+}
+
+export function mergeForecastRegenSummary(
+  left: ForecastRegenSummary,
+  right: ForecastRegenSummary,
+): ForecastRegenSummary {
+  return {
+    updated: left.updated + right.updated,
+    inserted: left.inserted + right.inserted,
+    keptCalibratedStale: left.keptCalibratedStale + right.keptCalibratedStale,
+    deletedStale: left.deletedStale + right.deletedStale,
+    largeCalibrationGapSamples: left.largeCalibrationGapSamples + right.largeCalibrationGapSamples,
+  };
+}
+
+/** 正式草稿全量重算默认保留校准；单 SKU 重算与显式 false 不保留。 */
+export function resolvePreserveCalibrationsOnRegen(input: {
+  preserveCalibrations?: boolean;
+  existingVersionId?: string;
+  purgeSkuScope?: boolean;
+  startMonth?: string | null;
+  now?: Date;
+}): boolean {
+  if (input.preserveCalibrations === false) return false;
+  if (input.preserveCalibrations === true) return true;
+  if (input.purgeSkuScope) return false;
+  if (!input.existingVersionId?.trim()) return false;
+  const month = input.startMonth?.trim();
+  if (!month) return false;
+  if (isForecastStartMonthBacktest(month, input.now)) return false;
+  return true;
+}
\ No newline at end of file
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
@@ -1,4 +1,4 @@
-import { eq, and, desc, isNull, inArray, sql, ilike, or } from 'drizzle-orm';
+import { eq, and, desc, isNull, inArray, sql, ilike, or, ne } from 'drizzle-orm';
 import {
   db,
   salesForecastVersions,
@@ -166,6 +166,62 @@ export async function allocateUniqueDraftVersionName(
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
@@ -177,6 +233,10 @@ export async function publishForecastVersion(versionId: string, publishedBy: str
   if (version.status !== 'draft') throw new Error('Only draft versions can be published');
   assertForecastVersionEligibleForReplenishment(version.startMonth);
 
+  if (version.startMonth?.trim()) {
+    await archiveOtherPublishedForStartMonth(version.startMonth.trim(), versionId);
+  }
+
   const [published] = await db
     .update(salesForecastVersions)
     .set({
diff --git a/apps/web/server/routes/sales-forecast.ts b/apps/web/server/routes/sales-forecast.ts
index 75bd254..1605a0a 100644
--- a/apps/web/server/routes/sales-forecast.ts
+++ b/apps/web/server/routes/sales-forecast.ts
@@ -29,6 +29,7 @@ import { countBaselineForecastPlatforms } from '../lib/forecast-platform-scope.j
 import {
   getOrCreateDraftVersion,
   publishForecastVersion,
+  unpublishForecastVersion,
   archiveForecastVersion,
   deleteDraftForecastVersion,
   listForecastVersionsPage,
@@ -39,6 +40,7 @@ import {
   getForecastVersionById,
   mergeDraftIntoPrimaryPublished,
   assertForecastVersionEligibleForReplenishment,
+  isForecastPipelineBusy,
 } from '../lib/forecast-version.js';
 import { buildBaselineDraftVersionName } from '../lib/forecast-version-label.js';
 import {
@@ -63,6 +65,8 @@ import {
 import { type ForecastHorizonExportMode } from '../lib/forecast-horizon-export.js';
 import {
   clearForecastVersionCalibrations,
+  normalizeCalibrationClearFilters,
+  type CalibrationClearFilters,
   runForecastCalibrationImport,
 } from '../lib/forecast-calibration-import.js';
 import {
@@ -85,6 +89,11 @@ import {
   parseAndValidateForecastStartMonth,
   resolveForecastStartMonthAsOf,
 } from '../lib/forecast-start-month.js';
+import {
+  assertFormalFullScopeAllowed,
+  isFormalForecastStartMonth,
+  resolveFormalGenerateAction,
+} from '../lib/forecast-formal-month.js';
 import { runDifySingleSkuForecast } from '../lib/forecast-dify-single.js';
 import { normalizeForecastExogenousInput } from '../lib/forecast-exogenous-input.js';
 import { isSalesForecastWorkflowEnabled } from '../integrations/dify.js';
@@ -534,10 +543,44 @@ salesForecastRoutes.post('/sales-forecasts/generate-baseline', requireMenu('data
     }
   }
 
+  let taskSkuCode = skuCode;
+  let taskProjectGroups = projectGroups.length ? projectGroups : undefined;
+
+  if (
+    !assertFormalFullScopeAllowed({
+      startMonth: effectiveStartMonth,
+      skuCode,
+      projectGroups: taskProjectGroups,
+    })
+  ) {
+    return c.json(
+      { message: '正式月度预测仅支持全平台全量商品；部分 SKU/项目组请用回测月或后续实验入口' },
+      400,
+    );
+  }
+
+  if (!targetVersionId && isFormalForecastStartMonth(effectiveStartMonth)) {
+    const decision = await resolveFormalGenerateAction(effectiveStartMonth);
+    if (decision.action === 'open_draft') {
+      const version = await getForecastVersionById(decision.versionId!);
+      if (!version) {
+        return c.json({ message: '开始月正式草稿不存在或已删除' }, 404);
+      }
+      return c.json({ async: false, action: 'open_existing', version });
+    }
+    if (decision.action === 'require_unpublish') {
+      return c.json({ message: decision.message, versionId: decision.versionId }, 409);
+    }
+    forceNewVersion = true;
+    existingVersionId = undefined;
+    taskSkuCode = undefined;
+    taskProjectGroups = undefined;
+  }
+
   const taskInput = {
     platform,
-    projectGroups: projectGroups.length ? projectGroups : undefined,
-    skuCode,
+    projectGroups: taskProjectGroups,
+    skuCode: taskSkuCode,
     versionName: versionName ?? autoVersionName,
     monthCount,
     startMonth: effectiveStartMonth,
@@ -1617,19 +1660,29 @@ salesForecastRoutes.post(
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
@@ -1807,6 +1860,94 @@ salesForecastRoutes.post(
   },
 );
 
+salesForecastRoutes.post(
+  '/sales-forecast-versions/:id/regenerate',
+  requireMenu('data.forecast'),
+  requireForecastWrite,
+  async (c) => {
+    const user = await getCurrentUser(c);
+    const versionId = c.req.param('id');
+    const version = await getForecastVersionById(versionId);
+    if (!version) return c.json({ message: '版本不存在' }, 404);
+    if (version.status !== 'draft') {
+      return c.json({ message: '仅草稿版本可重新全量预测' }, 400);
+    }
+    if (isForecastPipelineBusy(version.pipelineStatus)) {
+      return c.json({ message: '版本正在生成或影子落地中，请稍后再试' }, 409);
+    }
+    const startMonth = version.startMonth?.trim();
+    if (!startMonth) {
+      return c.json({ message: '草稿缺少开始月，无法重算' }, 400);
+    }
+    let effectiveAsOf: Date;
+    try {
+      effectiveAsOf = parseAndValidateForecastStartMonth(startMonth).asOf;
+    } catch {
+      effectiveAsOf = resolveForecastStartMonthAsOf(startMonth);
+    }
+    const withStats = await getForecastVersionWithStats(versionId);
+    const monthCount =
+      withStats?.stats.monthCount && withStats.stats.monthCount > 0
+        ? withStats.stats.monthCount
+        : FORECAST_HORIZON_MONTHS;
+
+    const taskInput = {
+      platform: 'ALL',
+      versionName: version.versionName,
+      monthCount,
+      startMonth,
+      today: effectiveAsOf,
+      createdBy: user.id,
+      existingVersionId: version.id,
+      forceNewVersion: false,
+      preserveCalibrations: true,
+      excludeAccessories: version.excludeAccessories !== false,
+    };
+
+    const run = await startTaskRun('forecast_baseline', user.id);
+    void runBaselineForecastTask(run.id, taskInput).catch((err) => {
+      console.error('[forecast] background regen task error:', err);
+    });
+
+    return c.json(
+      {
+        async: true,
+        taskRunId: run.id,
+        status: 'running',
+        versionId: version.id,
+        monthCount,
+      },
+      202,
+    );
+  },
+);
+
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
diff --git a/apps/web/src/components/ForecastCalibrationImportDialog.tsx b/apps/web/src/components/ForecastCalibrationImportDialog.tsx
index 2ef7502..f8cbb14 100644
--- a/apps/web/src/components/ForecastCalibrationImportDialog.tsx
+++ b/apps/web/src/components/ForecastCalibrationImportDialog.tsx
@@ -1,10 +1,7 @@
 import { useEffect, useRef, useState } from 'react';
 import { useMutation, useQueryClient } from '@tanstack/react-query';
-import {
-  api,
-  type ForecastCalibrationClearResult,
-  type ForecastCalibrationImportResult,
-} from '@/lib/api';
+import { api, type ForecastCalibrationImportResult } from '@/lib/api';
+import { useForecastCalibrationClear } from '@/lib/useForecastCalibrationClear';
 import { Button } from '@/components/ui/button';
 import { CalibrationImportByChannelHint } from '@/components/CalibrationImportByChannelHint';
 
@@ -37,8 +34,9 @@ export function ForecastCalibrationImportDialog({
   const qc = useQueryClient();
   const [csv, setCsv] = useState('');
   const [preview, setPreview] = useState<ForecastCalibrationImportResult | null>(null);
-  const [clearPreview, setClearPreview] = useState<ForecastCalibrationClearResult | null>(null);
+  const [clearSuccessCleared, setClearSuccessCleared] = useState<number | null>(null);
   const fileRef = useRef<HTMLInputElement>(null);
+  const { clearAll, clearing: clearingCalibration } = useForecastCalibrationClear(versionId);
 
   useEffect(() => {
     const dialog = dialogRef.current;
@@ -54,7 +52,7 @@ export function ForecastCalibrationImportDialog({
     if (!open) {
       setCsv('');
       setPreview(null);
-      setClearPreview(null);
+      setClearSuccessCleared(null);
     }
   }, [open]);
 
@@ -69,19 +67,7 @@ export function ForecastCalibrationImportDialog({
       api.commitForecastCalibrationImport(versionId, input),
     onSuccess: async (data) => {
       setPreview(data);
-      setClearPreview(null);
-      await qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
-      await qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
-      await qc.invalidateQueries({ queryKey: ['sales-forecast-sku-detail'] });
-      await qc.invalidateQueries({ queryKey: ['sales-forecast-horizon-row'] });
-    },
-  });
-
-  const clearCommitMutation = useMutation({
-    mutationFn: () => api.commitForecastCalibrationClear(versionId),
-    onSuccess: async (data) => {
-      setClearPreview(data);
-      setPreview(null);
+      setClearSuccessCleared(null);
       await qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
       await qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
       await qc.invalidateQueries({ queryKey: ['sales-forecast-sku-detail'] });
@@ -157,7 +143,7 @@ export function ForecastCalibrationImportDialog({
                 window.alert('请先上传 CSV 或粘贴内容');
                 return;
               }
-              setClearPreview(null);
+              setClearSuccessCleared(null);
               previewMutation.mutate(input);
             }}
           >
@@ -180,29 +166,18 @@ export function ForecastCalibrationImportDialog({
             variant="outline"
             size="sm"
             className="text-destructive hover:text-destructive"
-            disabled={clearCommitMutation.isPending || previewMutation.isPending}
+            disabled={clearingCalibration || previewMutation.isPending}
             onClick={async () => {
-              try {
-                const stat = await api.previewForecastCalibrationClear(versionId);
-                setClearPreview(stat);
-                setPreview(null);
-                previewMutation.reset();
-                commitMutation.reset();
-                if (stat.rowsWithManual === 0) {
-                  window.alert('当前草稿没有已写入的分平台校准，无需撤销。');
-                  return;
-                }
-                const ok = window.confirm(
-                  `将清空本草稿内 ${stat.rowsWithManual} 条分平台校准（manual_daily_avg 与备注），生效恢复为系统预测。\n\n此操作不可从本弹窗自动恢复，请确认。`,
-                );
-                if (!ok) return;
-                clearCommitMutation.mutate();
-              } catch (err) {
-                window.alert(err instanceof Error ? err.message : '统计失败');
+              setPreview(null);
+              previewMutation.reset();
+              commitMutation.reset();
+              const result = await clearAll();
+              if (result.committed && result.commit?.cleared != null) {
+                setClearSuccessCleared(result.commit.cleared);
               }
             }}
           >
-            {clearCommitMutation.isPending ? '撤销中…' : '撤销全部校准'}
+            {clearingCalibration ? '撤销中…' : '撤销全部校准'}
           </Button>
         </div>
 
@@ -244,23 +219,9 @@ export function ForecastCalibrationImportDialog({
           <p className="text-sm text-primary">已写入 {commitMutation.data.applied} 条校准。</p>
         )}
 
-        {clearPreview && clearPreview.rowsWithManual > 0 && !clearCommitMutation.isSuccess && (
-          <p className="text-sm text-text-sub">
-            当前草稿共有 {clearPreview.rowsWithManual} 条分平台校准可撤销（不含全平台行）。
-          </p>
-        )}
-
-        {clearCommitMutation.isSuccess && clearCommitMutation.data?.cleared != null && (
+        {clearSuccessCleared != null && (
           <p className="text-sm text-primary">
-            已撤销 {clearCommitMutation.data.cleared} 条校准，生效已恢复为系统预测。
-          </p>
-        )}
-
-        {clearCommitMutation.isError && (
-          <p className="text-sm text-destructive">
-            {clearCommitMutation.error instanceof Error
-              ? clearCommitMutation.error.message
-              : '撤销失败'}
+            已撤销 {clearSuccessCleared} 条校准，生效已恢复为系统预测。
           </p>
         )}
       </div>
diff --git a/apps/web/src/components/ForecastHorizonPanel.tsx b/apps/web/src/components/ForecastHorizonPanel.tsx
index 5b44880..c87d798 100644
--- a/apps/web/src/components/ForecastHorizonPanel.tsx
+++ b/apps/web/src/components/ForecastHorizonPanel.tsx
@@ -27,6 +27,8 @@ import type { ForecastHorizonRow } from '@/components/ForecastSkuDetailDrawer';
 import { useProductScope } from '@/lib/product-scope';
 import { FORECAST_EMPTY_EXCLUDED } from '@/lib/product-scope-copy';
 import { ForecastCalibrationImportDialog } from '@/components/ForecastCalibrationImportDialog';
+import { hasCalibrationClearScope } from '@/lib/forecast-calibration-clear';
+import { useForecastCalibrationClear } from '@/lib/useForecastCalibrationClear';
 
 export type ForecastHorizonViewMode = 'wide' | 'detail';
 
@@ -144,6 +146,9 @@ export function ForecastHorizonPanel({
   const [pageSizeState, setPageSizeState] = useState(pageSize);
   const [exporting, setExporting] = useState<'wide' | 'detail' | 'calibration' | null>(null);
   const [importOpen, setImportOpen] = useState(initialCalibrationImportOpen);
+  const { clearAll, clearFiltered, clearing: clearingCalibration } = useForecastCalibrationClear(
+    filters.versionId ?? '',
+  );
 
   useEffect(() => {
     if (initialCalibrationImportOpen) setImportOpen(true);
@@ -315,6 +320,7 @@ export function ForecastHorizonPanel({
   );
   const canExport = Boolean(filters.versionId) && (horizon?.total ?? 0) > 0;
   const showCalibrationActions = Boolean(filters.versionId) && (showCalibrationExport || calibrationImportEnabled);
+  const scopedClearReady = hasCalibrationClearScope(filters);
 
   return (
     <div className="space-y-4">
@@ -381,9 +387,34 @@ export function ForecastHorizonPanel({
                   </Button>
                 ) : null}
                 {calibrationImportEnabled ? (
-                  <Button size="sm" variant="default" onClick={() => setImportOpen(true)}>
-                    导入校准
-                  </Button>
+                  <>
+                    <Button size="sm" variant="default" onClick={() => setImportOpen(true)}>
+                      导入校准
+                    </Button>
+                    <Button
+                      size="sm"
+                      variant="outline"
+                      className="text-destructive hover:text-destructive"
+                      disabled={clearingCalibration || exporting != null}
+                      onClick={() => void clearAll()}
+                    >
+                      {clearingCalibration ? '清除中…' : '清除全部校准'}
+                    </Button>
+                    <Button
+                      size="sm"
+                      variant="outline"
+                      className="text-destructive hover:text-destructive"
+                      disabled={!scopedClearReady || clearingCalibration || exporting != null}
+                      title={
+                        scopedClearReady
+                          ? '仅清除当前查询筛选命中的分平台校准'
+                          : '请先设置 SKU / 平台 / 区域 / 项目组或分层筛选'
+                      }
+                      onClick={() => void clearFiltered(filters)}
+                    >
+                      清除筛选内校准
+                    </Button>
+                  </>
                 ) : null}
               </div>
             </>
diff --git a/apps/web/src/lib/api.ts b/apps/web/src/lib/api.ts
index ca2dbcd..7254837 100644
--- a/apps/web/src/lib/api.ts
+++ b/apps/web/src/lib/api.ts
@@ -1127,6 +1127,14 @@ export type ForecastVersionStats = {
 
 export type ForecastPipelineStatus = 'generating' | 'landing' | 'ready' | 'failed';
 
+export type ForecastRegenSummary = {
+  updated: number;
+  inserted: number;
+  keptCalibratedStale: number;
+  deletedStale: number;
+  largeCalibrationGapSamples: number;
+};
+
 export type ForecastVersionListItem = {
   id: string;
   versionNo: string;
@@ -1190,6 +1198,15 @@ export type ForecastCalibrationImportResult = {
   applied?: number;
 };
 
+export type ForecastCalibrationClearFilters = {
+  skuCode?: string;
+  platforms?: string[];
+  salesRegions?: string[];
+  projectGroups?: string[];
+  profileSegment?: string;
+  monthLabels?: string[];
+};
+
 export type ForecastCalibrationClearResult = {
   versionId: string;
   rowsWithManual: number;
@@ -4602,6 +4619,18 @@ export const api = {
           maxForecastRows: number;
           platformCount?: number;
         }
+      | {
+          async: false;
+          action: 'open_existing';
+          version: {
+            id: string;
+            versionNo: string;
+            versionName: string;
+            station?: string | null;
+            status: string;
+            startMonth?: string | null;
+          };
+        }
       | {
           async: false;
           version: {
@@ -4610,6 +4639,7 @@ export const api = {
             versionName: string;
             station?: string | null;
             status: string;
+            startMonth?: string | null;
           };
           forecastRows: number;
           reviewRows: number;
@@ -4644,6 +4674,7 @@ export const api = {
           skipped: number;
           byTier: { core: number; mid: number; tail: number };
         };
+        regenSummary?: ForecastRegenSummary;
       } | null;
     }>(`/api/sales-forecasts/generate-baseline/tasks/${encodeURIComponent(taskRunId)}`),
   runDifySingleSkuForecast: (body: {
@@ -5121,15 +5152,21 @@ export const api = {
     if (!res.ok) throw new Error(payload.message ?? '导入失败');
     return payload as ForecastCalibrationImportResult & { applied?: number };
   },
-  previewForecastCalibrationClear: (versionId: string) =>
+  previewForecastCalibrationClear: (
+    versionId: string,
+    filters?: ForecastCalibrationClearFilters,
+  ) =>
     request<ForecastCalibrationClearResult>(
       `/api/sales-forecast-versions/${versionId}/calibration-clear/preview`,
-      { method: 'POST', body: JSON.stringify({}) },
+      { method: 'POST', body: JSON.stringify(filters ?? {}) },
     ),
-  commitForecastCalibrationClear: (versionId: string) =>
+  commitForecastCalibrationClear: (
+    versionId: string,
+    filters?: ForecastCalibrationClearFilters,
+  ) =>
     request<ForecastCalibrationClearResult>(
       `/api/sales-forecast-versions/${versionId}/calibration-clear/commit`,
-      { method: 'POST', body: JSON.stringify({}) },
+      { method: 'POST', body: JSON.stringify(filters ?? {}) },
     ),
   resetAllSalesForecastData: () =>
     request<{
@@ -5280,6 +5317,22 @@ export const api = {
     }
     return res.json() as Promise<{ version: unknown; issues: unknown[] }>;
   },
+  unpublishSalesForecastVersion: (id: string) =>
+    request<{ version: unknown }>(`/api/sales-forecast-versions/${id}/unpublish`, {
+      method: 'POST',
+      body: '{}',
+    }),
+  regenerateSalesForecastVersion: (id: string) =>
+    request<{
+      async: true;
+      taskRunId: string;
+      status: 'running';
+      versionId: string;
+      monthCount: number;
+    }>(`/api/sales-forecast-versions/${id}/regenerate`, {
+      method: 'POST',
+      body: '{}',
+    }),
   mergeSalesForecastVersionToPublished: (id: string, body?: { guardOverrideReason?: string }) =>
     request<{
       mode: 'merged' | 'published';
diff --git a/apps/web/src/lib/forecast-calibration-clear.ts b/apps/web/src/lib/forecast-calibration-clear.ts
new file mode 100644
index 0000000..aeb676b
--- /dev/null
+++ b/apps/web/src/lib/forecast-calibration-clear.ts
@@ -0,0 +1,114 @@
+import type { QueryClient } from '@tanstack/react-query';
+import {
+  api,
+  type ForecastCalibrationClearFilters,
+  type ForecastCalibrationClearResult,
+} from '@/lib/api';
+import { resolveHorizonPlatformScope } from '@/lib/forecast-horizon-meta';
+
+export type ForecastHorizonCalibrationQuery = {
+  skuCode?: string;
+  platform?: string;
+  platforms?: string[];
+  channelView?: 'merged' | 'by_channel';
+  projectGroups?: string[];
+  profileSegment?: string;
+  pendingCalibration?: boolean;
+  salesRegion?: string;
+  salesRegions?: string[];
+};
+
+export function horizonFiltersToCalibrationClear(
+  filters: ForecastHorizonCalibrationQuery,
+): ForecastCalibrationClearFilters | undefined {
+  const out: ForecastCalibrationClearFilters = {};
+
+  const skuCode = filters.skuCode?.trim();
+  if (skuCode) out.skuCode = skuCode;
+
+  if (filters.channelView === 'by_channel' && filters.platforms?.length) {
+    out.platforms = [...filters.platforms];
+  } else if (filters.platform?.trim()) {
+    const scope = resolveHorizonPlatformScope(filters.platform);
+    if (scope) out.platforms = [scope];
+  }
+
+  const salesRegions = filters.salesRegions?.length
+    ? filters.salesRegions
+    : filters.salesRegion?.trim()
+      ? [filters.salesRegion.trim()]
+      : undefined;
+  if (salesRegions?.length) out.salesRegions = salesRegions;
+
+  if (filters.projectGroups?.length) out.projectGroups = [...filters.projectGroups];
+
+  if (filters.pendingCalibration) {
+    out.profileSegment = 'T99';
+  } else {
+    const profileSegment = filters.profileSegment?.trim();
+    if (profileSegment) out.profileSegment = profileSegment;
+  }
+
+  return Object.keys(out).length > 0 ? out : undefined;
+}
+
+export function hasCalibrationClearScope(filters: ForecastHorizonCalibrationQuery): boolean {
+  return horizonFiltersToCalibrationClear(filters) != null;
+}
+
+function describeCalibrationClearScope(filters?: ForecastCalibrationClearFilters): string {
+  if (!filters) return '本草稿内全部分平台行';
+  const parts: string[] = [];
+  if (filters.skuCode) parts.push(`SKU「${filters.skuCode}」`);
+  if (filters.platforms?.length) parts.push(`平台 ${filters.platforms.join('、')}`);
+  if (filters.salesRegions?.length) parts.push(`区域 ${filters.salesRegions.join('、')}`);
+  if (filters.projectGroups?.length) parts.push(`项目组 ${filters.projectGroups.join('、')}`);
+  if (filters.profileSegment) parts.push(`分层 ${filters.profileSegment}`);
+  if (filters.monthLabels?.length) parts.push(`月份 ${filters.monthLabels.join('、')}`);
+  return parts.length ? parts.join('、') : '当前筛选';
+}
+
+export async function invalidateForecastCalibrationQueries(
+  qc: QueryClient,
+  versionId: string,
+): Promise<void> {
+  await qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
+  await qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
+  await qc.invalidateQueries({ queryKey: ['sales-forecast-sku-detail'] });
+  await qc.invalidateQueries({ queryKey: ['sales-forecast-horizon-row'] });
+}
+
+export type CalibrationClearRunResult = {
+  committed: boolean;
+  preview?: ForecastCalibrationClearResult;
+  commit?: ForecastCalibrationClearResult;
+};
+
+export async function runForecastCalibrationClear(
+  versionId: string,
+  input: {
+    filters?: ForecastCalibrationClearFilters;
+    scope: 'all' | 'filtered';
+  },
+  qc: QueryClient,
+): Promise<CalibrationClearRunResult> {
+  const stat = await api.previewForecastCalibrationClear(versionId, input.filters);
+  if (stat.rowsWithManual === 0) {
+    window.alert(
+      input.scope === 'all'
+        ? '当前草稿没有已写入的分平台校准，无需清除。'
+        : '当前筛选条件下没有可清除的分平台校准。',
+    );
+    return { committed: false, preview: stat };
+  }
+
+  const scopeText = describeCalibrationClearScope(input.filters);
+  const ok = window.confirm(
+    `将清空${scopeText}内 ${stat.rowsWithManual} 条分平台校准（manual_daily_avg 与备注），生效恢复为系统预测。\n\n此操作不可自动恢复，请确认。`,
+  );
+  if (!ok) return { committed: false, preview: stat };
+
+  const commit = await api.commitForecastCalibrationClear(versionId, input.filters);
+  await invalidateForecastCalibrationQueries(qc, versionId);
+  return { committed: true, preview: stat, commit };
+}
\ No newline at end of file
diff --git a/apps/web/src/lib/forecast-methodology.ts b/apps/web/src/lib/forecast-methodology.ts
index 01ef082..5512d4f 100644
--- a/apps/web/src/lib/forecast-methodology.ts
+++ b/apps/web/src/lib/forecast-methodology.ts
@@ -32,10 +32,10 @@ export const FORECAST_METHODOLOGY_SECTIONS: ForecastMethodologySection[] = [
       rows: [
         ['销售历史', '数据预测 → 销售历史', '日表 / SKU 月表', 'sales-history-import'],
         ['品类系数', '预测策略 → 品类趋势系数', '季节 × 趋势系数', 'forecast-collaboration'],
-        ['预测生成', '销量预测 → 生成预测', '草稿版本 + 逐月 forecast_daily_avg', 'forecast-collaboration'],
-        ['复核发布', '销量预测 → 复核与发布', '矩阵核对 + 发布', 'forecast-horizon'],
+        ['预测生成', '销量预测 → 生成预测', '正式月单月单版全量草稿；回测月可多份试算', 'forecast-collaboration / forecast-formal-month'],
+        ['复核发布', '销量预测 → 复核与发布', '矩阵核对、清校准、撤回/发布', 'forecast-horizon / forecast-regen-preserve'],
         ['查询复盘', '销量预测 → 查询复盘', '历史/未来/准确率', 'forecast-horizon / forecast-accuracy'],
-        ['补货消费', '补货建议 / 库存健康', '按日取预测日均', 'forecast-demand + replenishment'],
+        ['备货消费', '备货建议 / 库存健康', '按日取预测日均', 'forecast-demand + replenishment'],
       ],
     },
     items: [
@@ -413,7 +413,7 @@ export const FORECAST_METHODOLOGY_SECTIONS: ForecastMethodologySection[] = [
     title: '八、预测输出字段（持久化与页面）',
     tables: [
       t('sales_forecast_monthly 主字段', ['字段', '中文名', '含义', '公式 / 来源', '抽屉 / 矩阵列'], [
-        ['forecast_daily_avg', '系统预测日均', '算法生成，重新生成会更新', 'v2 公式输出', '抽屉「系统」列、明细'],
+        ['forecast_daily_avg', '系统预测日均', '算法生成；「重新全量预测」仅更新本列', 'v2 公式输出；不覆盖 manual', '抽屉「系统」列、明细'],
         ['manual_daily_avg', '校准日均', '运营手工覆盖（可空）', 'PUT /sales-forecasts/:id', '抽屉可编辑（仅草稿）'],
         ['生效日均', 'effective', '下游消费口径', 'manual ?? forecast', '矩阵主数字、补货'],
         ['baseline_daily_avg', '混合基线', '未乘品类系数前的水平', 'w_near×near + w_yoy×structural', '未来明细'],
@@ -454,7 +454,9 @@ export const FORECAST_METHODOLOGY_SECTIONS: ForecastMethodologySection[] = [
   },
   {
     title: '十、补货与下游消费',
-    paragraphs: ['仅「已发布」版本的预测参与补货；按 SKU × 站点 × 平台读取逐月 forecast_daily_avg。'],
+    paragraphs: [
+      '仅「已发布」正式月度版本的预测参与补货（每个开始月原则上单一已发布全量版）；回测草稿不参与消费。按 SKU × 站点 × 平台读取逐月 forecast_daily_avg。',
+    ],
     tables: [
       t('消费规则', ['函数 / 场景', '计算方式', '示例'], [
         [
@@ -554,12 +556,24 @@ export const FORECAST_METHODOLOGY_SECTIONS: ForecastMethodologySection[] = [
     ],
   },
   {
-    title: '十六、推荐操作流程',
+    title: '十六、正式月度版本运营（单月单版）',
+    paragraphs: [
+      '正式开始月（start_month ≥ 当月）：每个自然开始月仅维护一版全平台全量商品草稿或已发布正式版；正式入口不再按 SKU/项目组局部合入已发布版。',
+    ],
+    items: [
+      '生成：正式月再次「生成草稿」→ 若已有草稿则 open_existing 打开同一 versionId，不重复建版；若已 published 须先 unpublish 撤回为草稿。',
+      '重新全量预测（regen）：仅重写 forecast_daily_avg 等系统字段，保留 manual_daily_avg（运营校准）。',
+      '发布前清校准：仅 draft；矩阵「清校准」无筛选=整版叶子行，有筛选=按项目组/平台/区域/SKU/绝对月/分层批量清空校准。',
+      '回测月（start_month < 当月）：可多份并存，供 walk-forward 准确率复盘；禁止 publish；不占正式月名额；不参与 replenishment 消费。',
+    ],
+  },
+  {
+    title: '十七、推荐操作流程',
     items: [
-      '① 销量历史导入 → ② 预测策略查看品类系数（可选刷新）→ ③ 生成预测',
-      '④ 复核与发布：未来/历史矩阵对照 → 点击 SKU 看逐月因子 → 版本管理发布',
-      '⑤ 查询复盘：准确率回测（可选）',
-      '需干净重算：页头「清空预测数据」后重新生成；无 horizon_factors 的旧草稿需重新生成才有 v2 明细。',
+      '① 销量历史导入 → ② 预测策略查看品类系数（可选刷新）→ ③ 正式月开始月生成/打开全量草稿',
+      '④ 复核：矩阵对照 → 可选导入校准 → 发布前按需清校准 → 撤回/发布',
+      '⑤ 销量更新后草稿详情「重新全量预测」（保留校准）→ ⑥ 发布；⑦ 查询复盘（回测月开始月，可选）',
+      '实验/局部试算：选早于当月的回测开始月 + SKU/项目组过滤。无 horizon_factors 的旧草稿需重新生成才有 v2 明细。',
     ],
   },
 ];
diff --git a/apps/web/src/lib/useForecastCalibrationClear.ts b/apps/web/src/lib/useForecastCalibrationClear.ts
new file mode 100644
index 0000000..475cef0
--- /dev/null
+++ b/apps/web/src/lib/useForecastCalibrationClear.ts
@@ -0,0 +1,47 @@
+import { useState } from 'react';
+import { useQueryClient } from '@tanstack/react-query';
+import {
+  horizonFiltersToCalibrationClear,
+  runForecastCalibrationClear,
+  type ForecastHorizonCalibrationQuery,
+} from '@/lib/forecast-calibration-clear';
+
+export function useForecastCalibrationClear(versionId: string) {
+  const qc = useQueryClient();
+  const [clearing, setClearing] = useState(false);
+
+  const clearAll = async () => {
+    setClearing(true);
+    try {
+      return await runForecastCalibrationClear(versionId, { scope: 'all' }, qc);
+    } catch (err) {
+      window.alert(err instanceof Error ? err.message : '清除失败');
+      return { committed: false };
+    } finally {
+      setClearing(false);
+    }
+  };
+
+  const clearFiltered = async (filters: ForecastHorizonCalibrationQuery) => {
+    setClearing(true);
+    try {
+      const scoped = horizonFiltersToCalibrationClear(filters);
+      if (!scoped) {
+        window.alert('当前未设置筛选条件。请使用「清除本版全部校准」，或先查询后再按筛选清除。');
+        return { committed: false };
+      }
+      return await runForecastCalibrationClear(
+        versionId,
+        { scope: 'filtered', filters: scoped },
+        qc,
+      );
+    } catch (err) {
+      window.alert(err instanceof Error ? err.message : '清除失败');
+      return { committed: false };
+    } finally {
+      setClearing(false);
+    }
+  };
+
+  return { clearAll, clearFiltered, clearing };
+}
\ No newline at end of file
diff --git a/apps/web/src/pages/HelpCenterPage.tsx b/apps/web/src/pages/HelpCenterPage.tsx
index 433d6d7..c9604c2 100644
--- a/apps/web/src/pages/HelpCenterPage.tsx
+++ b/apps/web/src/pages/HelpCenterPage.tsx
@@ -15,7 +15,7 @@ const SECTIONS: HelpSection[] = [
     body: (
       <>
         <p>
-          本平台面向<strong>跨境家具供应链</strong>，覆盖商品主数据、多仓库存、安全库存与补货预测、PMC 下单计划、FOB 分账及本地 AI 助手。
+          本平台面向<strong>跨境家具供应链</strong>，覆盖商品主数据、多仓库存、安全库存与备货预测、PMC 下单计划、FOB 分账及本地 AI 助手。
           本地开发完成后可通过 ZIP 导入飞书妙搭运行。
         </p>
         <p className="mt-2 text-text-sub">
@@ -50,8 +50,10 @@ const SECTIONS: HelpSection[] = [
           ：手工维护或点击「本地计算」生成 ROP/EOQ。
         </li>
         <li>
-          手动触发补货预测（需 CRON 权限）：<code className="rounded bg-muted px-1">POST /api/tasks/replenishment-forecast</code>，随后在{' '}
-          <Link to="/pmc/suggestions" className="text-primary hover:underline">补货建议</Link> 导出清单，在迅捷 ERP 下单。
+          在{' '}
+          <Link to="/inventory/alerts" className="text-primary hover:underline">库存概览</Link>
+          勾选 SKU 后批量加入备货，再到{' '}
+          <Link to="/pmc/suggestions" className="text-primary hover:underline">备货建议</Link> 导出清单，在迅捷 ERP 下单。
         </li>
         <li>
           <Link to="/procurement/follow-up" className="text-primary hover:underline">采购跟单</Link>
@@ -84,7 +86,7 @@ const SECTIONS: HelpSection[] = [
             </tr>
             <tr className="border-b border-border/60">
               <td className="p-2">PMC 计划员</td>
-              <td className="p-2 text-text-sub">补货建议、PMC 计划、各页导入</td>
+              <td className="p-2 text-text-sub">备货建议、PMC 计划、各页导入</td>
             </tr>
             <tr className="border-b border-border/60">
               <td className="p-2">仓库员</td>
@@ -125,7 +127,7 @@ const SECTIONS: HelpSection[] = [
     title: '5. 补货亮灯机制',
     body: (
       <>
-        <p>每个 SKU 可设置补货亮灯，控制自动补货建议是否生成：</p>
+        <p>每个 SKU 可设置备货亮灯，影响库存概览里的建议备货。备货清单不再每日自动生成，需在库存概览勾选后加入。</p>
         <table className="mt-3 w-full text-sm">
           <thead>
             <tr className="border-b border-border text-left text-text-sub">
@@ -138,17 +140,17 @@ const SECTIONS: HelpSection[] = [
             <tr className="border-b border-border/60">
               <td className="p-2"><span className="inline-block h-2.5 w-2.5 rounded-full bg-red-500" /> 红灯</td>
               <td className="p-2">必补 SKU</td>
-              <td className="p-2 text-text-sub">有效库存低于 ROP 时必须生成补货建议</td>
+              <td className="p-2 text-text-sub">有效库存低于 ROP 时，库存概览计入建议备货</td>
             </tr>
             <tr className="border-b border-border/60">
               <td className="p-2"><span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400" /> 黄灯</td>
               <td className="p-2">联动 SKU</td>
-              <td className="p-2 text-text-sub">仅当同 SPU 下有红灯 SKU 也需补货时才建议补货（如沙发不同颜色）</td>
+              <td className="p-2 text-text-sub">仅当同 SPU 下有红灯 SKU 也需备货时才建议备货（如沙发不同颜色）</td>
             </tr>
             <tr>
               <td className="p-2"><span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" /> 绿灯</td>
               <td className="p-2">不补 SKU</td>
-              <td className="p-2 text-text-sub">不参与自动补货建议（仍可记录缺货预警）</td>
+              <td className="p-2 text-text-sub">不计入建议备货（仍可记录缺货预警）</td>
             </tr>
           </tbody>
         </table>
@@ -176,7 +178,7 @@ const SECTIONS: HelpSection[] = [
           <strong>缺货预警</strong>：每日任务检测（或手动触发 <code className="rounded bg-muted px-1">POST /api/tasks/stock-alert</code>），支持飞书群推送（需配置环境变量）。
         </li>
         <li>
-          <strong>补货建议</strong>：采纳后按商家合并到 PMC 草稿计划（网络需求，出货时在发运单定目的仓）。
+          <strong>备货建议</strong>：只从库存概览加入，不随每日任务自动生成。导出后可在迅捷下单。
         </li>
       </ul>
     ),
@@ -241,7 +243,20 @@ const SECTIONS: HelpSection[] = [
           PMC 在{' '}
           <Link to="/data/forecast" className="text-primary hover:underline">销售预测</Link>
           生成<strong>草稿版本</strong>后，运营可在「复核与发布 → 复核数据矩阵」中确认或调整预测；发布后补货与需求计划读取<strong>已发布版本</strong>。
+          每个正式开始月（当月及未来）原则上<strong>仅保留一版已发布正式预测</strong>（全平台全量）；列表再次「生成预测」时，若该月已有草稿会直接打开，不会重复建版。若需调整已发布版，须先「撤回为草稿」，再校准或「重新全量预测」后重新发布。
+          开始月早于当月的<strong>回测草稿</strong>仅供准确率复盘，不可发布，<strong>不占用正式月名额</strong>，不参与备货/补货消费。
         </p>
+        <h3 className="mt-4 font-medium text-text-main">正式月度运营要点</h3>
+        <ul className="mt-2 list-disc space-y-1 pl-5 text-text-sub">
+          <li>
+            <strong>重新全量预测</strong>（草稿详情）：按最新销量重算系统日均（<code className="rounded bg-muted px-1">forecast_daily_avg</code>
+            ），<strong>不覆盖</strong>已导入或手填的校准日均。
+          </li>
+          <li>
+            <strong>清校准</strong>（发布前，仅草稿）：复核矩阵主工具栏可清空校准；无筛选=整版清空，带项目组/平台/区域/SKU/绝对月/分层筛选=仅清空匹配行。
+          </li>
+          <li>正式月不支持按项目组或 SKU 局部生成；局部试算请选早于当月的回测开始月。</li>
+        </ul>
         <h3 className="mt-4 font-medium text-text-main">推荐协作流程</h3>
         <ol className="mt-2 list-decimal space-y-2 pl-5 text-text-sub">
           <li>PMC：版本列表 →「生成预测」，得到草稿（如 DRAFT-…）。</li>
@@ -330,8 +345,8 @@ const SECTIONS: HelpSection[] = [
           <dd className="mt-1 text-text-sub">按 F12 查看控制台报错；Docker 模式改代码后需 <code className="rounded bg-muted px-1">pnpm docker:up</code> 重新构建，并 Ctrl+F5 强刷。</dd>
         </div>
         <div>
-          <dt className="font-medium text-text-main">补货建议为空？</dt>
-          <dd className="mt-1 text-text-sub">确认已有销售历史与安全库存；检查 SKU 是否为绿灯；黄灯需同 SPU 红灯 SKU 低于 ROP。</dd>
+          <dt className="font-medium text-text-main">备货建议为空？</dt>
+          <dd className="mt-1 text-text-sub">每日任务不再写入备货清单。请到库存概览勾选 SKU，批量加入备货。</dd>
         </div>
         <div>
           <dt className="font-medium text-text-main">菜单看不到某功能？</dt>
diff --git a/apps/web/src/pages/SalesForecastListPage.tsx b/apps/web/src/pages/SalesForecastListPage.tsx
index e7de4da..cc930b4 100644
--- a/apps/web/src/pages/SalesForecastListPage.tsx
+++ b/apps/web/src/pages/SalesForecastListPage.tsx
@@ -94,6 +94,13 @@ export function SalesForecastListPage() {
   const [generationSummary, setGenerationSummary] = useState<string | null>(null);
   const [excludeAccessories, setExcludeAccessories] = useState(true);
   const isBacktestStartMonth = generationStartMonth < formatForecastStartMonth();
+  const isFormalStartMonth = !isBacktestStartMonth;
+
+  useEffect(() => {
+    if (!isFormalStartMonth) return;
+    setGenerationProjectGroups([]);
+    setGenerationSkuCode('');
+  }, [isFormalStartMonth, generationStartMonth]);
   const generationSkuCodes = useMemo(
     () => splitGenerationSkuCodes(generationSkuCode),
     [generationSkuCode],
@@ -208,8 +215,11 @@ export function SalesForecastListPage() {
     mutationFn: async () => {
       setBaselineProgress(null);
       const initial = await api.generateSalesForecastBaseline({
-        projectGroups: generationProjectGroups.length ? generationProjectGroups : undefined,
-        skuCode: generationSkuCode.trim() || undefined,
+        projectGroups:
+          isBacktestStartMonth && generationProjectGroups.length
+            ? generationProjectGroups
+            : undefined,
+        skuCode: isBacktestStartMonth && generationSkuCode.trim() ? generationSkuCode.trim() : undefined,
         monthCount: FORECAST_HORIZON_MONTHS,
         startMonth: generationStartMonth,
         excludeAccessories,
@@ -258,6 +268,19 @@ export function SalesForecastListPage() {
     },
     onSuccess: async (data) => {
       setBaselineProgress(null);
+      if ('action' in data && data.action === 'open_existing') {
+        setGenerationSummary(`已打开 ${generationStartMonth} 正式月现有草稿（未重复生成）`);
+        await Promise.all([
+          qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] }),
+          qc.invalidateQueries({ queryKey: ['sales-forecast-version'] }),
+        ]);
+        navigate(
+          `/data/forecast/${data.version.id}${buildForecastVersionDetailSearch({
+            view: 'review',
+          })}`,
+        );
+        return;
+      }
       const rowInfo = `${data.forecastRows.toLocaleString()} 行预测`;
       const platformInfo = data.platformsGenerated?.length
         ? `（${data.platformsGenerated.length} 个平台）`
@@ -394,12 +417,15 @@ export function SalesForecastListPage() {
                 <summary className="cursor-pointer font-medium text-text-main">操作流程与生成规则（可选阅读）</summary>
                 <div className="mt-2 space-y-2 leading-relaxed">
                   <p>
-                    每次「生成草稿」均新建独立版本快照（含只填 SKU 的试算），可并列对比不同范围；复核满意后，全量/项目组稿可「发布」，指定
-                    SKU 试算稿可「合入当前生效预测」。补货请优先发布「全平台 · 全量 SKU」草稿。同 SKU 多发布稿时取
-                    <span className="text-text-main">最新发布时间</span>
-                    ；SKU 可一次填多个（逗号或空格分隔）。开始月早于当月的回测草稿仅供准确率复盘，不可发布或合入补货。
+                    <span className="text-text-main">正式月度（当月及未来）</span>
+                    ：每个开始月仅维护一版全平台全量草稿或已发布正式版。再次点「生成草稿」时，若该月已有草稿将直接打开；若已发布须先在版本详情「撤回为草稿」。详情「重新全量预测」只刷新系统预测日均，保留运营校准；发布前可在复核矩阵「清校准」整版清空，或按筛选批量清校准。
+                  </p>
+                  <p>
+                    <span className="text-text-main">回测月（开始月早于当月）</span>
+                    ：可多份试算草稿（可选项目组/SKU 过滤，逗号或空格分隔多 SKU），仅供准确率复盘；不可发布、
+                    <span className="text-text-main">不占用正式月名额</span>，不参与备货/补货消费。
                   </p>
-                  <p>V4.1 全平台按平台写入。明细默认看合计，需要各平台分行时切换「分平台」。项目组可多选；不选为全部。</p>
+                  <p>V4.1 全平台按平台写入。明细默认看合计，需要各平台分行时切换「分平台」。回测月项目组可多选，不选为全部。</p>
                   <ul className="list-disc space-y-1 pl-5">
                     <li>
                       <span className="text-text-main">有预测行</span>：准入通过并写入明细。
@@ -418,22 +444,33 @@ export function SalesForecastListPage() {
               </details>
               <div className="flex flex-wrap items-end gap-2">
                 <label className="w-56 shrink-0 space-y-1 text-sm">
-                  <span className="text-text-sub">项目组（可多选，不选为全部）</span>
-                  <ProjectGroupSearchSelect
-                    value={generationProjectGroups}
-                    onChange={(next) => {
-                      setGenerationProjectGroups(next);
-                      generateBaseline.reset();
-                    }}
-                    placeholder="搜索项目组…"
-                  />
+                  <span className="text-text-sub">
+                    项目组（可多选，不选为全部）
+                    {isFormalStartMonth ? ' · 正式月不可用' : ''}
+                  </span>
+                  <div className={isFormalStartMonth ? 'pointer-events-none opacity-50' : undefined}>
+                    <ProjectGroupSearchSelect
+                      value={generationProjectGroups}
+                      onChange={(next) => {
+                        setGenerationProjectGroups(next);
+                        generateBaseline.reset();
+                      }}
+                      placeholder={isFormalStartMonth ? '正式月仅全量' : '搜索项目组…'}
+                    />
+                  </div>
                 </label>
                 <label className="w-72 shrink-0 space-y-1 text-sm">
-                  <span className="text-text-sub">SKU（可选，可多个）</span>
+                  <span className="text-text-sub">
+                    SKU（可选，可多个）
+                    {isFormalStartMonth ? ' · 正式月不可用' : ''}
+                  </span>
                   <Input
-                    placeholder="多个用逗号或空格分隔"
+                    placeholder={
+                      isFormalStartMonth ? '正式月请全量生成' : '多个用逗号或空格分隔'
+                    }
                     className="h-9 w-full"
                     value={generationSkuCode}
+                    disabled={isFormalStartMonth}
                     onChange={(e) => {
                       setGenerationSkuCode(e.target.value);
                       generateBaseline.reset();
@@ -489,6 +526,11 @@ export function SalesForecastListPage() {
               {isBacktestStartMonth && (
                 <p className="text-xs text-text-sub">训练数据截止至开始月之前（严格回测）</p>
               )}
+              {isFormalStartMonth && (
+                <p className="text-xs text-text-sub">
+                  正式月（当月及未来）每月一版全量：仅支持全平台全量生成；已有草稿将直接打开，已发布需先撤回为草稿再改。回测月不占正式月名额且不可进补货。
+                </p>
+              )}
               {baselineProgress && <p className="text-sm text-text-sub">{baselineProgress}</p>}
               {generationSummary && !generateBaseline.isPending && (
                 <p className="text-sm text-primary">{generationSummary}</p>
diff --git a/apps/web/src/pages/SalesForecastVersionDetailPage.tsx b/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
index 8688c19..7c67433 100644
--- a/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
+++ b/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
@@ -14,8 +14,15 @@ import {
   isForecastPipelineBusy,
 } from '@/components/ForecastVersionStatusBadge';
 import { formatForecastStartMonth, resolveHorizonPlatformScope } from '@/lib/forecast-horizon-meta';
-import { formatForecastVersionTitle, mutationErrorMessage, buildForecastVersionDetailSearch, resolveForecastExplorerPlatform } from '@/lib/forecast-version-utils';
+import {
+  formatForecastVersionTitle,
+  isTransientGatewayError,
+  mutationErrorMessage,
+  resolveForecastExplorerPlatform,
+  sleep,
+} from '@/lib/forecast-version-utils';
 import { formatTierDisplayLabel } from '@/lib/forecast-labels';
+import type { ForecastRegenSummary } from '@/lib/api';
 
 type DetailView = 'data' | 'review' | 'accuracy';
 type AccuracyListTab = 'detail' | 'miss';
@@ -27,17 +34,6 @@ const VIEW_LABEL: Record<DetailView, string> = {
 };
 
 const LIST_PAGE_SIZE = 20;
-const SKU_SCOPE_DRAFT_MAX = 50;
-
-function isSkuScopeDraft(version: {
-  versionName?: string | null;
-  stats?: { skuCount?: number };
-}): boolean {
-  const name = version.versionName ?? '';
-  if (/(^|·\s*)(单\s*)?SKU\s/.test(name) || name.includes('单 SKU ')) return true;
-  const skuCount = version.stats?.skuCount ?? 0;
-  return skuCount > 0 && skuCount <= SKU_SCOPE_DRAFT_MAX;
-}
 
 function isViewAllowed(view: DetailView, status: string): boolean {
   if (view === 'data') return true;
@@ -62,7 +58,25 @@ export function SalesForecastVersionDetailPage() {
   const [listPageSize, setListPageSize] = useState(LIST_PAGE_SIZE);
   const [guardIssues, setGuardIssues] = useState<Array<{ level: string; code: string; message: string }>>([]);
   const [guardReason, setGuardReason] = useState('');
-  const [publishAction, setPublishAction] = useState<'publish' | 'merge' | null>(null);
+  const [publishAction, setPublishAction] = useState(false);
+  const [regenSummaryMessage, setRegenSummaryMessage] = useState<string | null>(null);
+
+  function formatRegenSummaryMessage(summary: ForecastRegenSummary): string {
+    return [
+      '重算完成（已保留校准值）',
+      `更新 ${summary.updated.toLocaleString()} 行`,
+      `新增 ${summary.inserted.toLocaleString()} 行`,
+      summary.keptCalibratedStale > 0
+        ? `保留已校准但未覆盖 ${summary.keptCalibratedStale.toLocaleString()} 行`
+        : null,
+      summary.deletedStale > 0 ? `清理过期行 ${summary.deletedStale.toLocaleString()}` : null,
+      summary.largeCalibrationGapSamples > 0
+        ? `大偏差校准样本 ${summary.largeCalibrationGapSamples.toLocaleString()}（建议复核）`
+        : null,
+    ]
+      .filter(Boolean)
+      .join(' · ');
+  }
 
   const { data: version, isLoading, isError } = useQuery({
     queryKey: ['sales-forecast-version', versionId],
@@ -182,25 +196,16 @@ export function SalesForecastVersionDetailPage() {
     enabled: activeView === 'accuracy' && Boolean(versionId),
   });
 
-  const { data: publishedPage } = useQuery({
-    queryKey: ['sales-forecast-versions', 'published-for-merge'],
-    queryFn: () =>
-      api.getSalesForecastVersions({ status: 'published', page: 1, pageSize: 100 }),
-    enabled: Boolean(versionId) && version?.status === 'draft',
-    staleTime: 30_000,
-  });
-  const publishedVersions = publishedPage?.items ?? [];
-
   const isBacktestDraft = Boolean(
     version?.status === 'draft' &&
       version.startMonth &&
       version.startMonth < formatForecastStartMonth(),
   );
-  const preferMergeToPublished =
-    Boolean(version?.status === 'draft') &&
-    !isBacktestDraft &&
-    isSkuScopeDraft(version ?? {}) &&
-    publishedVersions.some((item) => item.id !== versionId);
+  const isBacktestVersion = Boolean(
+    version?.startMonth && version.startMonth < formatForecastStartMonth(),
+  );
+  const showUnpublish =
+    version?.status === 'published' && !isBacktestVersion;
 
   const publishVersion = useMutation({
     mutationFn: (guardOverrideReason?: string) =>
@@ -214,29 +219,18 @@ export function SalesForecastVersionDetailPage() {
     },
   });
 
-  const mergeToPublished = useMutation({
-    mutationFn: (guardOverrideReason?: string) =>
-      api.mergeSalesForecastVersionToPublished(
-        versionId,
-        guardOverrideReason ? { guardOverrideReason } : {},
-      ),
-    onSuccess: async (result) => {
-      await Promise.all([
-        qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] }),
-        qc.invalidateQueries({ queryKey: ['sales-forecast-version'] }),
-        qc.invalidateQueries({ queryKey: ['sales-forecasts'] }),
-        qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] }),
-        qc.invalidateQueries({ queryKey: ['planning-demand-source'] }),
-      ]);
-      navigate(
-        `/data/forecast/${result.targetVersionId}${buildForecastVersionDetailSearch({
-          view: 'data',
-        })}`,
-      );
+  const unpublishVersion = useMutation({
+    mutationFn: () => api.unpublishSalesForecastVersion(versionId),
+    onSuccess: () => {
+      void qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
+      void qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
+      void qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
+      void qc.invalidateQueries({ queryKey: ['planning-demand-source'] });
+      setSearchParams({ view: 'review' });
     },
   });
 
-  async function beginForecastPublish(action: 'publish' | 'merge') {
+  async function beginForecastPublish() {
     const validation = await api.validateSalesForecastVersion(versionId);
     const blocking = validation.issues.filter((issue) => issue.level === 'error');
     const guardOnly =
@@ -244,24 +238,60 @@ export function SalesForecastVersionDetailPage() {
       blocking.every((issue) => issue.code === 'aggregate_vs_seasonal_baseline');
     if (guardOnly) {
       setGuardIssues(blocking);
-      setPublishAction(action);
+      setPublishAction(true);
       return;
     }
     if (blocking.length > 0) {
       window.alert(blocking.map((issue) => issue.message).join('\n'));
       return;
     }
-    if (action === 'merge') {
-      if (
-        window.confirm('将本草稿中的 SKU 预测合入当前已发布生效基线，并归档本试算草稿。确定继续？')
-      ) {
-        mergeToPublished.mutate(undefined);
-      }
-      return;
-    }
     publishVersion.mutate(undefined);
   }
 
+  const regenerateFullForecast = useMutation({
+    mutationFn: async () => {
+      setRegenSummaryMessage(null);
+      const initial = await api.regenerateSalesForecastVersion(versionId);
+      let gatewayBlips = 0;
+      for (let attempt = 0; attempt < 600; attempt++) {
+        await sleep(attempt < 5 ? 2000 : 5000);
+        let task;
+        try {
+          task = await api.getSalesForecastBaselineTask(initial.taskRunId);
+        } catch (err) {
+          if (!isTransientGatewayError(err)) throw err;
+          gatewayBlips += 1;
+          continue;
+        }
+        if (task.status === 'running') {
+          if (gatewayBlips > 0) gatewayBlips = 0;
+          continue;
+        }
+        if (task.status === 'failed') {
+          throw new Error(task.errorMessage ?? '重新全量预测失败');
+        }
+        if (task.result?.regenSummary) {
+          return task.result.regenSummary;
+        }
+        return null;
+      }
+      throw new Error('等待重算超时；任务可能仍在后台写入，请稍后刷新页面');
+    },
+    onSuccess: (summary) => {
+      if (summary) {
+        setRegenSummaryMessage(formatRegenSummaryMessage(summary));
+      } else {
+        setRegenSummaryMessage('重算已完成');
+      }
+      void qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
+      void qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
+      void qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
+      void qc.invalidateQueries({ queryKey: ['sales-forecast-version-summary', versionId] });
+      void qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
+      void qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] });
+    },
+  });
+
   const deleteDraftVersion = useMutation({
     mutationFn: () => api.deleteSalesForecastVersion(versionId),
     onSuccess: () => {
@@ -367,8 +397,25 @@ export function SalesForecastVersionDetailPage() {
           <Link to="/data/forecast" className="text-sm text-primary hover:underline">
             返回列表
           </Link>
+          {showUnpublish ? (
+            <Button
+              size="sm"
+              variant="outline"
+              disabled={unpublishVersion.isPending}
+              onClick={() => {
+                if (window.confirm('撤回后补货将不再使用本版，确认？')) {
+                  unpublishVersion.mutate();
+                }
+              }}
+            >
+              {unpublishVersion.isPending ? '撤回中…' : '撤回为草稿'}
+            </Button>
+          ) : null}
         </div>
       </PageHeader>
+      {unpublishVersion.isError ? (
+        <p className="text-sm text-destructive">{mutationErrorMessage(unpublishVersion.error)}</p>
+      ) : null}
 
       {pipelineBusy ? (
         <div className="rounded-md border border-violet-500/30 bg-violet-500/10 px-4 py-3 text-sm text-violet-950 dark:text-violet-100">
@@ -425,7 +472,7 @@ export function SalesForecastVersionDetailPage() {
           <CardContent className="space-y-4 py-4">
             {isBacktestDraft ? (
               <p className="text-sm text-text-sub">
-                开始月早于当月，本草稿仅供准确率复盘，不可发布或合入补货基线。
+                开始月早于当月，本草稿仅供准确率复盘，不可发布，不占用正式月名额。
               </p>
             ) : null}
             {publishAction ? (
@@ -446,56 +493,46 @@ export function SalesForecastVersionDetailPage() {
                 <div className="flex gap-2">
                   <Button
                     size="sm"
-                    disabled={!guardReason.trim() || publishVersion.isPending || mergeToPublished.isPending}
+                    disabled={!guardReason.trim() || publishVersion.isPending}
                     onClick={() => {
                       const reason = guardReason.trim();
-                      if (publishAction === 'merge') mergeToPublished.mutate(reason);
-                      else publishVersion.mutate(reason);
-                      setPublishAction(null);
+                      publishVersion.mutate(reason);
+                      setPublishAction(false);
                     }}
                   >
                     确认放行并继续
                   </Button>
-                  <Button size="sm" variant="outline" onClick={() => setPublishAction(null)}>
+                  <Button size="sm" variant="outline" onClick={() => setPublishAction(false)}>
                     取消
                   </Button>
                 </div>
               </div>
             ) : null}
             <div className="flex flex-wrap items-center gap-2">
-              {preferMergeToPublished ? (
-                <>
-                  <Button
-                    size="sm"
-                    disabled={mergeToPublished.isPending || publishVersion.isPending}
-                    onClick={() => {
-                      void beginForecastPublish('merge');
-                    }}
-                  >
-                    {mergeToPublished.isPending ? '合入中…' : '合入当前生效预测'}
-                  </Button>
-                  <Button
-                    size="sm"
-                    variant="outline"
-                    disabled={publishVersion.isPending || mergeToPublished.isPending}
-                    onClick={() => {
-                      void beginForecastPublish('publish');
-                    }}
-                  >
-                    {publishVersion.isPending ? '发布中…' : '作为独立版本发布'}
-                  </Button>
-                </>
-              ) : (
-                <Button
-                  size="sm"
-                  disabled={isBacktestDraft || publishVersion.isPending}
-                  onClick={() => {
-                    void beginForecastPublish('publish');
-                  }}
-                >
-                  {publishVersion.isPending ? '发布中…' : '发布草稿'}
-                </Button>
-              )}
+              <Button
+                size="sm"
+                variant="outline"
+                disabled={pipelineBusy || regenerateFullForecast.isPending}
+                onClick={() => {
+                  if (
+                    !window.confirm('将按最新销量重算系统预测，保留已有校准值。确定？')
+                  ) {
+                    return;
+                  }
+                  regenerateFullForecast.mutate();
+                }}
+              >
+                {regenerateFullForecast.isPending ? '重算中…' : '重新全量预测'}
+              </Button>
+              <Button
+                size="sm"
+                disabled={isBacktestDraft || publishVersion.isPending}
+                onClick={() => {
+                  void beginForecastPublish();
+                }}
+              >
+                {publishVersion.isPending ? '发布中…' : '发布草稿'}
+              </Button>
               <Button
                 size="sm"
                 variant="outline"
@@ -518,11 +555,12 @@ export function SalesForecastVersionDetailPage() {
                 查看全部数据明细
               </Button>
             </div>
-            {mergeToPublished.isSuccess && (
-              <p className="text-sm text-primary">
-                {mergeToPublished.data.mode === 'merged'
-                  ? `已合入生效基线：${mergeToPublished.data.mergedSkuCount} 个 SKU / ${mergeToPublished.data.mergedForecastRows} 行`
-                  : '当前无已发布基线，已将本草稿直接发布为生效版本'}
+            {regenSummaryMessage ? (
+              <p className="text-sm text-text-main">{regenSummaryMessage}</p>
+            ) : null}
+            {regenerateFullForecast.isError && (
+              <p className="text-sm text-destructive">
+                {mutationErrorMessage(regenerateFullForecast.error)}
               </p>
             )}
             {publishVersion.isError && (
@@ -530,9 +568,6 @@ export function SalesForecastVersionDetailPage() {
                 {mutationErrorMessage(publishVersion.error)}
               </pre>
             )}
-            {mergeToPublished.isError && (
-              <p className="text-sm text-destructive">{mutationErrorMessage(mergeToPublished.error)}</p>
-            )}
             {deleteDraftVersion.isError && (
               <p className="text-sm text-destructive">{mutationErrorMessage(deleteDraftVersion.error)}</p>
             )}
@@ -552,7 +587,7 @@ export function SalesForecastVersionDetailPage() {
           title={activeView === 'review' ? '复核数据矩阵' : '预测数据明细'}
           description={
             activeView === 'review'
-              ? '常规商品与 T99 在同一矩阵展示；T99 为系统保守保底（断销时为 0）。区域与平台一样，可合计或拆开后查询。点击 SKU 可在抽屉中校准。'
+              ? '常规商品与 T99 在同一矩阵展示；T99 为系统保守保底（断销时为 0）。区域与平台一样，可合计或拆开后查询。矩阵工具栏可导入校准，或按整版 / 当前筛选批量清除（预览后确认）。点击 SKU 可在抽屉中校准。'
               : '区域与平台各自合计或拆开。合计且选全部是该维度加总；分区域、分平台时每个取值各一行。点击 SKU 查看该行详情，导出与列表一致。'
           }
           onSkuClick={handleSkuClick}
