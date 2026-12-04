 .superpowers/sdd/task-6-report.md                  | 45 +++++++----
 apps/web/server/lib/forecast-baseline-task.ts      |  7 ++
 apps/web/server/routes/sales-forecast.ts           | 63 +++++++++++++++
 apps/web/src/lib/api.ts                            | 20 +++++
 .../src/pages/SalesForecastVersionDetailPage.tsx   | 94 +++++++++++++++++++++-
 5 files changed, 214 insertions(+), 15 deletions(-)
diff --git a/apps/web/server/lib/forecast-baseline-task.ts b/apps/web/server/lib/forecast-baseline-task.ts
index f8d7349..2bc8c8d 100644
--- a/apps/web/server/lib/forecast-baseline-task.ts
+++ b/apps/web/server/lib/forecast-baseline-task.ts
@@ -14,13 +14,16 @@ export type BaselineTaskInput = {
   today?: Date;
   startMonth?: string;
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
     id: string;
     versionNo: string;
@@ -30,10 +33,11 @@ export type BaselineTaskResult = {
   };
   forecastRows: number;
   reviewRows: number;
   eligibilityStats?: EligibilityStats;
   platformsGenerated?: string[];
+  regenSummary?: ForecastRegenSummary;
 };
 
 export function parseBaselineTaskResult(summary: string | null | undefined): BaselineTaskResult | null {
   if (!summary) return null;
   try {
@@ -56,10 +60,11 @@ export async function runBaselineForecastTask(runId: string, input: BaselineTask
       },
       forecastRows: result.forecastRows,
       reviewRows: result.reviewRows,
       eligibilityStats: result.eligibilityStats,
       platformsGenerated: result.platformsGenerated,
+      regenSummary: result.regenSummary,
     };
     await finishTaskRun(runId, {
       success: true,
       resultSummary: JSON.stringify(payload),
     });
@@ -71,10 +76,12 @@ export async function runBaselineForecastTask(runId: string, input: BaselineTask
         forecastRows: result.forecastRows,
         reviewRows: result.reviewRows,
         background: true,
         taskRunId: runId,
         createdBy: input.createdBy,
+        ...(input.preserveCalibrations ? { mode: 'regen' as const } : {}),
+        ...(result.regenSummary ? { regenSummary: result.regenSummary } : {}),
       },
     });
     return payload;
   } catch (err) {
     const message = err instanceof Error ? err.message : 'baseline forecast generation failed';
diff --git a/apps/web/server/routes/sales-forecast.ts b/apps/web/server/routes/sales-forecast.ts
index 67fad36..c5c0fc9 100644
--- a/apps/web/server/routes/sales-forecast.ts
+++ b/apps/web/server/routes/sales-forecast.ts
@@ -38,10 +38,11 @@ import {
   assertVersionIsDraft,
   getPrimaryPublishedVersionId,
   getForecastVersionById,
   mergeDraftIntoPrimaryPublished,
   assertForecastVersionEligibleForReplenishment,
+  isForecastPipelineBusy,
 } from '../lib/forecast-version.js';
 import { buildBaselineDraftVersionName } from '../lib/forecast-version-label.js';
 import {
   validateForecastRows,
   hasBlockingForecastIssues,
@@ -1845,10 +1846,72 @@ salesForecastRoutes.post(
     });
     return c.json({ version: published, issues: validation.issues });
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
 salesForecastRoutes.post(
   '/sales-forecast-versions/:id/unpublish',
   requireMenu('data.forecast'),
   requireForecastWrite,
   async (c) => {
diff --git a/apps/web/src/pages/SalesForecastVersionDetailPage.tsx b/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
index 0212b07..a0749fe 100644
--- a/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
+++ b/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
@@ -12,12 +12,19 @@ import { ForecastAccuracyDiagnosticsPanel } from '@/components/ForecastAccuracyD
 import {
   ForecastVersionStatusBadge,
   isForecastPipelineBusy,
 } from '@/components/ForecastVersionStatusBadge';
 import { formatForecastStartMonth, resolveHorizonPlatformScope } from '@/lib/forecast-horizon-meta';
-import { formatForecastVersionTitle, mutationErrorMessage, resolveForecastExplorerPlatform } from '@/lib/forecast-version-utils';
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
 
 const VIEW_LABEL: Record<DetailView, string> = {
@@ -50,10 +57,28 @@ export function SalesForecastVersionDetailPage() {
   const [accuracyExporting, setAccuracyExporting] = useState(false);
   const [listPageSize, setListPageSize] = useState(LIST_PAGE_SIZE);
   const [guardIssues, setGuardIssues] = useState<Array<{ level: string; code: string; message: string }>>([]);
   const [guardReason, setGuardReason] = useState('');
   const [publishAction, setPublishAction] = useState(false);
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
     queryFn: () => api.getSalesForecastVersion(versionId),
     enabled: Boolean(versionId),
@@ -221,10 +246,54 @@ export function SalesForecastVersionDetailPage() {
       return;
     }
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
       qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
       qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
@@ -438,10 +507,25 @@ export function SalesForecastVersionDetailPage() {
                   </Button>
                 </div>
               </div>
             ) : null}
             <div className="flex flex-wrap items-center gap-2">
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
               <Button
                 size="sm"
                 disabled={isBacktestDraft || publishVersion.isPending}
                 onClick={() => {
                   void beginForecastPublish();
@@ -469,10 +553,18 @@ export function SalesForecastVersionDetailPage() {
               </Button>
               <Button size="sm" variant="outline" onClick={() => setActiveView('data')}>
                 查看全部数据明细
               </Button>
             </div>
+            {regenSummaryMessage ? (
+              <p className="text-sm text-text-main">{regenSummaryMessage}</p>
+            ) : null}
+            {regenerateFullForecast.isError && (
+              <p className="text-sm text-destructive">
+                {mutationErrorMessage(regenerateFullForecast.error)}
+              </p>
+            )}
             {publishVersion.isError && (
               <pre className="whitespace-pre-wrap rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                 {mutationErrorMessage(publishVersion.error)}
               </pre>
             )}
diff --git a/apps/web/src/lib/api.ts b/apps/web/src/lib/api.ts
index 9a6d134..ce09cde 100644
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
@@ -4657,6 +4665,7 @@ export const api = {
           skipped: number;
           byTier: { core: number; mid: number; tail: number };
         };
+        regenSummary?: ForecastRegenSummary;
       } | null;
     }>(`/api/sales-forecasts/generate-baseline/tasks/${encodeURIComponent(taskRunId)}`),
   runDifySingleSkuForecast: (body: {
@@ -5298,6 +5307,17 @@ export const api = {
       method: 'POST',
       body: '{}',
     }),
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
