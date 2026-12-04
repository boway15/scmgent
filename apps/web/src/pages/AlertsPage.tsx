import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/PageHeader';
import { QueryErrorFallback } from '@/components/QueryErrorFallback';
import { ListPagination } from '@/components/ListPagination';
import { ProductScopeSwitch } from '@/components/ProductScopeSwitch';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import { Input } from '@/components/ui/input';
import {
  INVENTORY_RISK_SCENES,
  PRICE_REASON_LABEL,
} from '@/lib/inventory-risk-scenes';
import { useInventoryProjectGroupsParam } from '@/lib/inventory-project-groups-url';
import { useProductScope } from '@/lib/product-scope';
import { cn } from '@/lib/utils';
import {
  orderRecommendationFields,
  RECOMMEND_EMPTY,
  shipRecommendationFields,
  type RecommendationTriple,
} from '@/lib/alert-recommendation-display';
import { downloadAlertListCsv } from '@/lib/alert-list-csv';
import { PublishedForecastDrawer } from '@/components/PublishedForecastDrawer';
import { InventoryPoolsSkuDrawer } from '@/components/InventoryPoolsSkuDrawer';
import { formatCoverageBasis, networkTransferTotal, unitShareQty } from '@/lib/alert-list-view';
import { useMyMenus, useCurrentUser } from '@/hooks/useAuth';
import { canAccessPath, flattenMenuPaths } from '@/lib/menu-utils';

function QtyCell({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="text-text-hint">—</span>;
  return <>{value.toLocaleString()}</>;
}

function SalesQtyCells({
  d7,
  d14,
  d30,
  className,
  firstClassName,
}: {
  d7: number | null | undefined;
  d14: number | null | undefined;
  d30: number | null | undefined;
  className: string;
  firstClassName?: string;
}) {
  return (
    <>
      <td className={firstClassName ?? className}>
        <QtyCell value={d7} />
      </td>
      <td className={className}>
        <QtyCell value={d14} />
      </td>
      <td className={className}>
        <QtyCell value={d30} />
      </td>
    </>
  );
}

function GapCell({ value, covered }: { value: number | null | undefined; covered?: boolean }) {
  if (covered) {
    return (
      <span className="text-text-hint" title="窗口内在库已覆盖">
        0
      </span>
    );
  }
  if (value != null && value > 0) {
    return <span className="font-medium tabular-nums text-primary">{value.toLocaleString()}</span>;
  }
  return <QtyCell value={value} />;
}

function CategoryCell({
  action,
  priceReason,
  hasShippableLots,
  hasUnallocatedLocal,
  onHandAlreadyOut,
}: {
  action: string | null | undefined;
  priceReason?: string | null;
  hasShippableLots?: boolean;
  hasUnallocatedLocal?: boolean;
  onHandAlreadyOut?: boolean;
}) {
  const hints: string[] = [];
  if (onHandAlreadyOut && action && action !== 'stockout_now') {
    hints.push('在库已断');
  }
  if (
    (action === 'stockout_imminent' || action === 'price') &&
    priceReason &&
    priceReason !== 'already_out'
  ) {
    hints.push(PRICE_REASON_LABEL[priceReason] ?? priceReason);
  }
  if ((action === 'ship_urgent' || action === 'ship') && !hasShippableLots) {
    hints.push('暂无可发，等完工');
  }
  if (hasUnallocatedLocal) hints.push('有未定仓未发');
  const tip = hints.length ? hints.join('；') : undefined;

  return (
    <span className="inline-flex max-w-[5.5rem] flex-col gap-0.5" title={tip}>
      {action ? (
        <span className="truncate rounded bg-muted px-1 py-0.5 text-xs font-medium leading-none text-text-main">
          {ACTION_LABEL[action] ?? action}
        </span>
      ) : (
        <span className="text-text-hint">—</span>
      )}
      {hints[0] ? (
        <span className="truncate text-[10px] leading-none text-text-hint">{hints[0]}</span>
      ) : null}
    </span>
  );
}

const alertTableWrap =
  'max-h-[min(70vh,720px)] overflow-auto overscroll-contain rounded-md border border-border [scrollbar-gutter:stable]';
/** 文本列左对齐；数字/日期列右对齐；内边距收紧减少左侧留白 */
const alertThText =
  'border-l border-border whitespace-nowrap px-1.5 py-1 text-left align-bottom text-xs font-normal text-text-sub';
const alertThNum =
  'border-l border-border min-w-[3.25rem] whitespace-nowrap px-1.5 py-1 text-right align-bottom text-xs font-normal text-text-sub';
const alertThDate = cn(alertThNum, 'min-w-[4.25rem]');
const alertThBool = cn(alertThNum, 'min-w-[2.25rem] text-center');
const alertThGroup =
  'border-l border-border whitespace-nowrap px-1.5 py-1 text-center text-xs font-medium text-text-main';
const alertTd = 'border-l border-border/50 px-1.5 py-1 align-middle';
const alertTdText = cn(alertTd, 'text-left text-text-main');
const alertTdNum = cn(alertTd, 'text-right tabular-nums font-numeric text-text-main');
const alertTdDate = cn(alertTd, 'min-w-[4.25rem] text-right font-mono text-xs tabular-nums text-text-main');
const alertTdBool = cn(alertTd, 'min-w-[2.25rem] text-center');
const alertTr = 'group border-b border-border/50 hover:bg-muted';
/** 冻结列必须用不透明底，否则横滑会叠字 */
const stickySkuTh =
  'sticky left-0 top-0 z-40 min-w-[7rem] border-r border-border bg-muted px-1.5 py-1 text-left align-bottom text-xs font-normal text-text-sub shadow-[4px_0_8px_-4px_rgba(0,0,0,0.15)]';
const stickySkuTd =
  'sticky left-0 z-20 min-w-[7rem] border-r border-border bg-card px-1.5 py-1 font-mono text-sm text-text-main shadow-[4px_0_8px_-4px_rgba(0,0,0,0.15)] group-hover:bg-muted';
const stickyActionsTh =
  'sticky right-0 top-0 z-40 min-w-[9.5rem] border-l border-border bg-muted px-1.5 py-1 text-left align-bottom text-xs font-normal text-text-sub shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.15)]';
const stickyActionsTd =
  'sticky right-0 z-20 min-w-[9.5rem] border-l border-border bg-card px-1.5 py-1 align-middle shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.15)] group-hover:bg-muted';
const actionLink =
  'text-left text-text-sub hover:text-primary hover:underline disabled:opacity-50';
const actionLinkPrimary = 'text-left font-medium text-primary hover:underline disabled:opacity-50';

function DateCell({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="text-text-hint">—</span>;
  /** 表内显示 MM-DD，完整日期放 title，缩短列宽更齐 */
  const short = value.length >= 10 ? value.slice(5, 10) : value;
  return <span title={value}>{short}</span>;
}

function YesNoCell({ value }: { value: boolean }) {
  return <span className={cn(value && 'font-medium text-primary')}>{value ? '是' : '否'}</span>;
}

function RecommendDateCell({ value }: { value: string }) {
  if (!value || value === RECOMMEND_EMPTY || value === '-') {
    return <span className="text-text-hint">—</span>;
  }
  if (value === '立即') return <span className="font-medium text-primary">立即</span>;
  const short = value.length >= 10 ? value.slice(5, 10) : value;
  return <span title={value}>{short}</span>;
}

function RecommendQtyCell({ value }: { value: string }) {
  if (value === '-' || value === RECOMMEND_EMPTY || !value) {
    return <span className="text-text-hint">—</span>;
  }
  return <span className="font-medium tabular-nums text-primary">{value}</span>;
}

function RecommendationCells({ rec }: { rec: RecommendationTriple }) {
  return (
    <>
      <td className={alertTdBool}>
        <YesNoCell value={rec.yes} />
      </td>
      <td className={alertTdDate}>
        <RecommendDateCell value={rec.date} />
      </td>
      <td className={alertTdNum}>
        <RecommendQtyCell value={rec.qty} />
      </td>
    </>
  );
}

const ACTION_LABEL = Object.fromEntries(INVENTORY_RISK_SCENES.map((item) => [item.view, item.label]));

type AlertItem = Awaited<ReturnType<typeof api.getAlerts>>['items'][number];

type SkuDetailDrawerTarget = {
  skuId: string;
  skuCode: string;
  skuName: string;
  localQty: number;
  inTransitQty: number;
  overseasQty: number;
};

function skuDetailDrawerTarget(row: AlertItem): SkuDetailDrawerTarget {
  return {
    skuId: row.skuId,
    skuCode: row.skuCode,
    skuName: row.skuName?.trim() || row.skuCode,
    localQty: row.networkLocalQty ?? 0,
    inTransitQty: row.networkInTransitQty ?? 0,
    overseasQty: row.networkOverseasQty ?? 0,
  };
}

function SkuCodeButton({ skuCode, onClick }: { skuCode: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="font-mono text-left text-primary hover:underline"
      title="查看库存明细"
      onClick={onClick}
    >
      {skuCode}
    </button>
  );
}

type RecommendFilterValue = '' | 'yes' | 'no';

function parseRecommendParam(raw: string | null): RecommendFilterValue {
  if (raw === 'yes' || raw === 'no') return raw;
  return '';
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  options: readonly string[];
  allLabel: string;
}) {
  return (
    <label className="flex items-center gap-1.5 text-sm text-text-sub">
      <span className="shrink-0">{label}</span>
      <select
        className="h-9 min-w-[7.5rem] rounded-md border border-border bg-card px-2 text-sm text-text-main"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{allLabel}</option>
        {options.map((code) => (
          <option key={code} value={code}>
            {code}
          </option>
        ))}
      </select>
    </label>
  );
}

function RecommendFilterSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: RecommendFilterValue;
  onChange: (next: RecommendFilterValue) => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-sm text-text-sub">
      <span className="shrink-0">{label}</span>
      <select
        className="h-9 min-w-[5.5rem] rounded-md border border-border bg-card px-2 text-sm text-text-main"
        value={value}
        onChange={(event) => onChange(parseRecommendParam(event.target.value))}
      >
        <option value="">全部</option>
        <option value="yes">是</option>
        <option value="no">否</option>
      </select>
    </label>
  );
}

export function AlertsPage() {
  const { productScope } = useProductScope();
  const { data: menus = [] } = useMyMenus();
  const { data: user } = useCurrentUser();
  const menuPaths = flattenMenuPaths(menus);
  const canAddReplenish = user
    ? canAccessPath('/pmc/suggestions', menuPaths, user.role.code)
    : false;
  const canAddTransfer = user
    ? canAccessPath('/pmc/transfer-suggestions', menuPaths, user.role.code) || canAddReplenish
    : false;
  const [params, setParams] = useSearchParams();
  const view = params.get('view');
  const scene = INVENTORY_RISK_SCENES.find((item) => item.view === view);
  const listView = scene?.view ?? 'all';
  const grain = params.get('grain') === 'sku' ? 'sku' : 'warehouse';
  const suggestOrder = parseRecommendParam(params.get('suggestOrder'));
  const suggestShip = parseRecommendParam(params.get('suggestShip'));
  const fulfillmentRegion = params.get('region')?.trim() ?? '';
  const { projectGroups, setProjectGroups } = useInventoryProjectGroupsParam();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [exporting, setExporting] = useState(false);
  const [actionHint, setActionHint] = useState<string | null>(null);
  const [hintKind, setHintKind] = useState<'replenish' | 'transfer'>('replenish');
  const [addingSkuId, setAddingSkuId] = useState<string | null>(null);
  const [forecastSku, setForecastSku] = useState<ForecastDrawerTarget | null>(null);
  const [detailSku, setDetailSku] = useState<SkuDetailDrawerTarget | null>(null);
  const [addingAction, setAddingAction] = useState<'replenish' | 'transfer' | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  const summary = useQuery({
    queryKey: ['inventory-risk-counts', productScope],
    queryFn: () => api.getAlertSummary({ productScope }),
    staleTime: 60_000,
  });

  const fulfillmentRegions = useQuery({
    queryKey: ['alert-fulfillment-regions'],
    queryFn: () => api.getAlertFulfillmentRegions(),
    staleTime: 10 * 60_000,
  });

  const list = useQuery({
    queryKey: [
      'alerts',
      page,
      pageSize,
      appliedKeyword,
      productScope,
      listView,
      grain,
      suggestOrder,
      suggestShip,
      fulfillmentRegion,
      projectGroups.join(','),
    ],
    queryFn: () =>
      api.getAlerts({
        page,
        pageSize,
        q: appliedKeyword || undefined,
        resolved: 'open',
        productScope,
        view: listView,
        grain,
        suggestOrder: suggestOrder || undefined,
        suggestShip: suggestShip || undefined,
        fulfillmentRegion: fulfillmentRegion || undefined,
        projectGroups: projectGroups.length ? projectGroups : undefined,
      }),
    staleTime: 60_000,
    placeholderData: (previousData, previousQuery) => {
      if (previousQuery?.queryKey[6] !== grain) return undefined;
      return previousData;
    },
  });

  const [detectHint, setDetectHint] = useState<string | null>(null);

  const runAlert = useMutation({
    mutationFn: async () => {
      const started = await api.runStockAlert();
      if (!started.taskRunId) return started;
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const run = await api.getTaskRun(started.taskRunId);
        if (run.status === 'success') return run;
        if (run.status === 'failed') {
          throw new Error(run.errorMessage || '库存概览检测失败');
        }
      }
      return { status: 'running' as const, taskRunId: started.taskRunId };
    },
    onSuccess: (result) => {
      if (result && 'status' in result && result.status === 'running') {
        setDetectHint('检测仍在后台进行，完成后刷新列表即可看到结果');
        return;
      }
      setDetectHint('检测完成');
      qc.invalidateQueries({ queryKey: ['alerts'] });
      qc.invalidateQueries({ queryKey: ['inventory-risk-counts'] });
    },
    onError: (err) => {
      setDetectHint(err instanceof Error ? err.message : '检测失败');
    },
  });

  const resolve = useMutation({
    mutationFn: (id: string) => api.resolveAlert(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['alerts'] });
      qc.invalidateQueries({ queryKey: ['inventory-risk-counts'] });
    },
  });

  const addReplenish = useMutation({
    mutationFn: (row: AlertItem) =>
      api.createReorderSuggestionFromAlert({
        skuId: row.skuId,
        fulfillmentRegion: grain === 'warehouse' ? row.fulfillmentRegion : null,
      }),
    onMutate: (row) => {
      setAddingSkuId(alertDraftKey(row));
      setAddingAction('replenish');
      setHintKind('replenish');
      setActionHint(`正在将 ${row.skuCode} 加入备货建议…`);
    },
    onSuccess: (result, row) => {
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      setActionHint(
        result.created
          ? `✓ ${row.skuCode} 已加入备货建议（数量 ${result.suggestedQty}）`
          : `✓ ${row.skuCode} 已刷新备货建议（数量 ${result.suggestedQty}）`,
      );
    },
    onError: (err, row) => {
      setActionHint(
        err instanceof Error
          ? `${row.skuCode} 加入失败：${err.message}`
          : `${row.skuCode} 加入备货失败`,
      );
    },
    onSettled: () => {
      setAddingSkuId(null);
      setAddingAction(null);
    },
  });

  const batchAddReplenish = useMutation({
    mutationFn: (items: Array<{ skuId: string; fulfillmentRegion?: string | null }>) =>
      api.batchCreateReorderSuggestionsFromAlert(items),
    onMutate: () => {
      setHintKind('replenish');
      setActionHint('正在批量加入备货建议…');
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      setSelectedKeys(new Set());
      const failText = result.failed.length ? `，失败 ${result.failed.length} 个` : '';
      const skipText = result.skipped ? `，跳过无权 ${result.skipped} 个` : '';
      setActionHint(`✓ 新加入 ${result.created} 条，刷新 ${result.updated} 条${failText}${skipText}`);
    },
    onError: (err) => {
      setActionHint(err instanceof Error ? err.message : '批量加入备货失败');
    },
  });

  const onAddReplenish = (row: AlertItem) => {
    const qty = row.suggestedQty;
    if (qty == null || qty <= 0) {
      const ok = window.confirm(
        `「${row.skuCode}」建议备货量为 ${qty == null ? '—' : qty}，仍要加入备货建议吗？`,
      );
      if (!ok) return;
    }
    addReplenish.mutate(row);
  };

  const addTransfer = useMutation({
    mutationFn: (row: AlertItem) =>
      api.createTransferSuggestionFromAlert({
        skuId: row.skuId,
        qty: Math.round(row.transferQty ?? 0),
        fulfillmentRegion: row.fulfillmentRegion,
        platform: null,
        warehouseCode: row.warehouseCode,
      }),
    onMutate: (row) => {
      setAddingSkuId(alertDraftKey(row));
      setAddingAction('transfer');
      setHintKind('transfer');
      setActionHint(`正在将 ${row.skuCode} 加入调拨建议…`);
    },
    onSuccess: (result, row) => {
      qc.invalidateQueries({ queryKey: ['transfer-suggestions'] });
      setActionHint(
        result.created
          ? `✓ ${row.skuCode} 已加入调拨建议（发货 ${result.qty}），请填写出库仓和目的仓`
          : `✓ ${row.skuCode} 已刷新调拨建议（发货 ${result.qty}）`,
      );
    },
    onError: (err, row) => {
      setActionHint(
        err instanceof Error ? `${row.skuCode} 加入调拨失败：${err.message}` : `${row.skuCode} 加入调拨失败`,
      );
    },
    onSettled: () => {
      setAddingSkuId(null);
      setAddingAction(null);
    },
  });

  const onAddTransfer = (row: AlertItem) => {
    if ((row.transferQty ?? 0) <= 0) return;
    addTransfer.mutate(row);
  };

  useEffect(() => {
    if (!actionHint || addReplenish.isPending || addTransfer.isPending || batchAddReplenish.isPending) return;
    const timer = window.setTimeout(() => setActionHint(null), 8000);
    return () => window.clearTimeout(timer);
  }, [actionHint, addReplenish.isPending, addTransfer.isPending, batchAddReplenish.isPending]);

  useEffect(() => {
    setPage(1);
    setSelectedKeys(new Set());
  }, [productScope, view, grain, suggestOrder, suggestShip, fulfillmentRegion, projectGroups]);

  useEffect(() => {
    setSelectedKeys(new Set());
  }, [page, pageSize, appliedKeyword]);

  const patchParams = (patch: Record<string, string | null>) => {
    const nextParams = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value) nextParams.set(key, value);
      else nextParams.delete(key);
    }
    setParams(nextParams);
  };

  const data = list.data;
  const pageSkuIds = useMemo(
    () => [...new Set((data?.items ?? []).map((row) => row.skuId))],
    [data?.items],
  );

  const planningMetrics = useQuery({
    queryKey: ['alert-planning-metrics', pageSkuIds.join(',')],
    queryFn: () => api.getAlertPlanningMetrics(pageSkuIds),
    enabled: pageSkuIds.length > 0,
    staleTime: 5 * 60_000,
  });

  const planningBySku = useMemo(() => {
    const map = new Map<
      string,
      NonNullable<typeof planningMetrics.data>['items'][number]
    >();
    for (const row of planningMetrics.data?.items ?? []) {
      map.set(row.skuId, row);
    }
    return map;
  }, [planningMetrics.data]);

  const alerts = useMemo(() => {
    return (data?.items ?? []).map((row) => {
      const m = planningBySku.get(row.skuId);
      if (!m) return row;
      return {
        ...row,
        forecastAvgDaily: m.forecastAvgDaily,
        planningAvgDaily: m.planningAvgDaily,
        planningDemandSource: m.planningDemandSource,
        suggestedQty: m.suggestedQty,
        suggestedDate: m.suggestedDate,
        suggestedTransfer: m.suggestedTransfer,
      };
    });
  }, [data?.items, planningBySku]);

  const visibleRows = useMemo(
    () => (grain === 'sku' ? dedupeSkuNetworkRows(alerts) : alerts),
    [grain, alerts],
  );
  const visibleKeys = useMemo(() => visibleRows.map((row) => alertDraftKey(row)), [visibleRows]);
  const selectedVisibleCount = visibleKeys.filter((key) => selectedKeys.has(key)).length;
  const pageAllSelected = visibleKeys.length > 0 && selectedVisibleCount === visibleKeys.length;

  const toggleRow = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const togglePage = (keys: string[]) => {
    setSelectedKeys((prev) => {
      const allOn = keys.length > 0 && keys.every((key) => prev.has(key));
      const next = new Set(prev);
      if (allOn) keys.forEach((key) => next.delete(key));
      else keys.forEach((key) => next.add(key));
      return next;
    });
  };

  const onBatchAddReplenish = () => {
    const picked = visibleRows.filter((row) => selectedKeys.has(alertDraftKey(row)));
    if (!picked.length) return;
    if (picked.length > 100) {
      setHintKind('replenish');
      setActionHint('一次最多加入 100 条，请减少勾选');
      return;
    }
    const emptyQty = picked.filter((row) => row.suggestedQty == null || row.suggestedQty <= 0);
    if (emptyQty.length) {
      const ok = window.confirm(
        `有 ${emptyQty.length} 个 SKU 建议备货量为 0 或空，仍要加入备货建议吗？`,
      );
      if (!ok) return;
    }
    batchAddReplenish.mutate(
      picked.map((row) => ({
        skuId: row.skuId,
        fulfillmentRegion: grain === 'warehouse' ? row.fulfillmentRegion : null,
      })),
    );
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const pageSize = 100;
      const all: typeof alerts = [];
      let pageNum = 1;
      let total = Number.POSITIVE_INFINITY;
      while (all.length < total) {
        const batch = await api.getAlerts({
          page: pageNum,
          pageSize,
          q: appliedKeyword || undefined,
          resolved: 'open',
          productScope,
          view: listView,
          grain,
          suggestOrder: suggestOrder || undefined,
          suggestShip: suggestShip || undefined,
          fulfillmentRegion: fulfillmentRegion || undefined,
          projectGroups: projectGroups.length ? projectGroups : undefined,
        });
        total = batch.total;
        all.push(...batch.items);
        if (!batch.items.length) break;
        pageNum += 1;
      }

      const skuIds = [...new Set(all.map((row) => row.skuId))];
      const metricsBySku = new Map<
        string,
        Awaited<ReturnType<typeof api.getAlertPlanningMetrics>>['items'][number]
      >();
      for (let i = 0; i < skuIds.length; i += 40) {
        const chunk = skuIds.slice(i, i + 40);
        const metrics = await api.getAlertPlanningMetrics(chunk);
        for (const row of metrics.items) {
          metricsBySku.set(row.skuId, row);
        }
      }
      const enriched = all.map((row) => {
        const m = metricsBySku.get(row.skuId);
        if (!m) return row;
        return {
          ...row,
          forecastAvgDaily: m.forecastAvgDaily,
          planningAvgDaily: m.planningAvgDaily,
          planningDemandSource: m.planningDemandSource,
          suggestedQty: m.suggestedQty,
          suggestedDate: m.suggestedDate,
          suggestedTransfer: m.suggestedTransfer,
        };
      });
      await downloadAlertListCsv(enriched, grain);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title={scene?.label ?? '库存概览'}>
        {scene ? (
            <Link to={grain === 'sku' ? '/inventory/alerts?grain=sku' : '/inventory/alerts'} className="text-sm text-primary hover:underline">
            查看全部
          </Link>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => runAlert.mutate()} disabled={runAlert.isPending}>
            {runAlert.isPending ? '检测中...' : '手动触发检测'}
          </Button>
          {detectHint ? <span className="text-xs text-text-sub">{detectHint}</span> : null}
        </div>
      </PageHeader>

      <p className="text-sm text-text-sub">
        {scene?.hint ?? '确定性缺货和发货按确定断货日，不含未发和无日期在途。下单、健康、超备和滞销的可售天数含未发。发货档按应发统计。'}
      </p>
      <ProductScopeSwitch />
      <div className="flex flex-wrap gap-2">
        <Button
          variant={grain === 'sku' ? 'default' : 'outline'}
          onClick={() => {
            const next = new URLSearchParams(params);
            next.set('grain', 'sku');
            setParams(next);
          }}
        >
          SKU 全网
        </Button>
        <Button
          variant={grain === 'warehouse' ? 'default' : 'outline'}
          onClick={() => {
            const next = new URLSearchParams(params);
            next.delete('grain');
            setParams(next);
          }}
        >
          SKU × 区域
        </Button>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {INVENTORY_RISK_SCENES.map((item) => {
          const value = summary.data?.[item.view] ?? 0;
          const active = item.view === view;
          return (
            <Link key={item.view} to={grain === 'sku' ? `${item.href}&grain=sku` : item.href}>
              <Card className={cn('h-full shadow-card transition-shadow hover:shadow-md', (value > 0 || active) && 'border-primary/40', active && 'bg-muted/40')}>
                <CardContent className="py-4">
                  <p className="text-sm text-text-sub">{item.label}</p>
                  <p className={cn('mt-1 font-mono text-2xl font-semibold', value > 0 ? 'text-primary' : 'text-text-main')}>
                    {summary.isLoading ? '—' : value}
                  </p>
                  <p className="mt-1 text-xs text-text-sub">{item.hint}</p>
                </CardContent>
              </Card>
            </Link>
          );
        })}
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <CardTitle>
            库存概览
            {data && data.openCount > 0 && (
              <span className="ml-2 text-sm font-normal text-text-sub">
                （{data.openCount.toLocaleString()} {grain === 'sku' ? '个 SKU' : '条'}待处理）
              </span>
            )}
          </CardTitle>
          <Button type="button" variant="outline" size="sm" disabled={exporting || !data} onClick={() => void exportCsv()}>
            {exporting ? '导出中…' : '导出 Excel'}
          </Button>
        </CardHeader>
        <CardContent>
          <div className="mb-3 flex flex-wrap items-end gap-x-3 gap-y-2">
            <label className="w-52 shrink-0 space-y-1 text-sm">
              <span className="text-text-sub">项目组</span>
              <ProjectGroupSearchSelect
                source="scoped"
                value={projectGroups}
                onChange={setProjectGroups}
                placeholder="搜索项目组…"
                className="w-full min-w-0"
              />
            </label>
            {grain === 'warehouse' ? (
              <FilterSelect
                label="履约区"
                value={fulfillmentRegion}
                allLabel="全部"
                options={
                  fulfillmentRegions.data?.items ?? ['US', 'CA', 'EU', 'UK', 'OTHER', 'UNMAPPED']
                }
                onChange={(next) => patchParams({ region: next || null })}
              />
            ) : null}
            <RecommendFilterSelect
              label="建议下单"
              value={suggestOrder}
              onChange={(next) => patchParams({ suggestOrder: next || null })}
            />
            <RecommendFilterSelect
              label="建议发货"
              value={suggestShip}
              onChange={(next) => patchParams({ suggestShip: next || null })}
            />
            <div className="flex min-w-[14rem] flex-1 flex-wrap items-center gap-2">
              <Input
                className="h-9 w-full max-w-xs"
                placeholder="SKU 编码 / 名称"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setAppliedKeyword(keyword.trim());
                    setPage(1);
                  }
                }}
                aria-label="SKU 搜索"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setAppliedKeyword(keyword.trim());
                  setPage(1);
                }}
              >
                搜索
              </Button>
            </div>
          </div>
          <details className="mb-3 text-xs text-text-hint">
            <summary className="cursor-pointer select-none text-text-sub hover:text-text-main">口径说明（点击展开）</summary>
            {grain === 'sku' ? (
              <div className="mt-2 space-y-1.5 leading-relaxed">
                <p>
                  SKU 全网：分母为可规划 SKU，不限于本轮预警快照。库存数量来自三类权威批次（工厂 / 在途 /
                  海外）。分类=上方场景卡片口径；即将断货时副文案区分「船期来不及 / 货还不能发」。
                </p>
                <p>
                  <span className="font-medium text-text-sub">预计可售天数</span>
                  ：从业务日当天起，按每一天所在月或周的已发布销售预测日均扣库存，扣到 0；已经过去的日期不扣。没有已发布销售预测时，按周转「本月预测日均」一次折算。预测期结束后，用最近 3 个有销量月份的日均继续扣。扣不完时显示 9999 天。需求计划只用于补货规划，不参与这里的扣减。
                </p>
                <p>
                  例如今天是 11 月 30 日，预测为 11 月每天 20、12 月 40、1 月 60、2 月 30：11 月只扣 1 天×20，12 月每天 40，1 月每天 60，2 月每天 30；3 月起按 (40+60+30)/3 继续扣。当期日均只显示业务日所在月或周的日均（此例为 20）。含工厂按工厂+在途+海外，海途按海外+在途，共用这条曲线。
                </p>
              </div>
            ) : (
              <div className="mt-2 space-y-1.5 leading-relaxed">
                <p>
                  一行 = 本 SKU × 履约区域，分母与「SKU 全网」一致（覆盖全部可规划 SKU 及其有效履约区域，含健康、滞销、新品在途及加拿大等区域）。因海外仓与在途库存由该区域各平台共用，已按平台合并库存、销量与已发布销售预测。「本区域」天数/预计缺货/在途可售/海外在途可售：区域有效库存 ÷ 区域全平台合并预测日均（无预测回退近 30 天区域合并销量；无日均显示 —）。
                </p>
                <p>
                  <span className="font-medium text-text-sub">未来需求</span>
                  ：不是固定 7/14/30 天销量，而是「一个采购交期」内的估算需求件数 = 日均 ×
                  交期。本区域用该区域合并预测日均（无则近 30 天销量 ÷ 30）×
                  交期（健康快照采购交期，缺省 90 天）；全网用周转「本月预测日均 ×
                  采购周期」。用来对照交期内库存是否够撑到下一批货。
                </p>
                <p>
                  「已断货」仅当在库确定已断且无开放海外/在途；仍有海外或在途时按可售分档，并可附「在库已断」。「全网合计」=
                  本 SKU 三池 + SKU 预测走库。加入备货后，备注会自动注明涉及区域及平台构成。
                </p>
              </div>
            )}
          </details>
          {list.isError && !data ? (
            <QueryErrorFallback error={list.error} onRetry={() => list.refetch()} title="库存概览加载失败" />
          ) : !data ? (
            <p className="text-text-sub">加载列表中...</p>
          ) : (
            <>
          {actionHint ? (
            <div
              className={cn(
                'mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm',
                addReplenish.isError || addTransfer.isError || batchAddReplenish.isError
                  ? 'border-destructive/40 bg-destructive/5 text-destructive'
                  : addReplenish.isPending || addTransfer.isPending || batchAddReplenish.isPending
                    ? 'border-border bg-muted text-text-main'
                    : 'border-primary/30 bg-primary/5 text-text-main',
              )}
              role="status"
            >
              <span className="font-medium">{actionHint}</span>
              {hintKind === 'transfer' && canAddTransfer && !addTransfer.isPending ? (
                <Link to="/pmc/transfer-suggestions" className="text-primary hover:underline">
                  查看调拨建议 →
                </Link>
              ) : null}
              {hintKind === 'replenish' && canAddReplenish && !addReplenish.isPending && !batchAddReplenish.isPending ? (
                <Link to="/pmc/suggestions" className="text-primary hover:underline">
                  查看备货建议 →
                </Link>
              ) : null}
            </div>
          ) : null}
          {planningMetrics.isFetching ? (
            <p className="mb-2 text-xs text-text-hint">规划指标加载中…</p>
          ) : null}
          {canAddReplenish ? (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-text-sub">已选 {selectedVisibleCount} 行</span>
              <Button
                type="button"
                size="sm"
                className="h-8"
                disabled={!selectedVisibleCount || batchAddReplenish.isPending || addReplenish.isPending}
                onClick={onBatchAddReplenish}
              >
                {batchAddReplenish.isPending ? '加入中…' : '批量加入备货'}
              </Button>
              <span className="text-xs text-text-hint">同一 SKU 只保留一条备货建议，后加入会刷新数量和备注。</span>
            </div>
          ) : null}
          {grain === 'sku' ? (
            <SkuNetworkTable
              alerts={alerts}
              canAddReplenish={canAddReplenish}
              canAddTransfer={canAddTransfer}
              onAddReplenish={onAddReplenish}
              onAddTransfer={onAddTransfer}
              addingSkuId={addingSkuId}
              addingAction={addingAction}
              onOpenForecast={setForecastSku}
              onOpenSkuDetail={(row) => setDetailSku(skuDetailDrawerTarget(row))}
              {...(canAddReplenish
                ? {
                    selectedKeys,
                    pageAllSelected,
                    onToggleSelect: toggleRow,
                    onTogglePage: () => togglePage(visibleKeys),
                  }
                : {})}
            />
          ) : (
            <WarehouseAlertTable
              alerts={alerts}
              resolve={(id) => resolve.mutate(id)}
              canAddReplenish={canAddReplenish}
              canAddTransfer={canAddTransfer}
              onAddReplenish={onAddReplenish}
              onAddTransfer={onAddTransfer}
              addingSkuId={addingSkuId}
              addingAction={addingAction}
              onOpenForecast={setForecastSku}
              onOpenSkuDetail={(row) => setDetailSku(skuDetailDrawerTarget(row))}
              {...(canAddReplenish
                ? {
                    selectedKeys,
                    pageAllSelected,
                    onToggleSelect: toggleRow,
                    onTogglePage: () => togglePage(visibleKeys),
                  }
                : {})}
            />
          )}
          <ListPagination
            page={page}
            pageSize={pageSize}
            total={data.total}
            onPageChange={setPage}
            onPageSizeChange={(next) => {
              setPageSize(next);
              setPage(1);
            }}
          />
            </>
          )}
        </CardContent>
      </Card>
      {forecastSku ? (
        <PublishedForecastDrawer
          skuId={forecastSku.skuId}
          skuCode={forecastSku.skuCode}
          salesRegion={forecastSku.salesRegion}
          platform={forecastSku.platform}
          onClose={() => setForecastSku(null)}
        />
      ) : null}
      {detailSku ? (
        <InventoryPoolsSkuDrawer
          skuId={detailSku.skuId}
          skuCode={detailSku.skuCode}
          skuName={detailSku.skuName}
          open
          onClose={() => setDetailSku(null)}
          productScope={productScope}
          projectGroups={projectGroups.length ? projectGroups : undefined}
          summary={{
            localQty: detailSku.localQty,
            inTransitQty: detailSku.inTransitQty,
            overseasQty: detailSku.overseasQty,
          }}
        />
      ) : null}
    </div>
  );
}

function CoverageBasisCell({ value }: { value: string | null | undefined }) {
  const label = formatCoverageBasis(value);
  const title =
    value === 'demand_plan'
      ? '已采纳需求计划曲线，从业务日起逐日扣减'
      : value === 'forecast'
        ? '已发布销售预测。有月/周曲线时逐日扣减；只有一个日均时按当期日均一次折算'
        : value === 'turnover'
          ? '没有预测曲线，按周转「本月预测日均」一次折算'
          : '没有可用来折算的日均';
  if (label === '—') return <span className="text-text-hint" title={title}>—</span>;
  return (
    <span className="text-xs" title={title}>
      {label}
    </span>
  );
}

function DaysCell({ value }: { value: number | null | undefined }) {
  if (value == null || !Number.isFinite(value)) return <span className="text-text-hint">—</span>;
  const days = Math.round(value);
  return (
    <span className="tabular-nums" title={`${days} 天`}>
      {days}
    </span>
  );
}

function dedupeSkuNetworkRows(alerts: AlertItem[]): AlertItem[] {
  const seen = new Set<string>();
  return alerts.filter((row) => {
    if (seen.has(row.skuId)) return false;
    seen.add(row.skuId);
    return true;
  });
}

function AvgDailyCell({ value }: { value: number | null | undefined }) {
  if (value == null || !Number.isFinite(value)) return <span className="text-text-hint">—</span>;
  return <>{value.toLocaleString(undefined, { maximumFractionDigits: 2 })}</>;
}

const FORECAST_AVG_DAILY_TIP =
  '已发布销售预测全周期日均的算术平均，0 也计入。每个周期是各销售区域、各平台生效日均的合计。点击查看各周期、销售区域和平台。';

const UNIT_FORECAST_AVG_DAILY_TIP =
  '区域口径：该履约区域下各平台已发布销售预测合并后全周期日均的算术平均，0 也计入。点击先看本区域各周期，再看全渠道全平台明细。';

type ForecastDrawerTarget = {
  skuId: string;
  skuCode: string;
  salesRegion?: string | null;
  platform?: string | null;
};

function transferQtyTitle(row: AlertItem): string {
  const gap = shipRecommendationFields(row).yes ? Math.round(row.shipQty ?? 0) : 0;
  const pool = row.domesticUntransferredQty ?? 0;
  const qty = row.transferQty ?? 0;
  if (qty <= 0) {
    return gap > 0
      ? `发货缺口 ${gap}，国内未调拨 ${pool}，当前不能调拨`
      : '当前不需要发货';
  }
  if (gap > qty) return `已按国内未调拨 ${pool.toLocaleString('zh-CN')} 封顶，发货缺口 ${gap.toLocaleString('zh-CN')}`;
  return `建议调拨 ${qty.toLocaleString('zh-CN')}，国内未调拨 ${pool.toLocaleString('zh-CN')}`;
}

function PlanningMetricCells({
  row,
  onOpenForecast,
  scope,
}: {
  row: AlertItem;
  onOpenForecast: (sku: ForecastDrawerTarget) => void;
  scope: 'network' | 'unit';
}) {
  const daily = scope === 'unit' ? row.unitForecastPeriodAvg : row.forecastAvgDaily;
  const suggested = scope === 'unit' ? unitShareQty(row.suggestedQty, row.unitForecastShare) : row.suggestedQty;
  const transfer =
    scope === 'unit' ? unitShareQty(networkTransferTotal(row), row.unitForecastShare) : row.transferQty;
  return (
    <>
      <td className={cn(alertTdNum, 'border-l-2 border-l-border')}>
        <button
          type="button"
          className="cursor-pointer font-mono tabular-nums text-text-main hover:text-primary"
          title={scope === 'unit' ? UNIT_FORECAST_AVG_DAILY_TIP : FORECAST_AVG_DAILY_TIP}
          onClick={() =>
            onOpenForecast({
              skuId: row.skuId,
              skuCode: row.skuCode,
              salesRegion: scope === 'unit' ? row.fulfillmentRegion : null,
              platform: null,
            })
          }
        >
          <AvgDailyCell value={daily} />
        </button>
      </td>
      <td
        className={alertTdNum}
        title={
          scope === 'unit'
            ? '本区域备货量：全网规划建议按该区域全平台合并预测件数占比分摊。全网视图是各区域合计。'
            : '各区域备货量的合计，与规划详情同口径'
        }
      >
        <QtyCell value={suggested} />
      </td>
      <td
        className={alertTdNum}
        title={
          scope === 'unit'
            ? '本区域调拨量：全网建议调拨按该区域全平台合并预测件数占比分摊。全网视图是各区域合计。'
            : transferQtyTitle(row)
        }
      >
        <QtyCell value={transfer} />
      </td>
    </>
  );
}

function alertDraftKey(row: AlertItem): string {
  return [row.skuId, row.fulfillmentRegion ?? '', row.platform ?? '', row.warehouseCode ?? ''].join('|');
}

function RowActions({
  row,
  canAddReplenish,
  canAddTransfer,
  onAddReplenish,
  onAddTransfer,
  addingSkuId,
  addingAction,
  resolve,
}: {
  row: AlertItem;
  canAddReplenish: boolean;
  canAddTransfer: boolean;
  onAddReplenish: (row: AlertItem) => void;
  onAddTransfer: (row: AlertItem) => void;
  addingSkuId: string | null;
  addingAction: 'replenish' | 'transfer' | null;
  resolve?: (id: string) => void;
}) {
  if (row.isResolved) {
    return <span className="text-xs text-text-hint">已处理</span>;
  }
  const planningHref = `/inventory/planning/${row.skuId}?scope=network`;
  const locked = addingSkuId != null;
  const replenishBusy = addingSkuId === alertDraftKey(row) && addingAction === 'replenish';
  const transferBusy = addingSkuId === alertDraftKey(row) && addingAction === 'transfer';
  const shipYes = shipRecommendationFields(row).yes;
  const transferQty = Math.round(row.transferQty ?? 0);
  const canTransfer = transferQty > 0;
  const showShip =
    row.action === 'ship_urgent' ||
    row.action === 'ship' ||
    (row.action === 'stockout_imminent' && row.hasShippableLots);
  const showSuggest = row.action === 'order_tight' || row.action === 'order';

  /** 2×2：补货 | 调拨 / 规划 | 已处理（无已处理时用发运或建议占位） */
  let corner: ReactNode = <span className="invisible">占位</span>;
  if (resolve) {
    corner = (
      <button type="button" className={actionLink} onClick={() => resolve(row.id)}>
        已处理
      </button>
    );
  } else if (showShip) {
    corner = (
      <Link to="/pmc/shipments" className={actionLink}>
        发运
      </Link>
    );
  } else if (showSuggest) {
    corner = (
      <Link to={`/pmc/suggestions?sku=${encodeURIComponent(row.skuCode)}`} className={actionLink}>
        建议
      </Link>
    );
  }

  return (
    <div className="grid w-[8.75rem] grid-cols-2 gap-x-2 gap-y-1 text-xs leading-tight">
      {canAddReplenish ? (
        <button
          type="button"
          className={actionLinkPrimary}
          disabled={locked}
          onClick={() => onAddReplenish(row)}
        >
          {replenishBusy ? '加入中…' : '加入备货'}
        </button>
      ) : (
        <span className="text-text-hint">—</span>
      )}
      {canAddTransfer ? (
        <button
          type="button"
          className={cn(actionLinkPrimary, !canTransfer && 'cursor-not-allowed opacity-50')}
          disabled={locked || !canTransfer}
          title={
            canTransfer
              ? `按国内未调拨封顶后的 ${transferQty.toLocaleString('zh-CN')} 件加入调拨`
              : shipYes
                ? '国内未调拨数量不足，不能加入调拨'
                : '当前不需要发货'
          }
          onClick={() => onAddTransfer(row)}
        >
          {transferBusy ? '加入中…' : '加入调拨'}
        </button>
      ) : (
        <span className="text-text-hint">—</span>
      )}
      <Link to={planningHref} className={actionLink}>
        规划
      </Link>
      {corner}
    </div>
  );
}

function SkuNetworkTable({
  alerts,
  canAddReplenish,
  canAddTransfer,
  onAddReplenish,
  onAddTransfer,
  addingSkuId,
  addingAction,
  onOpenForecast,
  onOpenSkuDetail,
  selectedKeys,
  pageAllSelected = false,
  onToggleSelect,
  onTogglePage,
}: {
  alerts: AlertItem[];
  canAddReplenish: boolean;
  canAddTransfer: boolean;
  onAddReplenish: (row: AlertItem) => void;
  onAddTransfer: (row: AlertItem) => void;
  addingSkuId: string | null;
  onOpenForecast: (sku: ForecastDrawerTarget) => void;
  onOpenSkuDetail: (row: AlertItem) => void;
  addingAction: 'replenish' | 'transfer' | null;
  selectedKeys?: Set<string>;
  pageAllSelected?: boolean;
  onToggleSelect?: (key: string) => void;
  onTogglePage?: () => void;
}) {
  const rows = dedupeSkuNetworkRows(alerts);
  return (
    <div className={alertTableWrap}>
      <table className="w-full min-w-[1640px] border-collapse text-sm">
        <thead className="sticky top-0 z-30 bg-muted">
          <tr className="border-b border-border">
            <th rowSpan={2} className={stickySkuTh}>
              {onTogglePage ? (
                <input
                  type="checkbox"
                  aria-label="全选当前页"
                  className="mr-1.5 h-4 w-4 align-middle accent-primary"
                  checked={pageAllSelected}
                  ref={(el) => {
                    if (!el || !selectedKeys) return;
                    const keys = rows.map((row) => alertDraftKey(row));
                    el.indeterminate = keys.some((key) => selectedKeys.has(key)) && !pageAllSelected;
                  }}
                  onChange={onTogglePage}
                />
              ) : null}
              SKU
            </th>
            <th colSpan={3} className={alertThGroup} title="历史销量 7/14/30 天">
              销量
            </th>
            <th rowSpan={2} className={cn(alertThText, 'min-w-[3.75rem]')}>
              分类
            </th>
            <th colSpan={3} className={alertThGroup}>
              库存
            </th>
            <th
              colSpan={5}
              className={alertThGroup}
              title="从业务日当天起，按每一天所在月或周的日均扣库存。预测期结束后用最近 3 个有销量月份的均值。详见口径说明。"
            >
              预计可售天数
            </th>
            <th colSpan={3} className={alertThGroup}>
              需求
            </th>
            <th colSpan={3} className={alertThGroup}>
              缺口
            </th>
            <th colSpan={3} className={alertThGroup} title="补到 150 天仍缺的件数">
              建议下单
            </th>
            <th colSpan={3} className={alertThGroup} title="只扣在库与窗口内确定在途">
              建议发货
            </th>
            <th
              colSpan={3}
              className={alertThGroup}
              title="预测日均是全网全周期平均。建议备货、建议调拨是各区域数量的合计。"
            >
              规划（网络口径）
            </th>
            <th rowSpan={2} className={stickyActionsTh}>
              操作
            </th>
          </tr>
          <tr className="border-b border-border">
            <th className={alertThNum}>7天</th>
            <th className={alertThNum}>14天</th>
            <th className={alertThNum}>30天</th>
            <th className={alertThNum}>工厂</th>
            <th className={alertThNum}>在途</th>
            <th className={alertThNum}>海外</th>
            <th
              className={cn(alertThText, 'border-l-2 border-l-border min-w-[4.5rem]')}
              title="销售预测=已发布销售预测；周转日均=没有已发布预测时用周转本月预测日均。需求计划不参与预计可售天数。"
            >
              依据
            </th>
            <th
              className={alertThNum}
              title="业务日所在月或周、实际参与折算的日均。有曲线时只代表当期，后面月份按曲线继续扣"
            >
              当期日均
            </th>
            <th className={alertThNum} title="工厂+在途+海外，按同一依据折算的预计可售天数">含工厂</th>
            <th className={alertThNum} title="海外+在途，不含工厂。与含工厂同一条曲线">海途</th>
            <th className={alertThDate} title="含工厂供给按同一依据扣完的日期">预计断货</th>
            <th className={alertThNum}>150d</th>
            <th className={alertThNum}>120d</th>
            <th className={alertThNum}>90d</th>
            <th className={alertThNum}>90d</th>
            <th className={alertThNum}>120d</th>
            <th className={alertThNum}>150d</th>
            <th className={alertThBool}>是否</th>
            <th className={alertThDate}>下单日</th>
            <th className={alertThNum}>下单量</th>
            <th className={alertThBool}>是否</th>
            <th className={alertThDate}>发货日</th>
            <th className={alertThNum}>发货量</th>
            <th
              className={cn(alertThNum, 'border-l-2 border-l-border')}
              title={FORECAST_AVG_DAILY_TIP}
            >
              预测日均
            </th>
            <th className={alertThNum}>建议备货</th>
            <th className={alertThText} title="发货缺口与国内未调拨数量取小。同一 SKU 多行按缺口分摊，合计不超过未调拨">
              建议调拨
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const orderRec = orderRecommendationFields(a);
            const shipRec = shipRecommendationFields(a);
            return (
            <tr key={a.skuId} className={alertTr}>
              <td className={stickySkuTd}>
                {onToggleSelect ? (
                  <input
                    type="checkbox"
                    aria-label={`选择 ${a.skuCode}`}
                    className="mr-1.5 h-4 w-4 align-middle accent-primary"
                    checked={selectedKeys?.has(alertDraftKey(a)) ?? false}
                    onChange={() => onToggleSelect(alertDraftKey(a))}
                  />
                ) : null}
                <SkuCodeButton skuCode={a.skuCode} onClick={() => onOpenSkuDetail(a)} />
              </td>
              <SalesQtyCells
                className={alertTdNum}
                d7={a.turnoverSales7d}
                d14={a.turnoverSales14d}
                d30={a.turnoverSales30d}
              />
              <td className={alertTdText}>
                <CategoryCell
                  action={a.action}
                  priceReason={a.priceReason}
                  hasShippableLots={a.hasShippableLots}
                  hasUnallocatedLocal={a.hasUnallocatedLocal}
                />
              </td>
              <td className={alertTdNum}>
                <QtyCell value={a.networkLocalQty} />
              </td>
              <td className={alertTdNum}>
                <QtyCell value={a.networkInTransitQty} />
              </td>
              <td className={alertTdNum}>
                <QtyCell value={a.networkOverseasQty} />
              </td>
              <td className={cn(alertTdText, 'border-l-2 border-l-border')}>
                <CoverageBasisCell value={a.coverageBasis} />
              </td>
              <td
                className={alertTdNum}
                title="业务日所在周期的日均。有预测曲线时，后面月份不沿用这一个数"
              >
                <AvgDailyCell value={a.networkAvgDaily} />
              </td>
              <td className={alertTdNum}>
                <DaysCell value={a.networkBandDays} />
              </td>
              <td className={alertTdNum}>
                <DaysCell value={a.networkOnHandTransitDays} />
              </td>
              <td className={alertTdDate}>
                <DateCell value={a.networkStockoutDate} />
              </td>
              <td className={alertTdNum}>
                <QtyCell value={a.demand150} />
              </td>
              <td className={alertTdNum}>
                <QtyCell value={a.demand120} />
              </td>
              <td className={alertTdNum}>
                <QtyCell value={a.demand90} />
              </td>
              <td className={alertTdNum}>
                <GapCell value={a.gap90} covered={a.orderWindowCovered} />
              </td>
              <td className={alertTdNum}>
                <GapCell value={a.gap120} covered={a.orderWindowCovered} />
              </td>
              <td className={alertTdNum}>
                <GapCell value={a.gap150} covered={a.orderWindowCovered} />
              </td>
              <RecommendationCells rec={orderRec} />
              <RecommendationCells rec={shipRec} />
              <PlanningMetricCells row={a} onOpenForecast={onOpenForecast} scope="network" />
              <td className={stickyActionsTd}>
                <RowActions
                  row={a}
                  canAddReplenish={canAddReplenish}
                  canAddTransfer={canAddTransfer}
                  onAddReplenish={onAddReplenish}
                  onAddTransfer={onAddTransfer}
                  addingSkuId={addingSkuId}
                  addingAction={addingAction}
                />
              </td>
            </tr>
          );
          })}
          {!rows.length && (
            <tr>
              <td colSpan={29} className="p-4 text-center text-text-hint">
                暂无记录
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function WarehouseAlertTable({
  alerts,
  resolve,
  canAddReplenish,
  canAddTransfer,
  onAddReplenish,
  onAddTransfer,
  addingSkuId,
  addingAction,
  onOpenForecast,
  onOpenSkuDetail,
  selectedKeys,
  pageAllSelected = false,
  onToggleSelect,
  onTogglePage,
}: {
  alerts: AlertItem[];
  resolve: (id: string) => void;
  canAddReplenish: boolean;
  canAddTransfer: boolean;
  onAddReplenish: (row: AlertItem) => void;
  onAddTransfer: (row: AlertItem) => void;
  addingSkuId: string | null;
  onOpenForecast: (sku: ForecastDrawerTarget) => void;
  onOpenSkuDetail: (row: AlertItem) => void;
  addingAction: 'replenish' | 'transfer' | null;
  selectedKeys?: Set<string>;
  pageAllSelected?: boolean;
  onToggleSelect?: (key: string) => void;
  onTogglePage?: () => void;
}) {
  return (
    <div className={alertTableWrap}>
      <table className="w-full min-w-[1560px] border-collapse text-sm">
        <thead className="sticky top-0 z-30 bg-muted">
          <tr className="border-b border-border">
            <th rowSpan={2} className={stickySkuTh}>
              {onTogglePage ? (
                <input
                  type="checkbox"
                  aria-label="全选当前页"
                  className="mr-1.5 h-4 w-4 align-middle accent-primary"
                  checked={pageAllSelected}
                  ref={(el) => {
                    if (!el || !selectedKeys) return;
                    const keys = alerts.map((row) => alertDraftKey(row));
                    el.indeterminate = keys.some((key) => selectedKeys.has(key)) && !pageAllSelected;
                  }}
                  onChange={onTogglePage}
                />
              ) : null}
              SKU
            </th>
            <th colSpan={3} className={alertThGroup} title="历史销量 7/14/30 天">
              销量
            </th>
            <th rowSpan={2} className={cn(alertThText, 'min-w-[2.75rem]')}>履约区</th>
            <th rowSpan={2} className={cn(alertThText, 'min-w-[3.75rem]')}>分类</th>
            <th rowSpan={2} className={cn(alertThNum, 'min-w-[2.75rem]')} title="本区域可售天数（全平台合并）">
              天数
            </th>
            <th colSpan={9} className={alertThGroup} title="履约区域（各平台库存共用，已按区域合并）">
              本区域
            </th>
            <th colSpan={7} className={alertThGroup} title="本 SKU 全网">
              全网
            </th>
            <th
              colSpan={3}
              className={alertThGroup}
              title="区域口径：预测日均、建议备货、建议调拨均按该区域全平台合并。全网视图是各区域合计。"
            >
              规划（区域口径）
            </th>
            <th rowSpan={2} className={stickyActionsTh}>
              操作
            </th>
          </tr>
          <tr className="border-b border-border">
            <th className={alertThNum}>7天</th>
            <th className={alertThNum}>14天</th>
            <th className={alertThNum}>30天</th>
            <th
              className={alertThNum}
              title="采购跟单里单据状态为待入库的未入库数量合计。没有分到具体区域，同一 SKU 每一行都是这个合计数。"
            >
              工厂未定
            </th>
            <th className={alertThNum}>在途</th>
            <th className={alertThNum}>海外</th>
            <th className={alertThNum} title="海外可售天数">海可售</th>
            <th className={alertThNum} title="在途可售天数">途可售</th>
            <th className={alertThNum} title="海外+在途可售天数">海途</th>
            <th className={alertThNum} title="在途未定数量">途未定</th>
            <th className={alertThNum}>未来需求</th>
            <th className={alertThDate}>预计缺货</th>
            <th className={cn(alertThNum, 'border-l-2 border-l-border')} title="全网可售天数">天数</th>
            <th className={alertThNum} title="全网海外+在途可售">海途</th>
            <th className={alertThNum}>工厂</th>
            <th className={alertThNum}>在途</th>
            <th className={alertThNum}>海外</th>
            <th className={alertThNum}>未来需求</th>
            <th className={alertThDate}>预计缺货</th>
            <th
              className={cn(alertThNum, 'border-l-2 border-l-border')}
              title={UNIT_FORECAST_AVG_DAILY_TIP}
            >
              预测日均
            </th>
            <th className={alertThNum} title="全网规划建议按该区域全平台合并预测件数占比分摊">建议备货</th>
            <th className={alertThText} title="全网建议调拨按该区域全平台合并预测件数占比分摊">
              建议调拨
            </th>
          </tr>
        </thead>
        <tbody>
          {alerts.map((a) => (
            <tr key={a.id} className={alertTr}>
              <td className={stickySkuTd}>
                {onToggleSelect ? (
                  <input
                    type="checkbox"
                    aria-label={`选择 ${a.skuCode}`}
                    className="mr-1.5 h-4 w-4 align-middle accent-primary"
                    checked={selectedKeys?.has(alertDraftKey(a)) ?? false}
                    onChange={() => onToggleSelect(alertDraftKey(a))}
                  />
                ) : null}
                <SkuCodeButton skuCode={a.skuCode} onClick={() => onOpenSkuDetail(a)} />
              </td>
              <SalesQtyCells
                className={alertTdNum}
                firstClassName={alertTdNum}
                d7={a.turnoverSales7d}
                d14={a.turnoverSales14d}
                d30={a.turnoverSales30d}
              />
              <td className={cn(alertTdText, 'font-mono text-xs text-text-sub')}>{a.fulfillmentRegion ?? '—'}</td>
              <td className={alertTdText}>
                <CategoryCell
                  action={a.action}
                  priceReason={a.priceReason}
                  hasShippableLots={a.hasShippableLots}
                  hasUnallocatedLocal={a.hasUnallocatedLocal}
                  onHandAlreadyOut={a.onHandAlreadyOut}
                />
              </td>
              <td className={alertTdNum}><DaysCell value={a.bandDays} /></td>
              <td className={alertTdNum} title="采购跟单待入库的未入库数量合计，未分到具体区域">
                <QtyCell value={a.awaitingInboundQty} />
              </td>
              <td className={alertTdNum}><QtyCell value={a.inTransitQty} /></td>
              <td className={alertTdNum}><QtyCell value={a.overseasQty} /></td>
              <td className={alertTdNum}><DaysCell value={a.onHandCoverageDays} /></td>
              <td className={alertTdNum}><DaysCell value={a.inTransitCoverageDays} /></td>
              <td className={alertTdNum}><DaysCell value={a.warehouseOnHandTransitDays} /></td>
              <td className={alertTdNum}><QtyCell value={a.inTransitUndatedQty} /></td>
              <td className={cn(alertTdNum, 'text-primary')}><QtyCell value={a.futureNeedQty} /></td>
              <td className={alertTdDate}><DateCell value={a.projectedStockoutDate} /></td>
              <td className={cn(alertTdNum, 'border-l-2 border-l-border')}><DaysCell value={a.networkBandDays} /></td>
              <td className={alertTdNum}><DaysCell value={a.networkOnHandTransitDays} /></td>
              <td className={alertTdNum}><QtyCell value={a.networkLocalQty} /></td>
              <td className={alertTdNum}><QtyCell value={a.networkInTransitQty} /></td>
              <td className={alertTdNum}><QtyCell value={a.networkOverseasQty} /></td>
              <td className={alertTdNum}><QtyCell value={a.networkFutureNeedQty} /></td>
              <td className={alertTdDate}><DateCell value={a.networkStockoutDate} /></td>
              <PlanningMetricCells row={a} onOpenForecast={onOpenForecast} scope="unit" />
              <td className={stickyActionsTd}>
                <RowActions
                  row={a}
                  canAddReplenish={canAddReplenish}
                  canAddTransfer={canAddTransfer}
                  onAddReplenish={onAddReplenish}
                  onAddTransfer={onAddTransfer}
                  addingSkuId={addingSkuId}
                  addingAction={addingAction}
                  resolve={
                    !a.id.startsWith('region:') && !a.id.startsWith('sku:') ? resolve : undefined
                  }
                />
              </td>
            </tr>
          ))}
          {!alerts.length && (
            <tr>
              <td colSpan={27} className="p-4 text-center text-text-hint">暂无记录</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
