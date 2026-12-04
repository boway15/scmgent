ab7abf0 feat: add forecast unpublish and remove merge-into-published entry
 apps/web/src/lib/api.ts                            |   5 +
 apps/web/src/pages/HelpCenterPage.tsx              |  26 ++--
 .../src/pages/SalesForecastVersionDetailPage.tsx   | 153 +++++++--------------
 3 files changed, 68 insertions(+), 116 deletions(-)
diff --git a/apps/web/src/lib/api.ts b/apps/web/src/lib/api.ts
index 5d96343..9a6d134 100644
--- a/apps/web/src/lib/api.ts
+++ b/apps/web/src/lib/api.ts
@@ -5290,12 +5290,17 @@ export const api = {
       }
       const message = payload.message ?? res.statusText;
       throw new Error(message ? `HTTP ${res.status}: ${message}` : `HTTP ${res.status}`);
     }
     return res.json() as Promise<{ version: unknown; issues: unknown[] }>;
   },
+  unpublishSalesForecastVersion: (id: string) =>
+    request<{ version: unknown }>(`/api/sales-forecast-versions/${id}/unpublish`, {
+      method: 'POST',
+      body: '{}',
+    }),
   mergeSalesForecastVersionToPublished: (id: string, body?: { guardOverrideReason?: string }) =>
     request<{
       mode: 'merged' | 'published';
       draftVersionId: string;
       targetVersionId: string;
       targetVersion: {
diff --git a/apps/web/src/pages/HelpCenterPage.tsx b/apps/web/src/pages/HelpCenterPage.tsx
index 433d6d7..4a44bcb 100644
--- a/apps/web/src/pages/HelpCenterPage.tsx
+++ b/apps/web/src/pages/HelpCenterPage.tsx
@@ -12,13 +12,13 @@ const SECTIONS: HelpSection[] = [
   {
     id: 'intro',
     title: '1. 平台简介',
     body: (
       <>
         <p>
-          本平台面向<strong>跨境家具供应链</strong>，覆盖商品主数据、多仓库存、安全库存与补货预测、PMC 下单计划、FOB 分账及本地 AI 助手。
+          本平台面向<strong>跨境家具供应链</strong>，覆盖商品主数据、多仓库存、安全库存与备货预测、PMC 下单计划、FOB 分账及本地 AI 助手。
           本地开发完成后可通过 ZIP 导入飞书妙搭运行。
         </p>
         <p className="mt-2 text-text-sub">
           默认登录：<code className="rounded bg-muted px-1">admin@scm.local</code>（开发模式免密）。生产环境请配置飞书 OAuth 与
           <code className="rounded bg-muted px-1">ENFORCE_RBAC=true</code>。
         </p>
@@ -47,14 +47,16 @@ const SECTIONS: HelpSection[] = [
         </li>
         <li>
           <Link to="/inventory/safety" className="text-primary hover:underline">安全库存</Link>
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
           ：飞书采购镜像，每日同步为三池在途 / 未发。
         </li>
         <li>
@@ -81,13 +83,13 @@ const SECTIONS: HelpSection[] = [
             <tr className="border-b border-border/60">
               <td className="p-2">超级管理员</td>
               <td className="p-2 text-text-sub">用户、角色、全部业务菜单</td>
             </tr>
             <tr className="border-b border-border/60">
               <td className="p-2">PMC 计划员</td>
-              <td className="p-2 text-text-sub">补货建议、PMC 计划、各页导入</td>
+              <td className="p-2 text-text-sub">备货建议、PMC 计划、各页导入</td>
             </tr>
             <tr className="border-b border-border/60">
               <td className="p-2">仓库员</td>
               <td className="p-2 text-text-sub">库存录入、预警处理、跟单查看</td>
             </tr>
             <tr className="border-b border-border/60">
@@ -122,36 +124,36 @@ const SECTIONS: HelpSection[] = [
   },
   {
     id: 'replenish-light',
     title: '5. 补货亮灯机制',
     body: (
       <>
-        <p>每个 SKU 可设置补货亮灯，控制自动补货建议是否生成：</p>
+        <p>每个 SKU 可设置备货亮灯，影响库存概览里的建议备货。备货清单不再每日自动生成，需在库存概览勾选后加入。</p>
         <table className="mt-3 w-full text-sm">
           <thead>
             <tr className="border-b border-border text-left text-text-sub">
               <th className="p-2 font-normal">亮灯</th>
               <th className="p-2 font-normal">含义</th>
               <th className="p-2 font-normal">补货行为</th>
             </tr>
           </thead>
           <tbody>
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
         <p className="mt-3 text-text-sub">
           在 <Link to="/inventory/overview" className="text-primary hover:underline">库存周转</Link> 可查看「可补 / 不补」；在商品主数据 SKU 列表可修改亮灯。
         </p>
@@ -173,13 +175,13 @@ const SECTIONS: HelpSection[] = [
           <strong>安全库存</strong>：交期之外多留的天数，默认 14 天，件数按日均销量自动算。工厂交期按商品上的供应商简称维护，默认 50 天；海运和入仓按目的仓默认。
         </li>
         <li>
           <strong>缺货预警</strong>：每日任务检测（或手动触发 <code className="rounded bg-muted px-1">POST /api/tasks/stock-alert</code>），支持飞书群推送（需配置环境变量）。
         </li>
         <li>
-          <strong>补货建议</strong>：采纳后按商家合并到 PMC 草稿计划（网络需求，出货时在发运单定目的仓）。
+          <strong>备货建议</strong>：只从库存概览加入，不随每日任务自动生成。导出后可在迅捷下单。
         </li>
       </ul>
     ),
   },
   {
     id: 'pmc',
@@ -238,12 +240,14 @@ const SECTIONS: HelpSection[] = [
     body: (
       <>
         <p>
           PMC 在{' '}
           <Link to="/data/forecast" className="text-primary hover:underline">销售预测</Link>
           生成<strong>草稿版本</strong>后，运营可在「复核与发布 → 复核数据矩阵」中确认或调整预测；发布后补货与需求计划读取<strong>已发布版本</strong>。
+          每个正式开始月（当月及未来）原则上<strong>仅保留一版已发布正式预测</strong>；若需调整须先「撤回为草稿」再重算或校准后重新发布。
+          开始月早于当月的<strong>回测草稿</strong>仅供准确率复盘，不可发布，<strong>不占用正式月名额</strong>。
         </p>
         <h3 className="mt-4 font-medium text-text-main">推荐协作流程</h3>
         <ol className="mt-2 list-decimal space-y-2 pl-5 text-text-sub">
           <li>PMC：版本列表 →「生成预测」，得到草稿（如 DRAFT-…）。</li>
           <li>
             矩阵上方将<strong>平台展示切为「分平台」</strong>（勿用「合计」），按需筛选 SKU/分层/T99 待校准。
@@ -327,14 +331,14 @@ const SECTIONS: HelpSection[] = [
       <dl className="space-y-4">
         <div>
           <dt className="font-medium text-text-main">页面空白怎么办？</dt>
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
           <dd className="mt-1 text-text-sub">联系管理员在「角色与菜单」中为您的角色勾选对应菜单项。</dd>
         </div>
         <div>
diff --git a/apps/web/src/pages/SalesForecastVersionDetailPage.tsx b/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
index 8688c19..0212b07 100644
--- a/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
+++ b/apps/web/src/pages/SalesForecastVersionDetailPage.tsx
@@ -11,36 +11,25 @@ import { ForecastSkuDetailDrawer, type ForecastHorizonRow } from '@/components/F
 import { ForecastAccuracyDiagnosticsPanel } from '@/components/ForecastAccuracyDiagnosticsPanel';
 import {
   ForecastVersionStatusBadge,
   isForecastPipelineBusy,
 } from '@/components/ForecastVersionStatusBadge';
 import { formatForecastStartMonth, resolveHorizonPlatformScope } from '@/lib/forecast-horizon-meta';
-import { formatForecastVersionTitle, mutationErrorMessage, buildForecastVersionDetailSearch, resolveForecastExplorerPlatform } from '@/lib/forecast-version-utils';
+import { formatForecastVersionTitle, mutationErrorMessage, resolveForecastExplorerPlatform } from '@/lib/forecast-version-utils';
 import { formatTierDisplayLabel } from '@/lib/forecast-labels';
 
 type DetailView = 'data' | 'review' | 'accuracy';
 type AccuracyListTab = 'detail' | 'miss';
 
 const VIEW_LABEL: Record<DetailView, string> = {
   data: '数据明细',
   review: '复核与发布',
   accuracy: '准确率复盘',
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
   if (view === 'review') return status === 'draft';
   if (view === 'accuracy') return status === 'draft' || status === 'published' || status === 'archived';
   return false;
@@ -59,13 +48,13 @@ export function SalesForecastVersionDetailPage() {
   const [accuracyMissPage, setAccuracyMissPage] = useState(1);
   const [accuracyListTab, setAccuracyListTab] = useState<AccuracyListTab>('detail');
   const [accuracyExporting, setAccuracyExporting] = useState(false);
   const [listPageSize, setListPageSize] = useState(LIST_PAGE_SIZE);
   const [guardIssues, setGuardIssues] = useState<Array<{ level: string; code: string; message: string }>>([]);
   const [guardReason, setGuardReason] = useState('');
-  const [publishAction, setPublishAction] = useState<'publish' | 'merge' | null>(null);
+  const [publishAction, setPublishAction] = useState(false);
 
   const { data: version, isLoading, isError } = useQuery({
     queryKey: ['sales-forecast-version', versionId],
     queryFn: () => api.getSalesForecastVersion(versionId),
     enabled: Boolean(versionId),
     refetchInterval: (query) =>
@@ -179,31 +168,22 @@ export function SalesForecastVersionDetailPage() {
   const { data: qtyTotals } = useQuery({
     queryKey: ['sales-forecast-version-qty-totals', versionId],
     queryFn: () => api.getSalesForecastVersionQtyTotals(versionId),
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
       api.publishSalesForecastVersion(versionId, guardOverrideReason ? { guardOverrideReason } : {}),
     onSuccess: () => {
       void qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
@@ -211,57 +191,38 @@ export function SalesForecastVersionDetailPage() {
       void qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
       void qc.invalidateQueries({ queryKey: ['planning-demand-source'] });
       setSearchParams({ view: 'data' });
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
       blocking.length > 0 &&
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
 
   const deleteDraftVersion = useMutation({
     mutationFn: () => api.deleteSalesForecastVersion(versionId),
     onSuccess: () => {
@@ -364,14 +325,31 @@ export function SalesForecastVersionDetailPage() {
               迁移前全站口径
             </span>
           ) : null}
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
           <p className="font-medium">
             {version.pipelineStatus === 'landing'
               ? '影子落地进行中（满幅影子 → 站点重塑 → 地平线衰减 → 近端再帽）'
@@ -422,13 +400,13 @@ export function SalesForecastVersionDetailPage() {
 
       {activeView === 'review' && showReviewActions && (
         <Card>
           <CardContent className="space-y-4 py-4">
             {isBacktestDraft ? (
               <p className="text-sm text-text-sub">
-                开始月早于当月，本草稿仅供准确率复盘，不可发布或合入补货基线。
+                开始月早于当月，本草稿仅供准确率复盘，不可发布，不占用正式月名额。
               </p>
             ) : null}
             {publishAction ? (
               <div className="space-y-2 rounded-md border border-border p-3">
                 <p className="text-sm font-medium">总量护栏未通过，填写原因后可放行</p>
                 <ul className="max-h-40 list-disc space-y-1 overflow-auto pl-5 text-xs text-text-sub">
@@ -443,62 +421,37 @@ export function SalesForecastVersionDetailPage() {
                   value={guardReason}
                   onChange={(event) => setGuardReason(event.target.value)}
                 />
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
                 className="text-destructive"
                 disabled={deleteDraftVersion.isPending}
                 onClick={() => {
@@ -515,27 +468,17 @@ export function SalesForecastVersionDetailPage() {
                 {deleteDraftVersion.isPending ? '删除中…' : '删除草稿'}
               </Button>
               <Button size="sm" variant="outline" onClick={() => setActiveView('data')}>
                 查看全部数据明细
               </Button>
             </div>
-            {mergeToPublished.isSuccess && (
-              <p className="text-sm text-primary">
-                {mergeToPublished.data.mode === 'merged'
-                  ? `已合入生效基线：${mergeToPublished.data.mergedSkuCount} 个 SKU / ${mergeToPublished.data.mergedForecastRows} 行`
-                  : '当前无已发布基线，已将本草稿直接发布为生效版本'}
-              </p>
-            )}
             {publishVersion.isError && (
               <pre className="whitespace-pre-wrap rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                 {mutationErrorMessage(publishVersion.error)}
               </pre>
             )}
-            {mergeToPublished.isError && (
-              <p className="text-sm text-destructive">{mutationErrorMessage(mergeToPublished.error)}</p>
-            )}
             {deleteDraftVersion.isError && (
               <p className="text-sm text-destructive">{mutationErrorMessage(deleteDraftVersion.error)}</p>
             )}
           </CardContent>
         </Card>
       )}
