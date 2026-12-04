f3718da feat: regenerate forecast system values without clearing calibrations
 apps/web/server/lib/forecast-collaboration.ts      | 192 +++++++++++++++++++--
 .../web/server/lib/forecast-regen-preserve.test.ts |  73 ++++++++
 apps/web/server/lib/forecast-regen-preserve.ts     | 125 ++++++++++++++
 3 files changed, 371 insertions(+), 19 deletions(-)
diff --git a/apps/web/server/lib/forecast-regen-preserve.test.ts b/apps/web/server/lib/forecast-regen-preserve.test.ts
new file mode 100644
index 0000000..4529254
--- /dev/null
+++ b/apps/web/server/lib/forecast-regen-preserve.test.ts
@@ -0,0 +1,73 @@
+import { describe, it } from 'node:test';
+import assert from 'node:assert/strict';
+import {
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
index 0000000..4e74fa5
--- /dev/null
+++ b/apps/web/server/lib/forecast-regen-preserve.ts
@@ -0,0 +1,125 @@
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

## collaboration diff (filtered)

diff --git a/apps/web/server/lib/forecast-collaboration.ts b/apps/web/server/lib/forecast-collaboration.ts
index 21ab361..744022a 100644
--- a/apps/web/server/lib/forecast-collaboration.ts
+++ b/apps/web/server/lib/forecast-collaboration.ts
@@ -58,8 +58,20 @@ import {
 } from './forecast-baseline.js';
 import { horizonBandFromIndex } from './forecast-horizon-band.js';
 import { FORECAST_HORIZON_MONTHS } from './forecast-limits.js';
 import { resolveBaselineGenerationAsOf } from './forecast-start-month.js';
+import {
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
   groupLongTailSkusByPool,
@@ -864,8 +876,10 @@ export async function generateBaselineForecastVersion(input: {
   /** 走步回测：不复用同名 draft，始终新建版本 */
   forceNewVersion?: boolean;
   /** 走步 --replace：在已有版本上继续生成 */
   existingVersionId?: string;
+  /** 重算时保留 manual/adjustReason；正式草稿全量重算默认 true */
+  preserveCalibrations?: boolean;
   /** 柔性窗偏差校正；默认读 forecast-calibration.json */
   flexBiasShadow?: boolean;
   /** 类目季节指数。默认 shadow，不改变预测值。 */
   seasonalIndexMode?: SeasonalIndexMode;
@@ -896,8 +910,9 @@ async function generateBaselineForecastVersionForStation(input: {
   startMonth?: string;
   createdBy?: string;
   algoMode?: ForecastAlgoMode;
   existingVersionId?: string;
+  preserveCalibrations?: boolean;
   useGlobalVersion?: boolean;
   purgeSkuScope?: boolean;
   forceNewVersion?: boolean;
   flexBiasShadow?: boolean;
@@ -987,8 +1002,9 @@ async function generateBaselineForecastVersionForStation(input: {
   let versionId = input.existingVersionId;
   let lastResult: Awaited<ReturnType<typeof generateBaselineForStationPlatform>> | undefined;
   let totalForecastRows = 0;
   let totalReviewRows = 0;
+  let mergedRegenSummary: ForecastRegenSummary | undefined;
   const mergedEligibilityStats = emptyEligibilityStats();
   const regionBuckets = await resolveSalesRegionBuckets();
 
   for (let index = 0; index < platforms.length; index++) {
@@ -1016,8 +1032,13 @@ async function generateBaselineForecastVersionForStation(input: {
       for (const tier of ['core', 'mid', 'tail'] as const) {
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
     throw new Error('无法生成预测：未配置可用平台');
@@ -1028,8 +1049,9 @@ async function generateBaselineForecastVersionForStation(input: {
     forecastRows: totalForecastRows,
     reviewRows: totalReviewRows,
     eligibilityStats: mergedEligibilityStats,
     platformsGenerated: [...platforms],
+    regenSummary: mergedRegenSummary,
   });
 }
 
 async function resolveSalesRegionBuckets() {
@@ -1070,13 +1092,15 @@ async function generateBaselineForPlatformRegions(input: {
   forceNewVersion?: boolean;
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
   let platformDailyUnfiltered: Map<string, DailySalesPoint[]> | undefined;
@@ -1113,8 +1137,13 @@ async function generateBaselineForPlatformRegions(input: {
       for (const tier of ['core', 'mid', 'tail'] as const) {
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
   platformDailyUnfiltered = undefined;
@@ -1130,8 +1159,9 @@ async function generateBaselineForPlatformRegions(input: {
     reviewRows: totalReviewRows,
     eligibilityStats: mergedEligibilityStats,
     platformsGenerated: [input.platform],
     regionsGenerated: generatedRegions,
+    regenSummary: mergedRegenSummary,
   };
 }
 
 async function generateBaselineForStationPlatform(input: {
@@ -1146,8 +1176,9 @@ async function generateBaselineForStationPlatform(input: {
   startMonth?: string;
   createdBy?: string;
   algoMode?: ForecastAlgoMode;
   existingVersionId?: string;
+  preserveCalibrations?: boolean;
   useGlobalVersion?: boolean;
   purgeSkuScope?: boolean;
   purgePlatformScope?: 'all' | 'current';
   forceNewVersion?: boolean;
@@ -1204,8 +1235,17 @@ async function generateBaselineForStationPlatform(input: {
       purgeSkuScope: input.purgeSkuScope,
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
   const flexBiasShadow = input.flexBiasShadow ?? resolveFlexBiasShadowEnabled();
@@ -1287,21 +1327,23 @@ async function generateBaselineForStationPlatform(input: {
   if (excludeAccessories) {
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
   let reviewRows = 0;
@@ -2187,11 +2229,27 @@ async function generateBaselineForStationPlatform(input: {
       });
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
   }
@@ -2227,8 +2285,9 @@ async function generateBaselineForStationPlatform(input: {
     forecastRows,
     reviewRows,
     eligibilityStats,
     platformsGenerated: [platform],
+    regenSummary,
   };
 }
 
 export async function prepareWalkForwardVersion(input: {
@@ -2403,8 +2462,73 @@ function warehouseCodesForStation(
 }
 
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
   salesRegion: string;
@@ -2426,15 +2550,20 @@ type ForecastMonthlyDraft = {
   forecastDailyP90?: number;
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
 
@@ -2480,12 +2609,15 @@ async function upsertReviewItem(versionId: string, item: ReviewItemDraft) {
     ...values,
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
         eq(salesForecastMonthly.skuId, input.skuId),
@@ -2497,9 +2629,10 @@ async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft) {
       ),
     )
     .limit(1);
 
-  const values = {
+  // 系统列清单见 forecast-regen-preserve SYSTEM_FORECAST_UPDATE_KEYS；不得写入 manual/adjustReason。
+  const values = buildSystemOnlyForecastUpdate({
     forecastDailyAvg: String(roundDaily(input.forecastDailyAvg)),
     baselineDailyAvg: String(roundDaily(input.baselineDailyAvg)),
     lifecycle: input.lifecycle,
     confidenceLevel: input.confidenceLevel,
@@ -2515,14 +2648,32 @@ async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft) {
     forecastDailyP90:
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
 
   await db.insert(salesForecastMonthly).values({
@@ -2533,5 +2684,8 @@ async function upsertForecastMonthlyRow(input: ForecastMonthlyDraft) {
     forecastYear: input.forecastYear,
     month: input.month,
     ...values,
   });
+  if (context?.regenSummary) {
+    context.regenSummary.inserted++;
+  }
 }
