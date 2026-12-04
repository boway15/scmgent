af8921d feat: open existing formal draft instead of creating duplicates

## Diff stat

 apps/web/server/lib/forecast-formal-month.test.ts |  16 ++
 apps/web/server/lib/forecast-formal-month.ts      |  12 ++
 apps/web/server/routes/sales-forecast.ts          |  43 ++++-
 apps/web/src/lib/api.ts                           | 225 +++++++++++++++++++++-
 apps/web/src/pages/SalesForecastListPage.tsx      |  65 +++++--
 5 files changed, 345 insertions(+), 16 deletions(-)

## Diff (exclude huge api if needed - full api hunk)

diff --git a/apps/web/server/lib/forecast-formal-month.test.ts b/apps/web/server/lib/forecast-formal-month.test.ts
index aeee2f1..0dc316d 100644
--- a/apps/web/server/lib/forecast-formal-month.test.ts
+++ b/apps/web/server/lib/forecast-formal-month.test.ts
@@ -1,10 +1,11 @@
 import { describe, it } from 'node:test';
 import assert from 'node:assert/strict';
 import {
   isFormalForecastStartMonth,
   decideFormalGenerateAction,
+  assertFormalFullScopeAllowed,
 } from './forecast-formal-month.js';
 
 describe('isFormalForecastStartMonth', () => {
   it('treats current and future start months as formal', () => {
     const now = new Date('2026-12-03T04:00:00.000Z');
@@ -53,6 +54,21 @@ describe('decideFormalGenerateAction', () => {
         assert.match(err.message, /landing/);
         return true;
       },
     );
   });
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
 });
\ No newline at end of file
diff --git a/apps/web/server/lib/forecast-formal-month.ts b/apps/web/server/lib/forecast-formal-month.ts
index 69fcf69..da074e5 100644
--- a/apps/web/server/lib/forecast-formal-month.ts
+++ b/apps/web/server/lib/forecast-formal-month.ts
@@ -52,6 +52,18 @@ export async function resolveFormalGenerateAction(startMonth: string, now = new
   if (!isFormalForecastStartMonth(startMonth, now)) {
     return { action: 'create' as const };
   }
   const existing = await findActiveFormalVersionByStartMonth(startMonth);
   return decideFormalGenerateAction({ startMonth, existing });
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
 }
\ No newline at end of file
diff --git a/apps/web/server/routes/sales-forecast.ts b/apps/web/server/routes/sales-forecast.ts
index c3122ce..67fad36 100644
--- a/apps/web/server/routes/sales-forecast.ts
+++ b/apps/web/server/routes/sales-forecast.ts
@@ -84,10 +84,15 @@ import {
 } from '../lib/forecast-region-rollup.js';
 import {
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
 import {
   aggregateSalesHistoryMonthlyFromDaily,
@@ -533,14 +538,48 @@ salesForecastRoutes.post('/sales-forecasts/generate-baseline', requireMenu('data
       // 历史草稿开始月可能超出「当月往前 6 个月」校验窗；仍用 resolve 的 asOf 供生成链路
       effectiveAsOf = resolveForecastStartMonthAsOf(effectiveStartMonth);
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
     today: effectiveAsOf,
     createdBy: user.id,
diff --git a/apps/web/src/pages/SalesForecastListPage.tsx b/apps/web/src/pages/SalesForecastListPage.tsx
index e7de4da..86e58d7 100644
--- a/apps/web/src/pages/SalesForecastListPage.tsx
+++ b/apps/web/src/pages/SalesForecastListPage.tsx
@@ -92,10 +92,17 @@ export function SalesForecastListPage() {
   const startMonthOptions = useMemo(() => buildForecastStartMonthOptions(), []);
   const [baselineProgress, setBaselineProgress] = useState<string | null>(null);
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
   );
 
@@ -206,12 +213,15 @@ export function SalesForecastListPage() {
 
   const generateBaseline = useMutation({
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
       });
 
@@ -256,10 +266,23 @@ export function SalesForecastListPage() {
 
       throw new Error('等待后台生成超时。任务可能仍在写入，请稍后刷新版本列表，不要再次全量生成');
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
         : '';
       setGenerationSummary(`草稿已生成：${rowInfo}${platformInfo}`);
@@ -416,26 +439,37 @@ export function SalesForecastListPage() {
                   </ul>
                 </div>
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
                     }}
                   />
@@ -487,10 +521,15 @@ export function SalesForecastListPage() {
                 </Button>
               </div>
               {isBacktestStartMonth && (
                 <p className="text-xs text-text-sub">训练数据截止至开始月之前（严格回测）</p>
               )}
+              {isFormalStartMonth && (
+                <p className="text-xs text-text-sub">
+                  正式月（当月及未来）仅支持全平台全量生成；若该月已有草稿将直接打开，已发布则需先撤回。
+                </p>
+              )}
               {baselineProgress && <p className="text-sm text-text-sub">{baselineProgress}</p>}
               {generationSummary && !generateBaseline.isPending && (
                 <p className="text-sm text-primary">{generationSummary}</p>
               )}
               {generateBaseline.isError && (

## api.ts diff

diff --git a/apps/web/src/lib/api.ts b/apps/web/src/lib/api.ts
index ca2dbcd..18223e4 100644
--- a/apps/web/src/lib/api.ts
+++ b/apps/web/src/lib/api.ts
@@ -83,8 +83,56 @@ export type InventorySalesAnalyticsRowsResponse = {
   };
 };
 
+export type InventorySalesRegionCollabStatus =
+  | 'unmapped_sales'
+  | 'stockout'
+  | 'tight'
+  | 'imbalance'
+  | 'onhand_tight'
+  | 'overstock'
+  | 'healthy'
+  | 'no_velocity';
+
+export type InventorySalesRegionSummaryItem = {
+  region: string;
+  regionLabel: string;
+  warehouseCount: number;
+  qtyAvailable: number;
+  qtyInTransit: number;
+  effectiveQty: number;
+  sales7d: number;
+  sales14d: number;
+  sales30d: number;
+  avgDaily30d: number | null;
+  onHandCoverDays: number | null;
+  coverDays: number | null;
+  sellThrough30d: number | null;
+  minWarehouseCoverDays: number | null;
+  maxWarehouseCoverDays: number | null;
+  minWarehouseCode: string | null;
+  maxWarehouseCode: string | null;
+  regionLeadDays: number | null;
+  stockSource: 'cube_rows' | 'native_supplemented' | 'sales_only';
+  collabStatus: InventorySalesRegionCollabStatus;
+};
+
+export type InventorySalesSkuDomesticSummary = {
+  qtyDomesticUnshipped: number;
+  networkSales30d: number | null;
+  avgDaily30d: number | null;
+  coverDays: number | null;
+};
+
 export type InventorySalesAnalyticsSkuDetail = {
+  skuCode?: string | null;
   rows: InventorySalesAnalyticsRowItem[];
+  regions?: InventorySalesRegionSummaryItem[];
+  regionSummarySource?: 'snapshot' | 'fallback_from_rows';
+  domesticSummary?: InventorySalesSkuDomesticSummary | null;
+  meta?: {
+    snapshotDate: string | null;
+    sourceSalesAsOf: string | null;
+  };
   queryReconcile: {
     available: boolean;
     note?: string;
@@ -1471,6 +1519,89 @@ export type WarehouseRegionMapItem = {
   updatedAt?: string;
 };
 
+export type ExceptionPushSettings = {
+  id: string;
+  baseAppToken: string;
+  testChatId: string;
+  testChatName: string;
+  globalTestMode: boolean;
+  selfClearAccounts: string[];
+  countryWarehouseRules: Record<string, unknown>;
+};
+
+export type ExceptionPushRule = {
+  id: string;
+  code: string;
+  name: string;
+  sourceTableKey: string;
+  sourceTableId: string;
+  sourceViewId: string | null;
+  matchMode: string;
+  priority: number;
+  filterAst: Record<string, unknown>;
+  routingMode: string;
+  routingConfig: Record<string, unknown>;
+  scheduleType: string;
+  scheduleConfig: Record<string, unknown>;
+  cooldownHours: string | number;
+  cardFields: string[] | null;
+  runMode: string;
+  lastRunAt: string | null;
+};
+
+export type ExceptionPushTarget = {
+  id: string;
+  targetType: string;
+  feishuId: string;
+  name: string;
+  aliases: string[] | null;
+  email: string | null;
+  isActive: boolean;
+};
+
+export type ExceptionPushLog = {
+  id: string;
+  ruleCode: string | null;
+  triggerMode: string;
+  formalTargetName: string | null;
+  actualTargetName: string | null;
+  isTestPush: boolean;
+  orderCount: number;
+  orderKeys: string[] | null;
+  unmatchedKeys: string[] | null;
+  status: string;
+  errorMessage: string | null;
+  createdAt: string;
+};
+
+export type ExceptionPushLedgerItem = {
+  id: string;
+  ruleId: string;
+  orderKey: string;
+  formalTargetKey: string;
+  formalTargetName: string | null;
+  status: string;
+  lastPushedAt: string;
+  pushCount: number;
+};
+
+export type ExceptionPushRunResult = {
+  dryRun: boolean;
+  ruleCount: number;
+  pushedGroups: number;
+  orderCount: number;
+  unmatchedCount: number;
+  errors: string[];
+  preview: Array<{
+    ruleCode: string;
+    formalTargetName: string;
+    actualTargetId: string;
+    isTestPush: boolean;
+    orderKeys: string[];
+  }>;
+  unmatched?: Array<{ ruleCode: string; orderKey: string; reason: string }>;
+};
+
 export type QcReinspectionListItem = {
   id: string;
   sourceRecordId: string;
@@ -3504,11 +3635,23 @@ export const api = {
     }
     return handleExportResponse(res, 'xunjie-transfer.xlsx');
   },
-  createReorderSuggestionFromAlert: (body: { skuId: string }) =>
+  createReorderSuggestionFromAlert: (body: { skuId: string; fulfillmentRegion?: string | null }) =>
     request<{ id: string; created: boolean; suggestedQty: number }>(
       '/api/reorder/suggestions/from-alert',
       { method: 'POST', body: JSON.stringify(body) },
     ),
+  batchCreateReorderSuggestionsFromAlert: (
+    items: Array<{ skuId: string; fulfillmentRegion?: string | null }>,
+  ) =>
+    request<{
+      created: number;
+      updated: number;
+      failed: Array<{ skuId: string; message: string }>;
+      skipped: number;
+    }>('/api/reorder/suggestions/from-alert/batch', {
+      method: 'POST',
+      body: JSON.stringify({ items }),
+    }),
   batchUpdateReorderSuggestions: (
     items: Array<{
       id: string;
@@ -4602,6 +4745,18 @@ export const api = {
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
@@ -4610,6 +4765,7 @@ export const api = {
             versionName: string;
             station?: string | null;
             status: string;
+            startMonth?: string | null;
           };
           forecastRows: number;
           reviewRows: number;
@@ -4965,6 +5121,7 @@ export const api = {
           actualDailyAvg: number;
         }>;
         currentMonthActualDailyAvg: number | null;
+        closedMonthActualDailyAvg?: Record<string, number | null>;
         months: Array<{
           id: string;
           forecastYear: number;
@@ -6438,6 +6595,72 @@ export const api = {
       });
       return res;
     }),
+
+  getExceptionPushSettings: () =>
+    request<{
+      settings: ExceptionPushSettings | null;
+      sources: Record<string, { key: string; tableId: string; label: string }>;
+    }>('/api/logistics/exception-push/settings'),
+  patchExceptionPushSettings: (body: Partial<ExceptionPushSettings>) =>
+    request<{ settings: ExceptionPushSettings }>('/api/logistics/exception-push/settings', {
+      method: 'PATCH',
+      body: JSON.stringify(body),
+    }),
+  listExceptionPushRules: () =>
+    request<{ items: ExceptionPushRule[] }>('/api/logistics/exception-push/rules'),
+  patchExceptionPushRule: (id: string, body: Partial<ExceptionPushRule>) =>
+    request<{ item: ExceptionPushRule }>(`/api/logistics/exception-push/rules/${id}`, {
+      method: 'PATCH',
+      body: JSON.stringify(body),
+    }),
+  listExceptionPushTargets: () =>
+    request<{ items: ExceptionPushTarget[] }>('/api/logistics/exception-push/targets'),
+  syncExceptionPushChats: () =>
+    request<{ synced: number; items: ExceptionPushTarget[] }>(
+      '/api/logistics/exception-push/targets/sync-chats',
+      { method: 'POST' },
+    ),
+  syncExceptionPushUsersFromLogin: () =>
+    request<{ upserted: number }>('/api/logistics/exception-push/targets/users-from-login', {
+      method: 'POST',
+    }),
+  createExceptionPushTarget: (body: {
+    targetType: 'chat' | 'user';
+    feishuId: string;
+    name: string;
+    aliases?: string[];
+    email?: string;
+  }) =>
+    request<{ item: ExceptionPushTarget }>('/api/logistics/exception-push/targets', {
+      method: 'POST',
+      body: JSON.stringify(body),
+    }),
+  patchExceptionPushTarget: (id: string, body: Partial<ExceptionPushTarget>) =>
+    request<{ item: ExceptionPushTarget }>(`/api/logistics/exception-push/targets/${id}`, {
+      method: 'PATCH',
+      body: JSON.stringify(body),
+    }),
+  listExceptionPushLogs: (limit = 50) =>
+    request<{ items: ExceptionPushLog[] }>(`/api/logistics/exception-push/logs?limit=${limit}`),
+  listExceptionPushLedger: (limit = 50) =>
+    request<{ items: ExceptionPushLedgerItem[] }>(
+      `/api/logistics/exception-push/ledger?limit=${limit}`,
+    ),
+  resetExceptionPushLedgerCooldown: (id: string) =>
+    request<{ item: ExceptionPushLedgerItem }>(
+      `/api/logistics/exception-push/ledger/${id}/reset-cooldown`,
+      { method: 'POST' },
+    ),
+  dryRunExceptionPush: (body?: { ruleCodes?: string[] }) =>
+    request<ExceptionPushRunResult>('/api/logistics/exception-push/dry-run', {
+      method: 'POST',
+      body: JSON.stringify(body ?? {}),
+    }),
+  runExceptionPush: (body?: { ruleCodes?: string[]; force?: boolean }) =>
+    request<ExceptionPushRunResult>('/api/logistics/exception-push/run', {
+      method: 'POST',
+      body: JSON.stringify(body ?? {}),
+    }),
 };
 
 export function notifyExportOutcome(result: ExportOutcome) {
