import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DemandSourceCard } from '@/components/DemandSourceCard';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import { EffectiveForecastList } from '@/components/EffectiveForecastList';
import { ForecastStrategySection } from '@/components/ForecastStrategySection';
import { ForecastVersionStatusBadge } from '@/components/ForecastVersionStatusBadge';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import {
  buildForecastStartMonthOptions,
  FORECAST_HORIZON_MONTHS,
  formatForecastStartMonth,
} from '@/lib/forecast-horizon-meta';
import {
  formatForecastDateTime,
  formatForecastVersionListCounts,
  formatForecastVersionListMonthCount,
  isTransientGatewayError,
  mergeForecastVersionListWithStats,
  mutationErrorMessage,
  shouldLoadForecastListSecondaryQueries,
  sleep,
  buildForecastVersionDetailSearch,
  type ForecastVersionListRowWithStats,
} from '@/lib/forecast-version-utils';
import { StickyDataTable, type StickyColumnDef } from '@/components/StickyDataTable';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useResizableColumnWidths } from '@/hooks/use-resizable-column-widths';
import {
  defaultSalesForecastVersionColumnWidth,
  loadSalesForecastVersionColumnWidths,
  saveSalesForecastVersionColumnWidths,
} from '@/lib/sales-forecast-version-column-widths';

type ListTab = 'versions' | 'effective' | 'strategy';
type StatusFilter = 'all' | 'draft' | 'published' | 'archived';
type ListConfirmState =
  | { kind: 'reset' }
  | { kind: 'delete'; id: string; label: string };

const FORECAST_VERSION_COLUMNS: StickyColumnDef[] = [
  { id: 'version', label: '版本', flexGrow: true },
  { id: 'status', label: '状态' },
  { id: 'horizon', label: '开始月 / 月数' },
  { id: 'counts', label: 'SKU / 行数' },
  { id: 'creator', label: '创建人' },
  { id: 'timestamps', label: '创建 / 发布', flexGrow: true },
  { id: 'actions', label: '操作', flexGrow: true },
];

function splitGenerationSkuCodes(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\s,，;；]+/)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

const LIST_TAB_LABEL: Record<ListTab, string> = {
  versions: '版本列表',
  effective: '生效列表',
  strategy: '预测策略',
};

const LIST_TABS: ListTab[] = ['versions', 'effective', 'strategy'];

export function SalesForecastListPage() {
  const columnWidths = useResizableColumnWidths({
    storageKey: 'scm.sales-forecast.version-column-widths-v2',
    loadWidths: loadSalesForecastVersionColumnWidths,
    saveWidths: saveSalesForecastVersionColumnWidths,
    defaultColumnWidth: defaultSalesForecastVersionColumnWidth,
    maxWidth: 360,
    legacyStorageKeys: ['scm.sales-forecast.version-column-widths-v1'],
    columnIds: FORECAST_VERSION_COLUMNS.map((c) => c.id),
  });
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const listTab: ListTab =
    tabParam === 'strategy' ? 'strategy' : tabParam === 'effective' ? 'effective' : 'versions';
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [versionKeyword, setVersionKeyword] = useState('');
  const [appliedVersionKeyword, setAppliedVersionKeyword] = useState('');
  const [versionPage, setVersionPage] = useState(1);
  const [versionPageSize, setVersionPageSize] = useState(20);
  const [generationProjectGroups, setGenerationProjectGroups] = useState<string[]>([]);
  const [generationSkuCode, setGenerationSkuCode] = useState('');
  const [generationStartMonth, setGenerationStartMonth] = useState(() => formatForecastStartMonth());
  const startMonthOptions = useMemo(() => buildForecastStartMonthOptions(), []);
  const [baselineProgress, setBaselineProgress] = useState<string | null>(null);
  const [generationSummary, setGenerationSummary] = useState<string | null>(null);
  const [existingFormalNotice, setExistingFormalNotice] = useState<{
    versionId: string;
    label: string;
    status: string;
    kind: 'already_exists' | 'require_unpublish';
  } | null>(null);
  const [excludeAccessories, setExcludeAccessories] = useState(true);
  const [confirmState, setConfirmState] = useState<ListConfirmState | null>(null);
  const isBacktestStartMonth = generationStartMonth < formatForecastStartMonth();
  const isFormalStartMonth = !isBacktestStartMonth;

  useEffect(() => {
    if (!isFormalStartMonth) return;
    setGenerationProjectGroups([]);
    setGenerationSkuCode('');
  }, [isFormalStartMonth, generationStartMonth]);

  useEffect(() => {
    setExistingFormalNotice(null);
    setGenerationSummary(null);
  }, [generationStartMonth]);

  const generationSkuCodes = useMemo(
    () => splitGenerationSkuCodes(generationSkuCode),
    [generationSkuCode],
  );

  const versionListParams = {
    page: versionPage,
    pageSize: versionPageSize,
    status: statusFilter === 'all' ? undefined : statusFilter,
    q: appliedVersionKeyword.trim() || undefined,
  } as const;

  const {
    data: metaPage,
    isLoading,
    isSuccess: metaListReady,
  } = useQuery({
    queryKey: [
      'sales-forecast-versions',
      'meta',
      versionPage,
      versionPageSize,
      statusFilter,
      appliedVersionKeyword,
    ],
    queryFn: () =>
      api.getSalesForecastVersions({
        ...versionListParams,
        includeStats: false,
      }),
    staleTime: 30_000,
    refetchInterval: (query) => {
      const rows = query.state.data?.items ?? [];
      return rows.some(
        (v) => v.pipelineStatus === 'generating' || v.pipelineStatus === 'landing',
      )
        ? 5000
        : false;
    },
  });

  const { data: statsPage } = useQuery({
    queryKey: [
      'sales-forecast-versions',
      'stats',
      'list',
      versionPage,
      versionPageSize,
      statusFilter,
      appliedVersionKeyword,
    ],
    queryFn: () =>
      api.getSalesForecastVersions({
        ...versionListParams,
        includeStats: true,
        statsScope: 'list',
      }),
    enabled: shouldLoadForecastListSecondaryQueries(metaListReady),
    staleTime: 30_000,
    refetchInterval: (query) => {
      const rows = query.state.data?.items ?? metaPage?.items ?? [];
      return rows.some(
        (v) => v.pipelineStatus === 'generating' || v.pipelineStatus === 'landing',
      )
        ? 5000
        : false;
    },
  });

  const versions = useMemo(
    () => mergeForecastVersionListWithStats(metaPage?.items ?? [], statsPage?.items),
    [metaPage?.items, statsPage?.items],
  );
  const total = metaPage?.total ?? 0;
  const secondaryQueriesEnabled = shouldLoadForecastListSecondaryQueries(metaListReady);

  const legacyTab = searchParams.get('tab');
  const needsLegacyDraft =
    legacyTab === 'publish' || searchParams.get('calibrationImport') === '1';

  const { data: formalMonthProbe } = useQuery({
    queryKey: ['sales-forecast-versions', 'formal-month-probe', generationStartMonth],
    queryFn: () =>
      api.getSalesForecastVersions({
        page: 1,
        pageSize: 10,
        startMonth: generationStartMonth,
      }),
    enabled: isFormalStartMonth && secondaryQueriesEnabled,
    staleTime: 15_000,
  });
  const existingFormalVersion = useMemo(() => {
    if (!isFormalStartMonth) return null;
    const active = formalMonthProbe?.items.filter(
      (item) => item.status === 'draft' || item.status === 'published',
    );
    if (!active?.length) return null;
    return (
      active.find((item) => item.status === 'draft') ??
      active.find((item) => item.status === 'published') ??
      active[0] ??
      null
    );
  }, [formalMonthProbe?.items, isFormalStartMonth]);

  const { data: latestPublishedPage, isSuccess: latestPublishedReady } = useQuery({
    queryKey: ['sales-forecast-versions', 'latest-published'],
    queryFn: () =>
      api.getSalesForecastVersions({ status: 'published', page: 1, pageSize: 1 }),
    enabled: secondaryQueriesEnabled,
    staleTime: 30_000,
  });
  const latestPublishedVersion = latestPublishedPage?.items?.[0];
  const publishedTotal = latestPublishedPage?.total ?? 0;

  const { data: legacyDraftPage, isFetched: legacyDraftFetched } = useQuery({
    queryKey: ['sales-forecast-versions', 'legacy-draft'],
    queryFn: () => api.getSalesForecastVersions({ status: 'draft', page: 1, pageSize: 1 }),
    enabled: needsLegacyDraft,
    staleTime: 30_000,
  });

  useEffect(() => {
    setVersionPage(1);
  }, [statusFilter, appliedVersionKeyword]);

  useEffect(() => {
    if (!legacyTab || legacyTab === 'strategy' || legacyTab === 'versions' || legacyTab === 'effective') return;
    if (legacyTab === 'publish') {
      if (!legacyDraftFetched) return;
      const draft = legacyDraftPage?.items?.[0];
      if (draft) {
        navigate(`/data/forecast/${draft.id}?view=review`, { replace: true });
        return;
      }
      setSearchParams({}, { replace: true });
      return;
    }
    if (legacyTab === 'insights') {
      if (!latestPublishedReady) return;
      const published = latestPublishedPage?.items?.[0];
      if (published) {
        navigate(`/data/forecast/${published.id}?view=accuracy`, { replace: true });
        return;
      }
      setSearchParams({}, { replace: true });
      return;
    }
    if (legacyTab === 'generate') {
      setSearchParams({}, { replace: true });
    }
  }, [
    legacyTab,
    legacyDraftFetched,
    legacyDraftPage,
    latestPublishedReady,
    latestPublishedPage,
    navigate,
    setSearchParams,
  ]);

  useEffect(() => {
    if (searchParams.get('calibrationImport') !== '1') return;
    if (!legacyDraftFetched) return;
    const draft = legacyDraftPage?.items?.[0];
    if (draft) {
      navigate(`/data/forecast/${draft.id}?view=review&calibrationImport=1`, { replace: true });
      return;
    }
    setSearchParams((prev) => {
      prev.delete('calibrationImport');
      return prev;
    }, { replace: true });
  }, [searchParams, legacyDraftFetched, legacyDraftPage, navigate, setSearchParams]);

  const generateBaseline = useMutation({
    mutationFn: async () => {
      setBaselineProgress(null);
      setExistingFormalNotice(null);
      if (isFormalStartMonth && existingFormalVersion) {
        return {
          async: false as const,
          action: 'open_existing' as const,
          version: existingFormalVersion,
        };
      }
      const initial = await api.generateSalesForecastBaseline({
        projectGroups:
          isBacktestStartMonth && generationProjectGroups.length
            ? generationProjectGroups
            : undefined,
        skuCode: isBacktestStartMonth && generationSkuCode.trim() ? generationSkuCode.trim() : undefined,
        monthCount: FORECAST_HORIZON_MONTHS,
        startMonth: generationStartMonth,
        excludeAccessories,
      });

      if (!initial.async) {
        return initial;
      }

      const platformCount = initial.platformCount ?? 5;
      const runningProgress = `后台生成中：约 ${initial.estimatedForecastRows.toLocaleString()} 行（${initial.activeSkuCount.toLocaleString()} SKU × ${initial.monthCount} 月 × ${platformCount} 平台）。请勿再次全量生成。`;
      setBaselineProgress(runningProgress);

      let gatewayBlips = 0;
      for (let attempt = 0; attempt < 600; attempt++) {
        await sleep(attempt < 5 ? 2000 : 5000);
        let task;
        try {
          task = await api.getSalesForecastBaselineTask(initial.taskRunId);
        } catch (err) {
          if (!isTransientGatewayError(err)) throw err;
          gatewayBlips += 1;
          setBaselineProgress(
            `${runningProgress}状态查询被网关打断 ${gatewayBlips} 次，任务仍在后台写入，继续等待…`,
          );
          continue;
        }
        if (task.status === 'running') {
          if (gatewayBlips > 0) {
            gatewayBlips = 0;
            setBaselineProgress(runningProgress);
          }
          continue;
        }
        if (task.status === 'failed') {
          throw new Error(task.errorMessage ?? '后台生成失败');
        }
        if (task.result) {
          setBaselineProgress(null);
          return task.result;
        }
        throw new Error('后台任务已完成但未返回结果');
      }

      throw new Error('等待后台生成超时。任务可能仍在写入，请稍后刷新版本列表，不要再次全量生成');
    },
    onSuccess: async (data) => {
      setBaselineProgress(null);
      if ('action' in data && data.action === 'open_existing') {
        const label =
          data.version.versionName?.trim() ||
          data.version.versionNo?.trim() ||
          generationStartMonth;
        setExistingFormalNotice({
          versionId: data.version.id,
          label,
          status: data.version.status,
          kind: data.version.status === 'published' ? 'require_unpublish' : 'already_exists',
        });
        setGenerationSummary(null);
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] }),
          qc.invalidateQueries({ queryKey: ['sales-forecast-version'] }),
        ]);
        return;
      }
      const rowInfo = `${data.forecastRows.toLocaleString()} 行预测`;
      const platformInfo = data.platformsGenerated?.length
        ? `（${data.platformsGenerated.length} 个平台）`
        : '';
      const name =
        data.version.versionName?.trim() || data.version.versionNo?.trim() || generationStartMonth;
      setExistingFormalNotice(null);
      setGenerationSummary(`已生成 ${name}：${rowInfo}${platformInfo}`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] }),
        qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] }),
        qc.invalidateQueries({ queryKey: ['sales-forecast-version'] }),
        qc.invalidateQueries({ queryKey: ['sales-forecast-version-summary'] }),
        qc.invalidateQueries({ queryKey: ['sales-forecasts'] }),
        qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] }),
        qc.invalidateQueries({ queryKey: ['sales-forecast-review-stats'] }),
      ]);
      navigate(
        `/data/forecast/${data.version.id}${buildForecastVersionDetailSearch({
          view: 'review',
        })}`,
      );
    },
    onError: (err) => {
      setBaselineProgress(null);
      const versionId =
        err && typeof err === 'object' && 'versionId' in err
          ? String((err as { versionId?: string }).versionId ?? '')
          : '';
      const status =
        err && typeof err === 'object' && 'status' in err
          ? Number((err as { status?: number }).status)
          : undefined;
      if (status === 409 && versionId) {
        setExistingFormalNotice({
          versionId,
          label: generationStartMonth,
          status: 'published',
          kind: 'require_unpublish',
        });
        setGenerationSummary(null);
      }
    },
  });

  const resetAllForecast = useMutation({
    mutationFn: () => api.resetAllSalesForecastData(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
      qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-review-stats'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-trends-horizon'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-accuracy'] });
    },
  });

  const deleteDraftVersion = useMutation({
    mutationFn: (id: string) => api.deleteSalesForecastVersion(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales-forecast-versions'] });
      qc.invalidateQueries({ queryKey: ['sales-forecasts'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-review-items'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-review-stats'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-horizon'] });
      qc.invalidateQueries({ queryKey: ['sales-forecast-accuracy'] });
    },
  });

  const setListTab = (tab: ListTab) => {
    if (tab === 'versions') {
      setSearchParams({});
    } else {
      setSearchParams({ tab });
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader title="销售预测管理">
        <div className="flex flex-wrap items-center gap-2">
          {latestPublishedVersion ? (
            <span className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-xs text-text-sub">
              补货口径：{publishedTotal > 1
                ? `${publishedTotal} 个已发布版本 · 同 SKU 取最新发布`
                : latestPublishedVersion.versionNo}
            </span>
          ) : latestPublishedReady ? (
            <span className="inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-xs text-amber-800 dark:text-amber-200">
              尚无已发布版本，补货未挂载预测
            </span>
          ) : null}
          {listTab === 'versions' && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                document.getElementById('forecast-generate-section')?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start',
                });
              }}
            >
              去生成
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={resetAllForecast.isPending}
            onClick={() => setConfirmState({ kind: 'reset' })}
          >
            {resetAllForecast.isPending ? '清空中…' : '清空预测数据'}
          </Button>
        </div>
      </PageHeader>

      <DemandSourceCard defaultCollapsed />

      <div className="flex flex-wrap gap-2">
        {LIST_TABS.map((tab) => (
          <Button
            key={tab}
            variant={listTab === tab ? 'default' : 'outline'}
            size="sm"
            onClick={() => setListTab(tab)}
          >
            {LIST_TAB_LABEL[tab]}
          </Button>
        ))}
      </div>

      {listTab === 'versions' && (
        <>
          <Card id="forecast-generate-section" className="border-primary/20 shadow-card">
            <CardHeader className="space-y-1 pb-3">
              <CardTitle>生成草稿</CardTitle>
              <p className="text-sm text-text-sub">
                选择开始月生成 6 个月预测 · 名称格式 <span className="font-mono">yyyy-mm-序号</span>
                （如 2026-12-001）
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1 text-sm">
                  <span className="text-text-sub">开始月</span>
                  <select
                    className="flex h-9 w-full rounded-md border border-border bg-card px-2 text-sm"
                    value={generationStartMonth}
                    onChange={(e) => {
                      setGenerationStartMonth(e.target.value);
                      generateBaseline.reset();
                    }}
                  >
                    {startMonthOptions.map((month) => (
                      <option key={month} value={month}>
                        {month}
                        {month === formatForecastStartMonth()
                          ? '（当月 · 正式）'
                          : month > formatForecastStartMonth()
                            ? '（正式）'
                            : '（回测）'}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="space-y-1 text-sm">
                  <span className="text-text-sub">预测周期</span>
                  <div className="flex h-9 items-center rounded-md border border-border bg-muted/40 px-3 text-text-main">
                    固定 6 个月
                  </div>
                </div>
                <div className="space-y-1 text-sm">
                  <span className="text-text-sub">范围</span>
                  <div className="flex h-9 items-center rounded-md border border-border bg-muted/40 px-3 text-text-main">
                    {isFormalStartMonth ? '全平台 · 全量 SKU' : '回测可筛项目组 / SKU'}
                  </div>
                </div>
                <label className="flex h-full items-end gap-2 pb-1 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={excludeAccessories}
                    onChange={(e) => {
                      setExcludeAccessories(e.target.checked);
                      generateBaseline.reset();
                    }}
                  />
                  <span className="text-text-sub">不含配件</span>
                </label>
              </div>

              {isBacktestStartMonth ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-sm">
                    <span className="text-text-sub">项目组（可多选，不选为全部）</span>
                    <ProjectGroupSearchSelect
                      value={generationProjectGroups}
                      onChange={(next) => {
                        setGenerationProjectGroups(next);
                        generateBaseline.reset();
                      }}
                      placeholder="搜索项目组…"
                    />
                  </label>
                  <label className="space-y-1 text-sm">
                    <span className="text-text-sub">SKU（可选，可多个）</span>
                    <Input
                      placeholder="多个用逗号或空格分隔"
                      className="h-9 w-full"
                      value={generationSkuCode}
                      onChange={(e) => {
                        setGenerationSkuCode(e.target.value);
                        generateBaseline.reset();
                      }}
                    />
                  </label>
                </div>
              ) : null}

              {(existingFormalVersion || existingFormalNotice) && isFormalStartMonth ? (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 text-sm">
                      <p className="font-medium text-text-main">
                        {(existingFormalNotice ?? existingFormalVersion)?.status === 'published' ||
                        existingFormalNotice?.kind === 'require_unpublish'
                          ? `${generationStartMonth} 已有已发布正式版，不会再次生成`
                          : `${generationStartMonth} 已有正式草稿，不会再次生成`}
                      </p>
                      <p className="text-text-sub">
                        版本{' '}
                        <span className="font-mono text-text-main">
                          {existingFormalNotice?.label ||
                            existingFormalVersion?.versionName ||
                            existingFormalVersion?.versionNo ||
                            generationStartMonth}
                        </span>
                        。如需刷新系统预测，请进入该版本详情「重新全量预测」（会二次确认）。
                        {(existingFormalNotice?.kind === 'require_unpublish' ||
                          existingFormalVersion?.status === 'published') &&
                          ' 已发布版本须先撤回为草稿后再改。'}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const id =
                          existingFormalNotice?.versionId || existingFormalVersion?.id;
                        if (!id) return;
                        navigate(
                          `/data/forecast/${id}${buildForecastVersionDetailSearch({
                            view: 'review',
                          })}`,
                        );
                      }}
                    >
                      去查看
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-text-sub">
                  {isFormalStartMonth
                    ? '正式月每个开始月仅一版；若已存在则提示去查看，不会重复生成。'
                    : '回测月可多份试算，仅供准确率复盘，不进补货。'}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {isFormalStartMonth && existingFormalVersion ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      navigate(
                        `/data/forecast/${existingFormalVersion.id}${buildForecastVersionDetailSearch({
                          view: 'review',
                        })}`,
                      );
                    }}
                  >
                    去查看已有版本
                  </Button>
                ) : (
                  <Button
                    disabled={generateBaseline.isPending}
                    onClick={() => {
                      generateBaseline.reset();
                      generateBaseline.mutate();
                    }}
                  >
                    {generateBaseline.isPending
                      ? '生成中…'
                      : isFormalStartMonth
                        ? '生成正式月草稿'
                        : generationSkuCodes.length > 1
                          ? `生成 ${generationSkuCodes.length} 个 SKU`
                          : generationSkuCodes.length === 1
                            ? '生成单 SKU'
                            : '生成回测草稿'}
                  </Button>
                )}
                <details className="text-xs text-text-sub">
                  <summary className="cursor-pointer text-text-main">规则说明</summary>
                  <div className="mt-2 max-w-2xl space-y-1 leading-relaxed">
                    <p>正式月：全平台全量；再次点生成不重复建版。重算请在版本详情「重新全量预测」。</p>
                    <p>回测月：可筛项目组/SKU；不可发布、不占正式月名额。</p>
                  </div>
                </details>
              </div>

              {baselineProgress && <p className="text-sm text-text-sub">{baselineProgress}</p>}
              {generationSummary && !generateBaseline.isPending && (
                <p className="text-sm text-primary">{generationSummary}</p>
              )}
              {generateBaseline.isError &&
                !(
                  generateBaseline.error &&
                  typeof generateBaseline.error === 'object' &&
                  'status' in generateBaseline.error &&
                  Number((generateBaseline.error as { status?: number }).status) === 409
                ) && (
                  <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                    {mutationErrorMessage(generateBaseline.error)}
                  </div>
                )}
              {resetAllForecast.isSuccess && (
                <p className="text-xs text-text-sub">
                  已清空：版本 {resetAllForecast.data.deleted.versions} · 预测行{' '}
                  {resetAllForecast.data.deleted.forecastMonthly} · 复核{' '}
                  {resetAllForecast.data.deleted.reviewItems}
                </p>
              )}
              {resetAllForecast.isError && (
                <p className="text-xs text-destructive">{mutationErrorMessage(resetAllForecast.error)}</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <CardTitle>预测版本</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                {(['all', 'draft', 'published', 'archived'] as StatusFilter[]).map((filter) => (
                  <Button
                    key={filter}
                    size="sm"
                    variant={statusFilter === filter ? 'default' : 'outline'}
                    onClick={() => setStatusFilter(filter)}
                  >
                    {filter === 'all'
                      ? '全部'
                      : filter === 'draft'
                        ? '草稿'
                        : filter === 'published'
                          ? '已发布'
                          : '已归档'}
                  </Button>
                ))}
                <Button variant="ghost" size="sm" className="h-8" onClick={() => columnWidths.resetWidths()}>
                  重置列宽
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <ListSearchBar
                keyword={versionKeyword}
                onKeywordChange={setVersionKeyword}
                onSearch={() => {
                  setAppliedVersionKeyword(versionKeyword.trim());
                  setVersionPage(1);
                }}
                placeholder="版本号 / 名称 / 站点"
              />
              {deleteDraftVersion.isError && (
                <p className="mb-3 text-sm text-destructive">
                  {mutationErrorMessage(deleteDraftVersion.error)}
                </p>
              )}
              {isLoading ? (
                <p className="text-sm text-text-sub">加载中…</p>
              ) : (
                <StickyDataTable
                  columns={FORECAST_VERSION_COLUMNS}
                  items={versions}
                  rowKey={(version) => version.id}
                  frozenColumnIds={['version']}
                  getWidth={columnWidths.getWidth}
                  onResizeStart={columnWidths.onResizeStart}
                  layoutKey={columnWidths.layoutKey}
                  emptyLabel="暂无预测版本，请先生成草稿。"
                  renderCell={(version, columnId) =>
                    renderForecastVersionCell(version, columnId, {
                      deleting:
                        deleteDraftVersion.isPending &&
                        deleteDraftVersion.variables === version.id,
                      onDelete: (id) => {
                        const label = version.versionName || version.versionNo || id;
                        setConfirmState({ kind: 'delete', id, label });
                      },
                    })
                  }
                />
              )}
              {!isLoading && total > 0 && (
                <ListPagination
                  page={versionPage}
                  pageSize={versionPageSize}
                  total={total}
                  onPageChange={setVersionPage}
                  onPageSizeChange={(next) => {
                    setVersionPageSize(next);
                    setVersionPage(1);
                  }}
                />
              )}
            </CardContent>
          </Card>
        </>
      )}

      {listTab === 'effective' && <EffectiveForecastList />}

      {listTab === 'strategy' && <ForecastStrategySection active />}

      <ConfirmDialog
        open={confirmState?.kind === 'reset'}
        onOpenChange={(open) => {
          if (!open) setConfirmState(null);
        }}
        title="清空预测数据"
        description="将删除全部预测版本、明细、复核项、准确率记录与趋势系数缓存。销量历史不受影响。"
        confirmLabel="确定清空"
        danger
        loading={resetAllForecast.isPending}
        onConfirm={() => resetAllForecast.mutate()}
      />
      <ConfirmDialog
        open={confirmState?.kind === 'delete'}
        onOpenChange={(open) => {
          if (!open) setConfirmState(null);
        }}
        title="删除草稿"
        description={
          confirmState?.kind === 'delete'
            ? `确定删除草稿「${confirmState.label}」？将同步删除其预测明细与复核项，且不可恢复。`
            : undefined
        }
        confirmLabel="确定删除"
        danger
        loading={deleteDraftVersion.isPending}
        onConfirm={() => {
          if (confirmState?.kind === 'delete') deleteDraftVersion.mutate(confirmState.id);
        }}
      />
    </div>
  );
}

function renderForecastVersionCell(
  version: ForecastVersionListRowWithStats,
  columnId: string,
  opts: {
    deleting?: boolean;
    onDelete?: (id: string) => void;
  },
) {
  const scopeLabel =
    version.versionName && version.versionName !== version.versionNo
      ? version.versionName
      : null;
  const detailSearch = buildForecastVersionDetailSearch({
    platform: version.generationPlatform,
  });
  const reviewSearch = buildForecastVersionDetailSearch({
    view: 'review',
    platform: version.generationPlatform,
  });
  const accuracySearch = buildForecastVersionDetailSearch({ view: 'accuracy' });
  const monthCountLabel = formatForecastVersionListMonthCount(version);

  switch (columnId) {
    case 'version':
      return scopeLabel ? (
        <>
          <p className="font-mono text-sm font-medium text-text-main">{scopeLabel}</p>
          <p className="font-mono text-xs text-text-sub">{version.versionNo}</p>
        </>
      ) : (
        <p className="font-mono text-sm font-medium">{version.versionNo}</p>
      );
    case 'status':
      return <ForecastVersionStatusBadge status={version.status} />;
    case 'horizon':
      return (
        <span className="font-numeric tabular-nums">
          <span>{version.startMonth ?? '—'}</span>
          <span className="text-text-sub">
            {' · '}
            {monthCountLabel} 月
            {!version.statsPending &&
            version.stats.monthCount &&
            version.stats.monthCount !== 6
              ? '（历史周期）'
              : ''}
          </span>
        </span>
      );
    case 'counts':
      return (
        <span
          className={
            version.statsPending
              ? 'font-numeric tabular-nums text-text-sub'
              : 'font-numeric tabular-nums'
          }
        >
          {formatForecastVersionListCounts(version)}
        </span>
      );
    case 'creator':
      return <span className="text-sm text-text-sub">{version.createdByName ?? '—'}</span>;
    case 'timestamps':
      return (
        <div className="text-sm text-text-sub">
          <p>创建 {formatForecastDateTime(version.createdAt)}</p>
          {version.publishedAt ? <p>发布 {formatForecastDateTime(version.publishedAt)}</p> : null}
        </div>
      );
    case 'actions':
      return (
        <div className="flex flex-wrap gap-2">
          <Link
            to={`/data/forecast/${version.id}${detailSearch}`}
            className="text-sm text-primary hover:underline"
          >
            查看
          </Link>
          {version.status === 'draft' ? (
            <Link
              to={`/data/forecast/${version.id}${reviewSearch}`}
              className="text-sm text-primary hover:underline"
            >
              去复核
            </Link>
          ) : null}
          {version.status === 'draft' && opts.onDelete ? (
            <button
              type="button"
              className="text-sm text-destructive hover:underline disabled:opacity-50"
              disabled={opts.deleting}
              onClick={() => opts.onDelete?.(version.id)}
            >
              {opts.deleting ? '删除中…' : '删除'}
            </button>
          ) : null}
          {version.status === 'draft' ||
          version.status === 'published' ||
          version.status === 'archived' ? (
            <Link
              to={`/data/forecast/${version.id}${accuracySearch}`}
              className="text-sm text-primary hover:underline"
            >
              复盘
            </Link>
          ) : null}
        </div>
      );
    default:
      return null;
  }
}
