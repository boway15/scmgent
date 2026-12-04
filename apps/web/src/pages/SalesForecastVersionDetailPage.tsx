import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ForecastDataExplorer } from '@/components/ForecastDataExplorer';
import { ForecastSkuDetailDrawer, type ForecastHorizonRow } from '@/components/ForecastSkuDetailDrawer';
import { ForecastAccuracyDiagnosticsPanel } from '@/components/ForecastAccuracyDiagnosticsPanel';
import {
  ForecastVersionStatusBadge,
  isForecastPipelineBusy,
} from '@/components/ForecastVersionStatusBadge';
import { formatForecastStartMonth, resolveHorizonPlatformScope } from '@/lib/forecast-horizon-meta';
import {
  formatForecastVersionTitle,
  isTransientGatewayError,
  mutationErrorMessage,
  resolveForecastExplorerPlatform,
  sleep,
} from '@/lib/forecast-version-utils';
import { formatTierDisplayLabel } from '@/lib/forecast-labels';
import type { ForecastRegenSummary } from '@/lib/api';

type DetailView = 'data' | 'review' | 'accuracy';
type AccuracyListTab = 'detail' | 'miss';
type DetailConfirmKind = 'regenerate' | 'delete' | 'unpublish';

const VIEW_LABEL: Record<DetailView, string> = {
  data: '数据明细',
  review: '复核与发布',
  accuracy: '准确率复盘',
};

const LIST_PAGE_SIZE = 20;

function isViewAllowed(view: DetailView, status: string): boolean {
  if (view === 'data') return true;
  if (view === 'review') return status === 'draft';
  if (view === 'accuracy') return status === 'draft' || status === 'published' || status === 'archived';
  return false;
}

export function SalesForecastVersionDetailPage() {
  const { versionId = '' } = useParams<{ versionId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedHorizonRow, setSelectedHorizonRow] = useState<ForecastHorizonRow | null>(null);
  const [selectedHorizonPlatform, setSelectedHorizonPlatform] = useState('ALL');
  const [selectedHorizonSplitByRegion, setSelectedHorizonSplitByRegion] = useState(false);
  const [selectedHorizonSalesRegions, setSelectedHorizonSalesRegions] = useState<string[]>([]);
  const [accuracyPage, setAccuracyPage] = useState(1);
  const [accuracyMissPage, setAccuracyMissPage] = useState(1);
  const [accuracyListTab, setAccuracyListTab] = useState<AccuracyListTab>('detail');
  const [accuracyExporting, setAccuracyExporting] = useState(false);
  const [listPageSize, setListPageSize] = useState(LIST_PAGE_SIZE);
  const [guardIssues, setGuardIssues] = useState<Array<{ level: string; code: string; message: string }>>([]);
  const [guardReason, setGuardReason] = useState('');
  const [publishAction, setPublishAction] = useState(false);
  const [regenSummaryMessage, setRegenSummaryMessage] = useState<string | null>(null);
  const [confirmKind, setConfirmKind] = useState<DetailConfirmKind | null>(null);

  function formatRegenSummaryMessage(summary: ForecastRegenSummary): string {
    return [
      '重算完成（已保留校准值）',
      `更新 ${summary.updated.toLocaleString()} 行`,
      `新增 ${summary.inserted.toLocaleString()} 行`,
      summary.keptCalibratedStale > 0
        ? `保留已校准但未覆盖 ${summary.keptCalibratedStale.toLocaleString()} 行`
        : null,
      summary.deletedStale > 0 ? `清理过期行 ${summary.deletedStale.toLocaleString()}` : null,
      summary.largeCalibrationGapSamples > 0
        ? `大偏差校准样本 ${summary.largeCalibrationGapSamples.toLocaleString()}（建议复核）`
        : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }

  const { data: version, isLoading, isError } = useQuery({
    queryKey: ['sales-forecast-version', versionId],
    queryFn: () => api.getSalesForecastVersion(versionId),
    enabled: Boolean(versionId),
    refetchInterval: (query) =>
      isForecastPipelineBusy(query.state.data?.pipelineStatus) ? 4000 : false,
  });

  const pipelineBusy = isForecastPipelineBusy(version?.pipelineStatus);
  const [wasPipelineBusy, setWasPipelineBusy] = useState(false);

  useEffect(() => {
    if (pipelineBusy) {
      setWasPipelineBusy(true);
      return;
    }
    if (!wasPipelineBusy || !versionId) return;
    setWasPipelineBusy(false);
    void qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
    void qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
    void qc.invalidateQueries({ queryKey: ['sales-forecast-version-summary', versionId] });
  }, [pipelineBusy, wasPipelineBusy, versionId, qc]);

  const defaultView = useMemo<DetailView>(() => {
    if (!version) return 'data';
    if (version.status === 'draft') return 'review';
    return 'data';
  }, [version]);

  const requestedView = searchParams.get('view') as DetailView | null;
  const activeView =
    requestedView && version && isViewAllowed(requestedView, version.status)
      ? requestedView
      : defaultView;

  useEffect(() => {
    if (!version) return;
    if (requestedView && isViewAllowed(requestedView, version.status)) return;
    if (requestedView && !isViewAllowed(requestedView, version.status)) {
      setSearchParams({ view: defaultView }, { replace: true });
    }
  }, [version, requestedView, defaultView, setSearchParams]);

  useEffect(() => {
    setAccuracyPage(1);
    setAccuracyMissPage(1);
    setAccuracyListTab('detail');
  }, [versionId]);

  const setActiveView = (view: DetailView) => {
    const next = new URLSearchParams(searchParams);
    next.set('view', view);
    setSearchParams(next);
  };

  const { data: rollupMeta } = useQuery({
    queryKey: ['sales-forecast-rollup', versionId, 'legacy'],
    queryFn: () =>
      api.getSalesForecastRollup({
        versionId,
        rollupView: 'region_platform',
      }),
    enabled: Boolean(versionId),
    staleTime: 30_000,
  });

  const { data: versionSummary } = useQuery({
    queryKey: ['sales-forecast-version-summary', versionId],
    queryFn: () => api.getSalesForecastVersionSummary(versionId),
    enabled: Boolean(versionId),
  });

  const { data: platforms } = useQuery({
    queryKey: ['sales-platforms', 'all'],
    queryFn: () => api.getSalesPlatforms(),
  });

  const { data: accuracy } = useQuery({
    queryKey: ['sales-forecast-accuracy', versionId, accuracyPage, listPageSize, 'predicted'],
    queryFn: () =>
      api.getSalesForecastAccuracy({
        versionId,
        page: accuracyPage,
        pageSize: listPageSize,
        rowKind: 'predicted',
      }),
    enabled: activeView === 'accuracy' && accuracyListTab === 'detail' && Boolean(versionId),
  });

  const { data: accuracyMiss } = useQuery({
    queryKey: ['sales-forecast-accuracy', versionId, accuracyMissPage, listPageSize, 'miss'],
    queryFn: () =>
      api.getSalesForecastAccuracy({
        versionId,
        page: accuracyMissPage,
        pageSize: listPageSize,
        rowKind: 'miss',
      }),
    enabled: activeView === 'accuracy' && accuracyListTab === 'miss' && Boolean(versionId),
  });

  const {
    data: accuracyDiagnostics,
    isLoading: accuracyDiagnosticsLoading,
    error: accuracyDiagnosticsError,
  } = useQuery({
    queryKey: ['sales-forecast-accuracy-diagnostics', versionId],
    queryFn: () =>
      api.getSalesForecastAccuracyDiagnostics({ versionId, limitTopErrors: 10 }),
    enabled: activeView === 'accuracy' && Boolean(versionId),
  });

  const { data: qtyTotals } = useQuery({
    queryKey: ['sales-forecast-version-qty-totals', versionId],
    queryFn: () => api.getSalesForecastVersionQtyTotals(versionId),
    enabled: activeView === 'accuracy' && Boolean(versionId),
  });

  const isBacktestDraft = Boolean(
    version?.status === 'draft' &&
      version.startMonth &&
      version.startMonth < formatForecastStartMonth(),
  );
  const isBacktestVersion = Boolean(
    version?.startMonth && version.startMonth < formatForecastStartMonth(),
  );
  const showUnpublish =
    version?.status === 'published' && !isBacktestVersion;

  const publishVersion = useMutation({
    mutationFn: (guardOverrideReason?: string) =>
      api.publishSalesForecastVersion(versionId, guardOverrideReason ? { guardOverrideReason } : {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
      void qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
      void qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
      void qc.invalidateQueries({ queryKey: ['planning-demand-source'] });
      setSearchParams({ view: 'data' });
    },
  });

  const unpublishVersion = useMutation({
    mutationFn: () => api.unpublishSalesForecastVersion(versionId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
      void qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
      void qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
      void qc.invalidateQueries({ queryKey: ['planning-demand-source'] });
      setSearchParams({ view: 'review' });
    },
  });

  async function beginForecastPublish() {
    const validation = await api.validateSalesForecastVersion(versionId);
    const blocking = validation.issues.filter((issue) => issue.level === 'error');
    const guardOnly =
      blocking.length > 0 &&
      blocking.every((issue) => issue.code === 'aggregate_vs_seasonal_baseline');
    if (guardOnly) {
      setGuardIssues(blocking);
      setPublishAction(true);
      return;
    }
    if (blocking.length > 0) {
      window.alert(blocking.map((issue) => issue.message).join('\n'));
      return;
    }
    publishVersion.mutate(undefined);
  }

  const regenerateFullForecast = useMutation({
    mutationFn: async () => {
      setRegenSummaryMessage(null);
      const initial = await api.regenerateSalesForecastVersion(versionId);
      let gatewayBlips = 0;
      for (let attempt = 0; attempt < 600; attempt++) {
        await sleep(attempt < 5 ? 2000 : 5000);
        let task;
        try {
          task = await api.getSalesForecastBaselineTask(initial.taskRunId);
        } catch (err) {
          if (!isTransientGatewayError(err)) throw err;
          gatewayBlips += 1;
          continue;
        }
        if (task.status === 'running') {
          if (gatewayBlips > 0) gatewayBlips = 0;
          continue;
        }
        if (task.status === 'failed') {
          throw new Error(task.errorMessage ?? '重新全量预测失败');
        }
        if (task.result?.regenSummary) {
          return task.result.regenSummary;
        }
        return null;
      }
      throw new Error('等待重算超时；任务可能仍在后台写入，请稍后刷新页面');
    },
    onSuccess: (summary) => {
      if (summary) {
        setRegenSummaryMessage(formatRegenSummaryMessage(summary));
      } else {
        setRegenSummaryMessage('重算已完成');
      }
      void qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
      void qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
      void qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
      void qc.invalidateQueries({ queryKey: ['sales-forecast-version-summary', versionId] });
      void qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
      void qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] });
    },
  });

  const deleteDraftVersion = useMutation({
    mutationFn: () => api.deleteSalesForecastVersion(versionId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
      qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] });
      navigate('/data/forecast');
    },
  });

  const accuracyBacktestMutation = useMutation({
    mutationFn: () =>
      api.backtestSalesForecastAccuracy({
        versionId,
        createReviewItems: true,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales-forecast-accuracy'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-accuracy-diagnostics'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-version', versionId] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-version-qty-totals', versionId] });
    },
  });

  const accuracyListItems =
    accuracyListTab === 'miss' ? (accuracyMiss?.items ?? []) : (accuracy?.items ?? []);
  const accuracyListTotal =
    accuracyListTab === 'miss' ? (accuracyMiss?.total ?? 0) : (accuracy?.total ?? 0);
  const accuracyListPage = accuracyListTab === 'miss' ? accuracyMissPage : accuracyPage;
  const setAccuracyListPage =
    accuracyListTab === 'miss' ? setAccuracyMissPage : setAccuracyPage;

  const handleSkuClick = (
    row: ForecastHorizonRow,
    _versionId: string,
    ctx: { platform: string; splitByRegion: boolean; salesRegions: string[] },
  ) => {
    setSelectedHorizonRow(row);
    setSelectedHorizonPlatform(ctx?.platform ?? row.platform ?? 'ALL');
    setSelectedHorizonSplitByRegion(ctx?.splitByRegion ?? false);
    setSelectedHorizonSalesRegions(ctx?.salesRegions ?? []);
  };

  const availableViews = useMemo(() => {
    if (!version) return ['data'] as DetailView[];
    const views: DetailView[] = ['data'];
    if (version.status === 'draft') views.push('review');
    if (version.status === 'draft' || version.status === 'published' || version.status === 'archived') {
      views.push('accuracy');
    }
    return views;
  }, [version]);

  const initialExplorerPlatform = useMemo(
    () =>
      resolveForecastExplorerPlatform({
        urlPlatform: searchParams.get('platform'),
        generationPlatform: version?.generationPlatform,
        resolveScope: resolveHorizonPlatformScope,
      }),
    [searchParams, version?.generationPlatform],
  );
  if (isLoading) return <p className="text-text-sub">加载中…</p>;
  if (isError || !version) {
    return (
      <div className="space-y-4">
        <p className="text-destructive">版本不存在或加载失败。</p>
        <Link to="/data/forecast" className="text-primary hover:underline">
          返回版本列表
        </Link>
      </div>
    );
  }

  const showReviewActions = version.status === 'draft';
  const showDataExplorer = activeView === 'data' || activeView === 'review';

  return (
    <div className="space-y-6">
      <PageHeader title={formatForecastVersionTitle(version.versionNo, version.versionName)}>
        <div className="flex flex-wrap items-center gap-2">
          <ForecastVersionStatusBadge
            status={version.status}
            pipelineStatus={version.pipelineStatus}
          />
          <span className="text-xs text-text-sub">开始月：{version.startMonth ?? '—'}</span>
          {version.status === 'published' && (
            <span className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-xs text-text-sub">
              已发布 · 同 SKU 冲突时以最新发布为准
            </span>
          )}
          {isBacktestDraft && (
            <span className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-xs text-text-sub">
              回测草稿（仅供准确率复盘）
            </span>
          )}
          {rollupMeta?.legacy ? (
            <span className="inline-flex items-center rounded-md bg-amber-500/15 px-2 py-1 text-xs text-amber-900 dark:text-amber-100">
              迁移前全站口径
            </span>
          ) : null}
          <Link to="/data/forecast" className="text-sm text-primary hover:underline">
            返回列表
          </Link>
          {showUnpublish ? (
            <Button
              size="sm"
              variant="outline"
              disabled={unpublishVersion.isPending}
              onClick={() => setConfirmKind('unpublish')}
            >
              {unpublishVersion.isPending ? '撤回中…' : '撤回为草稿'}
            </Button>
          ) : null}
        </div>
      </PageHeader>
      {unpublishVersion.isError ? (
        <p className="text-sm text-destructive">{mutationErrorMessage(unpublishVersion.error)}</p>
      ) : null}

      {pipelineBusy ? (
        <div className="rounded-md border border-violet-500/30 bg-violet-500/10 px-4 py-3 text-sm text-violet-950 dark:text-violet-100">
          <p className="font-medium">
            {version.pipelineStatus === 'landing'
              ? '影子落地进行中（满幅影子 → 站点重塑 → 地平线衰减 → 近端再帽）'
              : '基线生成写入中（分平台逐步落库）'}
          </p>
          <p className="mt-1 text-xs opacity-90">
            此阶段刷新页面时数字可能变化，属正常现象；状态变为「已就绪」后再核对/发布。页面会自动轮询进度。
          </p>
        </div>
      ) : null}
      {version.pipelineStatus === 'failed' ? (
        <div className="rounded-md border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-900 dark:text-red-100">
          生成或影子落地未完整完成。请查看任务日志后重新生成，勿直接发布该草稿。
        </div>
      ) : null}

      {versionSummary && (
        <Card className="border-border/80">
          <CardContent className="py-3 text-sm text-text-sub">
            <p>
              {versionSummary.description}
              {version.stats.skuCount > 0 && (
                <span className="ml-2 font-numeric text-text-main">
                  · {version.stats.skuCount.toLocaleString()} SKU /{' '}
                  {version.stats.forecastRowCount.toLocaleString()} 预测行
                </span>
              )}
            </p>
            {versionSummary.monthLabels.length > 0 && (
              <p className="mt-1 text-xs">月份：{versionSummary.monthLabels.join('、')}</p>
            )}
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap gap-2">
        {availableViews.map((view) => (
          <Button
            key={view}
            variant={activeView === view ? 'default' : 'outline'}
            size="sm"
            onClick={() => setActiveView(view)}
          >
            {VIEW_LABEL[view]}
          </Button>
        ))}
      </div>

      {activeView === 'review' && showReviewActions && (
        <Card>
          <CardContent className="space-y-4 py-4">
            {isBacktestDraft ? (
              <p className="text-sm text-text-sub">
                开始月早于当月，本草稿仅供准确率复盘，不可发布，不占用正式月名额。
              </p>
            ) : null}
            {publishAction ? (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="text-sm font-medium">总量护栏未通过，填写原因后可放行</p>
                <ul className="max-h-40 list-disc space-y-1 overflow-auto pl-5 text-xs text-text-sub">
                  {guardIssues.map((issue) => (
                    <li key={issue.message}>{issue.message}</li>
                  ))}
                </ul>
                <textarea
                  className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm"
                  rows={2}
                  placeholder="放行原因，例如：Q4 按品类校准后下单"
                  value={guardReason}
                  onChange={(event) => setGuardReason(event.target.value)}
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={!guardReason.trim() || publishVersion.isPending}
                    onClick={() => {
                      const reason = guardReason.trim();
                      publishVersion.mutate(reason);
                      setPublishAction(false);
                    }}
                  >
                    确认放行并继续
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setPublishAction(false)}>
                    取消
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={pipelineBusy || regenerateFullForecast.isPending}
                onClick={() => setConfirmKind('regenerate')}
              >
                {regenerateFullForecast.isPending ? '重算中…' : '重新全量预测'}
              </Button>
              <Button
                size="sm"
                disabled={isBacktestDraft || publishVersion.isPending}
                onClick={() => {
                  void beginForecastPublish();
                }}
              >
                {publishVersion.isPending ? '发布中…' : '发布草稿'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="text-destructive"
                disabled={deleteDraftVersion.isPending}
                onClick={() => setConfirmKind('delete')}
              >
                {deleteDraftVersion.isPending ? '删除中…' : '删除草稿'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setActiveView('data')}>
                查看全部数据明细
              </Button>
            </div>
            {regenSummaryMessage ? (
              <p className="text-sm text-text-main">{regenSummaryMessage}</p>
            ) : null}
            {regenerateFullForecast.isError && (
              <p className="text-sm text-destructive">
                {mutationErrorMessage(regenerateFullForecast.error)}
              </p>
            )}
            {publishVersion.isError && (
              <pre className="whitespace-pre-wrap rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {mutationErrorMessage(publishVersion.error)}
              </pre>
            )}
            {deleteDraftVersion.isError && (
              <p className="text-sm text-destructive">{mutationErrorMessage(deleteDraftVersion.error)}</p>
            )}
          </CardContent>
        </Card>
      )}

      {showDataExplorer && (
        <ForecastDataExplorer
          active
          fixedVersionId={versionId}
          fixedVersionLabel={version.versionNo}
          platforms={platforms}
          initialPlatform={initialExplorerPlatform}
          pageSize={listPageSize}
          showPendingCalibrationShortcut={activeView === 'review'}
          title={activeView === 'review' ? '复核数据矩阵' : '预测数据明细'}
          description={
            activeView === 'review'
              ? '常规商品与 T99 在同一矩阵展示；T99 为系统保守保底（断销时为 0）。区域与平台一样，可合计或拆开后查询。矩阵工具栏可导入校准，或按整版 / 当前筛选批量清除（预览后确认）。点击 SKU 可在抽屉中校准。'
              : '区域与平台各自合计或拆开。合计且选全部是该维度加总；分区域、分平台时每个取值各一行。点击 SKU 查看该行详情，导出与列表一致。'
          }
          onSkuClick={handleSkuClick}
          calibrationExportEnabled
          calibrationImportEnabled={version.status === 'draft'}
          initialCalibrationImportOpen={
            version.status === 'draft' &&
            activeView === 'review' &&
            searchParams.get('calibrationImport') === '1'
          }
        />
      )}

      {activeView === 'accuracy' && (
        <>
          <ForecastAccuracyDiagnosticsPanel
            diagnostics={accuracyDiagnostics}
            isLoading={accuracyDiagnosticsLoading}
            error={accuracyDiagnosticsError}
          />
          <Card>
            <CardHeader>
              <CardTitle>预测准确率</CardTitle>
              <p className="text-sm text-text-main">
                预测值 / 实际值：
                <span className="font-numeric font-medium">{qtyTotals?.label ?? '—'}</span>
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ['detail', '复盘明细'],
                    ['miss', '漏报'],
                  ] as const
                ).map(([tab, label]) => (
                  <Button
                    key={tab}
                    size="sm"
                    variant={accuracyListTab === tab ? 'default' : 'outline'}
                    onClick={() => setAccuracyListTab(tab)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  disabled={accuracyBacktestMutation.isPending}
                  onClick={() => accuracyBacktestMutation.mutate()}
                >
                  {accuracyBacktestMutation.isPending ? '回测中…' : '按开始月复盘回测'}
                </Button>
                {accuracyListTab === 'detail' ? (
                  <>
                    <Button
                      variant="outline"
                      disabled={accuracyExporting || !versionId || accuracyListTotal === 0}
                      onClick={async () => {
                        setAccuracyExporting(true);
                        try {
                          await api.exportSalesForecastAccuracy({
                            versionId,
                            groupBy: 'sku',
                          });
                        } finally {
                          setAccuracyExporting(false);
                        }
                      }}
                    >
                      {accuracyExporting ? '导出中…' : '导出 SKU 汇总'}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={accuracyExporting || !versionId || accuracyListTotal === 0}
                      onClick={async () => {
                        setAccuracyExporting(true);
                        try {
                          await api.exportSalesForecastAccuracy({
                            versionId,
                            rowKind: 'predicted',
                          });
                        } finally {
                          setAccuracyExporting(false);
                        }
                      }}
                    >
                      {accuracyExporting ? '导出中…' : '导出 CSV'}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="outline"
                      disabled={accuracyExporting || !versionId || accuracyListTotal === 0}
                      onClick={async () => {
                        setAccuracyExporting(true);
                        try {
                          await api.exportSalesForecastAccuracy({
                            versionId,
                            groupBy: 'sku',
                            rowKind: 'miss',
                          });
                        } finally {
                          setAccuracyExporting(false);
                        }
                      }}
                    >
                      {accuracyExporting ? '导出中…' : '导出 SKU 汇总'}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={accuracyExporting || !versionId || accuracyListTotal === 0}
                      onClick={async () => {
                        setAccuracyExporting(true);
                        try {
                          await api.exportSalesForecastAccuracy({
                            versionId,
                            rowKind: 'miss',
                          });
                        } finally {
                          setAccuracyExporting(false);
                        }
                      }}
                    >
                      {accuracyExporting ? '导出中…' : '导出漏报 CSV'}
                    </Button>
                  </>
                )}
              </div>
              {accuracyBacktestMutation.isError && (
                <p className="text-sm text-destructive">{mutationErrorMessage(accuracyBacktestMutation.error)}</p>
              )}
              {accuracyListTab === 'miss' && (
                <p className="text-sm text-text-sub">
                  漏报：预测日均=0 且实际日均&gt;0。不计入上方「预测值 / 实际值」与主 KPI。原因列说明系统为何给出 0 预测。
                </p>
              )}
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-text-sub">
                    <th className="p-2 font-normal">商品编码</th>
                    <th className="p-2 font-normal">项目组</th>
                    <th className="p-2 font-normal">商品分层</th>
                    <th className="p-2 font-normal">平台</th>
                    <th className="p-2 font-normal">月份</th>
                    <th className="p-2 font-normal">预测日均</th>
                    <th className="p-2 font-normal">实际日均</th>
                    {accuracyListTab === 'detail' ? (
                      <th className="p-2 font-normal">偏差</th>
                    ) : (
                      <th className="p-2 font-normal">原因</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {accuracyListItems.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="p-4 text-center text-text-sub"
                      >
                        {accuracyListTab === 'miss'
                          ? '暂无漏报记录；可对当前版本运行「按开始月复盘回测」。'
                          : '暂无准确率记录；可对当前版本运行「按开始月复盘回测」。（需历史开始月且已结束月份有实际销量。）'}
                      </td>
                    </tr>
                  ) : (
                    accuracyListItems.map((row) => (
                      <tr key={row.id} className="border-b border-border/60">
                        <td className="p-2">{row.skuCode}</td>
                        <td className="p-2 text-text-sub">{row.projectGroup?.trim() || '-'}</td>
                        <td className="p-2 text-text-sub">
                          {formatTierDisplayLabel(row.profileSegment, null)}
                        </td>
                        <td className="p-2">{row.platform}</td>
                        <td className="p-2">{row.forecastMonth}</td>
                        <td className="p-2 font-numeric">{row.forecastDailyAvg.toFixed(2)}</td>
                        <td className="p-2 font-numeric">{row.actualDailyAvg.toFixed(2)}</td>
                        {accuracyListTab === 'detail' ? (
                          <td className="p-2 font-numeric">
                            {row.biasVsActual != null
                              ? `${row.biasVsActual >= 0 ? '+' : ''}${(row.biasVsActual * 100).toFixed(1)}%`
                              : '-'}
                          </td>
                        ) : (
                          <td className="max-w-[22rem] p-2 text-text-sub">{row.missReason || '-'}</td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
              {(accuracyListTab === 'detail' ? accuracy : accuracyMiss) && (
                <ListPagination
                  page={accuracyListPage}
                  pageSize={listPageSize}
                  total={accuracyListTotal}
                  onPageChange={setAccuracyListPage}
                  onPageSizeChange={(next) => {
                    setListPageSize(next);
                    setAccuracyPage(1);
                    setAccuracyMissPage(1);
                  }}
                />
              )}
            </CardContent>
          </Card>
        </>
      )}

      <ForecastSkuDetailDrawer
        versionId={versionId}
        row={selectedHorizonRow}
        horizonPlatform={selectedHorizonPlatform}
        onClose={() => {
          setSelectedHorizonRow(null);
          setSelectedHorizonPlatform('ALL');
        }}
        calibrationEditable={version.status === 'draft'}
        horizonSplitByRegion={selectedHorizonSplitByRegion}
        horizonSalesRegions={selectedHorizonSalesRegions}
        forecastMonthCount={version.stats.monthCount > 0 ? version.stats.monthCount : undefined}
      />

      <ConfirmDialog
        open={confirmKind === 'regenerate'}
        onOpenChange={(open) => {
          if (!open) setConfirmKind(null);
        }}
        title="重新全量预测"
        description={`将按最新销量重算「${version.versionName?.trim() || version.versionNo}」的系统预测，并保留已有校准值。`}
        confirmLabel="确定重算"
        loading={regenerateFullForecast.isPending}
        onConfirm={() => regenerateFullForecast.mutate()}
      />
      <ConfirmDialog
        open={confirmKind === 'delete'}
        onOpenChange={(open) => {
          if (!open) setConfirmKind(null);
        }}
        title="删除草稿"
        description={`确定删除草稿「${version.versionName || version.versionNo}」？将同步删除其预测明细与复核项，且不可恢复。`}
        confirmLabel="确定删除"
        danger
        loading={deleteDraftVersion.isPending}
        onConfirm={() => deleteDraftVersion.mutate()}
      />
      <ConfirmDialog
        open={confirmKind === 'unpublish'}
        onOpenChange={(open) => {
          if (!open) setConfirmKind(null);
        }}
        title="撤回为草稿"
        description="撤回后补货将不再使用本版，确认撤回？"
        confirmLabel="确定撤回"
        loading={unpublishVersion.isPending}
        onConfirm={() => unpublishVersion.mutate()}
      />
    </div>
  );
}
