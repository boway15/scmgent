import { useEffect, useMemo, useRef, useState, forwardRef } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type {
  InventorySalesAnalyticsOverview,
  InventorySalesAnalyticsRowItem,
  InventorySalesAnalyticsSkuDetail,
  InventorySalesBreakdownBucket,
  InventorySalesRegionCollabStatus,
  InventorySalesRegionSummaryItem,
  InventorySalesSkuDomesticSummary,
} from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { ProductScopeSwitch } from '@/components/ProductScopeSwitch';
import { ListPagination } from '@/components/ListPagination';
import {
  inventoryKpiLabelClass,
  inventoryKpiValueClass,
  inventoryTableFrameClass,
  inventoryTableHeadClass,
  inventoryTableTdClass,
  inventoryTableTdMonoClass,
  inventoryTableThClass,
} from '@/components/InventoryTabShell';
import {
  POOL_IDS,
  SupplyPoolSections,
  groupLotsByPool,
} from '@/components/inventory-pool-lot-tables';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DataQueryField,
  DataQuerySection,
  DataQuerySubmitButton,
  DataQueryToolbar,
} from '@/components/data-query';
import { Input } from '@/components/ui/input';
import { POOL_DISPLAY_LABEL } from '@/lib/inventory-pool-labels';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import {
  resolveUnallocatedTransferDocNo,
  transferDetailHref,
} from '@/lib/unallocated-transfer-link';
import { useProductScope } from '@/lib/product-scope';
import type { ProductScope } from '@/lib/product-scope';
import { useCurrentUser } from '@/hooks/useAuth';
import { cn, formatDateTimeCst } from '@/lib/utils';
import {
  CUBE_FULFILLMENT_REGIONS,
  cubeWarehouseLabel,
  fulfillmentRegionForCubeWarehouse,
} from '../../server/lib/warehouse-zone';

const LOTS_PER_POOL_CAP = 200;

/** 与库存周转表一致：单元格内边距；首列略多左留白 */
const thTextClass = cn(inventoryTableThClass, 'px-4 py-2.5 first:pl-5');
const thNumClass = cn(inventoryTableThClass, 'px-4 py-2.5 text-right');
const tdTextClass = cn(inventoryTableTdClass, 'whitespace-nowrap px-4 py-2.5 first:pl-5');
const tdMonoClass = cn(inventoryTableTdMonoClass, 'whitespace-nowrap px-4 py-2.5 first:pl-5');
const tdNumClass = cn(
  inventoryTableTdClass,
  'whitespace-nowrap px-4 py-2.5 text-right font-numeric tabular-nums',
);
const filterSelectClass =
  'flex h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm text-text-main';

const DEFAULT_PAGE_SIZE = 20;

const RISK_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'stockout_risk', label: '缺货风险' },
  { value: 'slow_moving', label: '滞销' },
  { value: 'imbalance', label: '仓间失衡' },
  { value: 'unallocated', label: '未分配' },
  { value: 'none', label: '无主风险' },
];

const COVER_BAND_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'd0_14', label: '0–14 天' },
  { value: 'd15_30', label: '15–30 天' },
  { value: 'd31_90', label: '31–90 天' },
  { value: 'd90_plus', label: '90 天以上' },
  { value: 'no_velocity', label: '无动销' },
];

const RISK_LABEL: Record<string, string> = {
  stockout_risk: '缺货风险',
  slow_moving: '滞销',
  imbalance: '仓间失衡',
  unallocated: '未分配',
  none: '无主风险',
};

const RISK_TONE: Record<string, string> = {
  stockout_risk: 'text-red-600',
  slow_moving: 'text-amber-600',
  imbalance: 'text-blue-600',
  unallocated: 'text-purple-600',
};

const REGION_LABEL_BY_CODE: Record<string, string> = {
  ...Object.fromEntries(CUBE_FULFILLMENT_REGIONS.map((r) => [r.code, r.label])),
  UNMAPPED: '未归区',
};

const COLLAB_STATUS_META: Record<
  InventorySalesRegionCollabStatus,
  { label: string; badgeClass: string; tip: string }
> = {
  stockout: {
    label: '区域断货',
    badgeClass: 'border-red-200 bg-red-50 text-red-700',
    tip: '该区域近 30 日有销量，但海外在库与在途有效供给均为 0，需立即从国内调拨或补货。',
  },
  tight: {
    label: '整体偏紧·需补货',
    badgeClass: 'border-red-200 bg-red-50 text-red-700',
    tip: '区域含在途总可售天数不超过参考全链路提前期，仅靠区内互调不够，需尽快安排国内发运/下单。',
  },
  imbalance: {
    label: '区内失衡·优先互调',
    badgeClass: 'border-blue-200 bg-blue-50 text-blue-700',
    tip: '区域整体可售高于提前期，但区内已有分仓低于提前期，建议优先在同区域仓间互调救急。',
  },
  onhand_tight: {
    label: '现货偏紧·待在途',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-800',
    tip: '区域含在途总可售充足，但仅海外现货可售 ≤ 14 天，需重点跟踪在途上架节奏防止衔接断货。',
  },
  overstock: {
    label: '区域偏高',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-700',
    tip: '区域含在途总可售达到超储阈值，建议控货、促销消化或评估跨仓调整。',
  },
  healthy: {
    label: '区域健康',
    badgeClass: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    tip: '区域整体及现货可售处于合理区间，按常规节奏跟踪即可。',
  },
  no_velocity: {
    label: '无动销',
    badgeClass: 'border-border bg-muted/40 text-text-sub',
    tip: '近 30 日该区域无销量，暂不计算可售天数。',
  },
  unmapped_sales: {
    label: '待归区销量',
    badgeClass: 'border-purple-200 bg-purple-50 text-purple-700',
    tip: '历史销量尚未识别销售区域，已单列展示；建议在区域映射中补全站点归属。',
  },
};

/** 主表列顺序；title 供鼠标悬停释义 */
const TABLE_COLUMNS: Array<{ key: string; label: string; tip: string }> = [
  { key: 'sku', label: 'SKU', tip: '商品编码；一行代表该 SKU 在某一仓区的存销快照。' },
  {
    key: 'warehouse',
    label: '仓区',
    tip: '周转仓区（美东、美西、德国、平台仓_欧等）。无销售占比可拆时显示未分仓。',
  },
  {
    key: 'effectiveQty',
    label: '有效供给',
    tip: '该仓可参与规划的供给量（海外库存可售+调拨在途等，与补货/规划同源事实表）；覆盖天数的分子。不含国内未发。',
  },
  {
    key: 'qtyDomesticUnshipped',
    label: '国内未发',
    tip: '采购跟单白名单（待入库/部分入库/生产中）合计，落 IN-PRODUCTION。SKU 级数量，同 SKU 各仓行相同；不计入分仓有效供给与预计可售天数。',
  },
  {
    key: 'sales7d',
    label: '7d',
    tip: '近 7 天销量。美国销量只进美国仓区，欧洲（含墨西哥、巴西）只进德国和平台仓_欧，再按该区域内的销售占比分摊。',
  },
  {
    key: 'sales14d',
    label: '14d',
    tip: '近 14 天销量，分摊口径与 7 天相同。',
  },
  {
    key: 'sales30d',
    label: '30d',
    tip: '近 30 天销量，分摊口径与 7 天相同。英国、加拿大没有周转列，不摊进美欧仓，因此各仓之和可以小于 SKU 总销量。',
  },
  {
    key: 'avgDaily30d',
    label: '日均',
    tip: '30 日分摊销量 ÷ 30；无动销时为空。覆盖天数的分母。',
  },
  {
    key: 'coverDays',
    label: '覆盖(天)',
    tip: '有效供给 ÷ 日均：按近 30 日卖速还能撑几天。无日均时为空（不显示 0）。',
  },
  {
    key: 'sellThrough30d',
    label: '动销率',
    tip: '30日销 ÷ (30日销 + 有效供给)；越高货转得越快。分母为 0 时为空。',
  },
  {
    key: 'primaryRisk',
    label: '主风险',
    tip: '优先级最高的一条：缺货风险 > 滞销 > 仓间失衡 > 未分配。',
  },
];

type FacetDim = 'risk' | 'warehouse' | 'lifecycle' | 'coverBand';

const FACET_TABS: Array<{ key: FacetDim; label: string }> = [
  { key: 'risk', label: '主风险' },
  { key: 'warehouse', label: '仓区' },
  { key: 'lifecycle', label: '生命周期' },
  { key: 'coverBand', label: '覆盖组距' },
];

type AppliedFilters = {
  q: string;
  warehouseCodes: string[];
  projectGroups: string[];
  lifecycles: string[];
  salesCountry: string;
  fulfillmentRegion: string;
  primaryRisk: string;
  coverBand: string;
  /** true=隐藏无库存且无近30d销量；默认 true */
  hideIdle: boolean;
};

type MultiOption = { value: string; label: string };

const MAX_FILTER_MULTI = 50;

function toggleMultiValue(values: string[], key: string): string[] {
  const set = new Set(values);
  if (set.has(key)) set.delete(key);
  else if (set.size < MAX_FILTER_MULTI) set.add(key);
  return [...set];
}

/** 品类/仓库/生命周期多选（与销量分析 DimMultiSelect 同交互）。 */
function FilterMultiSelect({
  label,
  options,
  selected,
  onChange,
  fullWidth = false,
}: {
  label: string;
  options: MultiOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  fullWidth?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return options;
    return options.filter(
      (o) => o.label.toLowerCase().includes(needle) || o.value.toLowerCase().includes(needle),
    );
  }, [options, search]);
  const summary =
    selected.length === 0
      ? '未选'
      : selected.length >= options.length && options.length > 0
        ? '全部'
        : `已选 ${selected.length}`;

  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-col gap-1 text-sm',
        fullWidth ? 'w-full' : 'min-w-[9rem]',
      )}
    >
      <span className="block text-text-sub">{label}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={cn('h-9 justify-between font-normal', fullWidth ? 'w-full' : 'w-36')}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="truncate">{summary}</span>
        <span className="text-text-hint">▾</span>
      </Button>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-full min-w-[14rem] rounded-md border border-border bg-card p-2 shadow-card">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="输入查找…"
            className="mb-2 h-8 text-xs"
          />
          <div className="mb-2 flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() =>
                onChange(options.slice(0, MAX_FILTER_MULTI).map((o) => o.value))
              }
            >
              全选
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onChange([])}
            >
              清空
            </Button>
          </div>
          <div className="max-h-56 overflow-auto">
            {filtered.map((opt) => (
              <label
                key={opt.value}
                className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted"
              >
                <input
                  type="checkbox"
                  checked={selectedSet.has(opt.value)}
                  onChange={() => onChange(toggleMultiValue(selected, opt.value))}
                />
                <span className="truncate" title={opt.label}>
                  {opt.label}
                </span>
              </label>
            ))}
            {filtered.length === 0 && (
              <p className="px-1 py-2 text-xs text-text-hint">无匹配项</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function fmtNum(n: number | null | undefined, suffix = ''): string {
  if (n == null || Number.isNaN(n)) return '—';
  const rounded = Math.round(n * 10) / 10;
  return `${rounded.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}${suffix}`;
}

function fmtInt(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return '—';
  return Math.round(n).toLocaleString('zh-CN');
}

function coverDayLines(
  velocityQty: number | null | undefined,
  medianDays: number | null | undefined,
  noVelocityQty: number | null | undefined,
): string[] {
  const median = medianDays == null ? '' : ` · 中位数 ${fmtNum(medianDays, ' 天')}`;
  return [
    `有动销 ${fmtInt(velocityQty)} 件${median}`,
    `另有 ${fmtInt(noVelocityQty)} 件无动销，不计入`,
  ];
}

function pickDefaultRisk(roleCode: string | undefined): string | null {
  if (!roleCode) return null;
  if (roleCode === 'pmc_planner') return 'stockout_risk';
  if (roleCode === 'warehouse' || roleCode === 'purchaser') return 'slow_moving';
  return null;
}

export function InventorySalesAnalyticsPage() {
  const qc = useQueryClient();
  const { productScope } = useProductScope();
  const { data: me } = useCurrentUser();

  const [q, setQ] = useState('');
  const [warehouseCodes, setWarehouseCodes] = useState<string[]>([]);
  const [projectGroups, setProjectGroups] = useState<string[]>([]);
  const [lifecycles, setLifecycles] = useState<string[]>([]);
  const [salesCountry, setSalesCountry] = useState('');
  const [fulfillmentRegion, setFulfillmentRegion] = useState('');
  const [primaryRisk, setPrimaryRisk] = useState('');
  const [coverBand, setCoverBand] = useState('');
  const [hideIdle, setHideIdle] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [facetDim, setFacetDim] = useState<FacetDim>('risk');
  const [applied, setApplied] = useState<AppliedFilters>({
    q: '',
    warehouseCodes: [],
    projectGroups: [],
    lifecycles: [],
    salesCountry: '',
    fulfillmentRegion: '',
    primaryRisk: '',
    coverBand: '',
    hideIdle: true,
  });
  const [drawerSkuId, setDrawerSkuId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const detailDialogRef = useRef<HTMLDialogElement>(null);

  const defaultRiskAppliedRef = useRef(false);
  useEffect(() => {
    if (defaultRiskAppliedRef.current) return;
    if (!me?.role?.code) return;
    const def = pickDefaultRisk(me.role.code);
    if (!def) {
      defaultRiskAppliedRef.current = true;
      return;
    }
    defaultRiskAppliedRef.current = true;
    setPrimaryRisk(def);
    setApplied((prev) => ({ ...prev, primaryRisk: def }));
  }, [me?.role?.code]);

  useEffect(() => {
    const el = detailDialogRef.current;
    if (!el) return;
    if (drawerSkuId) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [drawerSkuId]);

  const statusQuery = useQuery({
    queryKey: ['inventory-sales-analytics-status'],
    queryFn: () => api.getInventorySalesAnalyticsStatus(),
    refetchInterval: (query) => (query.state.data?.running ? 2000 : false),
  });

  const filterParams = {
    q: applied.q || undefined,
    warehouseCodes: applied.warehouseCodes.length ? applied.warehouseCodes : undefined,
    projectGroups: applied.projectGroups.length ? applied.projectGroups : undefined,
    lifecycles: applied.lifecycles.length ? applied.lifecycles : undefined,
    primaryRisk: applied.primaryRisk || undefined,
    salesCountry: applied.salesCountry || undefined,
    fulfillmentRegion: applied.fulfillmentRegion || undefined,
    coverBand: applied.coverBand || undefined,
    includeIdle: applied.hideIdle ? undefined : true,
    productScope,
  };

  /** 筛选项候选：不受品类/仓/生命周期筛选影响，避免选项被当前选择掏空 */
  const facetOptionsQuery = useQuery({
    queryKey: ['inventory-sales-analytics-facet-options', productScope, applied.hideIdle],
    queryFn: () =>
      api.getInventorySalesAnalyticsOverview({
        productScope,
        includeIdle: applied.hideIdle ? undefined : true,
      }),
  });

  const overviewQuery = useQuery({
    queryKey: ['inventory-sales-analytics-overview', applied, productScope],
    queryFn: () => api.getInventorySalesAnalyticsOverview(filterParams),
  });

  const rowsQuery = useQuery({
    queryKey: ['inventory-sales-analytics-rows', applied, page, pageSize, productScope],
    queryFn: () =>
      api.getInventorySalesAnalyticsRows({
        ...filterParams,
        page,
        pageSize,
      }),
  });

  const skuDetailQuery = useQuery({
    queryKey: ['inventory-sales-analytics-sku', drawerSkuId],
    queryFn: () => api.getInventorySalesAnalyticsSku(drawerSkuId as string),
    enabled: !!drawerSkuId,
  });

  useEffect(() => {
    setPage(1);
  }, [productScope]);

  const rebuild = useMutation({
    mutationFn: () => api.rebuildInventorySalesAnalytics(),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['inventory-sales-analytics-status'] });
      await qc.invalidateQueries({ queryKey: ['inventory-sales-analytics-rows'] });
      await qc.invalidateQueries({ queryKey: ['inventory-sales-analytics-overview'] });
      await qc.invalidateQueries({ queryKey: ['inventory-sales-analytics-facet-options'] });
      await qc.invalidateQueries({ queryKey: ['inventory-sales-analytics-sku'] });
    },
    onError: async () => {
      await qc.invalidateQueries({ queryKey: ['inventory-sales-analytics-status'] });
    },
  });

  const syncDraftFromApplied = (next: AppliedFilters) => {
    setQ(next.q);
    setWarehouseCodes(next.warehouseCodes);
    setProjectGroups(next.projectGroups);
    setLifecycles(next.lifecycles);
    setSalesCountry(next.salesCountry);
    setFulfillmentRegion(next.fulfillmentRegion);
    setPrimaryRisk(next.primaryRisk);
    setCoverBand(next.coverBand);
    setHideIdle(next.hideIdle);
  };

  const applyFilters = (next?: AppliedFilters) => {
    const payload =
      next ??
      ({
        q,
        warehouseCodes,
        projectGroups,
        lifecycles,
        salesCountry,
        fulfillmentRegion,
        primaryRisk,
        coverBand,
        hideIdle,
      } satisfies AppliedFilters);
    setPage(1);
    setApplied(payload);
    if (next) syncDraftFromApplied(next);
  };

  const onFacetBucket = (dim: FacetDim, bucket: InventorySalesBreakdownBucket) => {
    const next: AppliedFilters = { ...applied };
    if (dim === 'risk') {
      next.primaryRisk = applied.primaryRisk === bucket.key ? '' : bucket.key;
    } else if (dim === 'warehouse') {
      next.warehouseCodes = toggleMultiValue(applied.warehouseCodes, bucket.key);
    } else if (dim === 'lifecycle') {
      next.lifecycles = toggleMultiValue(applied.lifecycles, bucket.key);
    } else {
      next.coverBand = applied.coverBand === bucket.key ? '' : bucket.key;
    }
    applyFilters(next);
  };

  const clearFacetFilters = () => {
    applyFilters({
      ...applied,
      warehouseCodes: [],
      projectGroups: [],
      lifecycles: [],
      primaryRisk: '',
      coverBand: '',
    });
  };

  const warehouseOptions = useMemo<MultiOption[]>(() => {
    const fromMeta = statusQuery.data?.ready?.meta?.warehouses ?? [];
    if (fromMeta.length) {
      return fromMeta.map((code) => ({ value: code, label: cubeWarehouseLabel(code) }));
    }
    return (facetOptionsQuery.data?.breakdowns.byWarehouse ?? []).map((b) => ({
      value: b.key,
      label: b.label,
    }));
  }, [statusQuery.data?.ready?.meta?.warehouses, facetOptionsQuery.data]);

  const lifecycleOptions = useMemo<MultiOption[]>(
    () =>
      (facetOptionsQuery.data?.breakdowns.byLifecycle ?? []).map((b) => ({
        value: b.key,
        label: b.label,
      })),
    [facetOptionsQuery.data],
  );

  const onToggleHideIdle = (checked: boolean) => {
    setHideIdle(checked);
    applyFilters({ ...applied, hideIdle: checked });
  };

  const onExport = async () => {
    setExporting(true);
    try {
      await api.exportInventorySalesAnalytics({
        ...filterParams,
      });
    } finally {
      setExporting(false);
    }
  };

  const status = statusQuery.data;
  const ready = status?.ready;
  const failed = status?.failed;
  const skipped = status?.skipped;
  const running = Boolean(status?.running);
  const busy = rebuild.isPending || running;
  const hasReady = Boolean(ready?.runId);

  const statusBanner = useMemo(() => {
    if (running) return { tone: 'amber', text: '正在重建存销 Cube…' };
    if (skipped) return { tone: 'amber', text: `跳过：${skipped.message ?? '源周转未发布'}` };
    if (failed) return { tone: 'red', text: `上次失败：${failed.errorMessage ?? '未知错误'}` };
    return null;
  }, [running, skipped, failed]);

  const data = rowsQuery.data;
  const overview = overviewQuery.data;

  return (
    <div className="space-y-6">
      <PageHeader
        className="mb-0"
        title="存销分析"
        description="已识别的销量按履约区域分摊：美国只进美国仓区，欧洲（含墨西哥、巴西）只进德国和平台仓_欧。英国、加拿大不摊进美欧仓。尚未识别区域的历史销量仍按原占比分摊。重建 Cube 后生效。"
      >
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-3">
          <p className="text-sm leading-9 text-text-sub">
            {ready?.snapshotDate ? `快照 ${ready.snapshotDate}` : '尚未生成'}
            {ready?.finishedAt ? ` · 生成于 ${formatDateTimeCst(ready.finishedAt)}` : ''}
          </p>
          <Button type="button" disabled={busy} onClick={() => rebuild.mutate()}>
            {busy ? '生成中…' : hasReady ? '重建 Cube' : '生成 Cube'}
          </Button>
        </div>
      </PageHeader>

      {statusBanner && (
        <div
          className={cn(
            'rounded-md border px-4 py-3 text-sm',
            statusBanner.tone === 'red'
              ? 'border-red-200 bg-red-50 text-red-700'
              : 'border-amber-200 bg-amber-50 text-amber-700',
          )}
          role="alert"
        >
          {statusBanner.text}
        </div>
      )}

      <ProductScopeSwitch />

      <DataQuerySection>
        <DataQueryToolbar className="grid w-full grid-cols-1 items-end gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
          <DataQueryField label="SKU（可多个）" className="min-w-0 w-full">
            <Input
              className="h-9 w-full font-mono"
              placeholder="多个用逗号或空格分隔"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && applyFilters()}
            />
          </DataQueryField>
          <FilterMultiSelect
            label="仓区（可多选）"
            options={warehouseOptions}
            selected={warehouseCodes}
            onChange={setWarehouseCodes}
            fullWidth
          />
          <DataQueryField label="履约区域" className="min-w-0 w-full">
            <select
              className={filterSelectClass}
              value={fulfillmentRegion}
              onChange={(e) => setFulfillmentRegion(e.target.value)}
            >
              <option value="">全部</option>
              {CUBE_FULFILLMENT_REGIONS.map((region) => (
                <option key={region.code} value={region.code}>
                  {region.label}
                </option>
              ))}
            </select>
          </DataQueryField>
          <DataQueryField label="项目组（可多选）" className="min-w-0 w-full">
            <ProjectGroupSearchSelect
              value={projectGroups}
              onChange={setProjectGroups}
              placeholder="搜索项目组…"
              className="w-full"
            />
          </DataQueryField>
          <FilterMultiSelect
            label="生命周期（可多选）"
            options={lifecycleOptions}
            selected={lifecycles}
            onChange={setLifecycles}
            fullWidth
          />
          <DataQueryField label="销售国家" className="min-w-0 w-full">
            <Input
              className="h-9 w-full"
              placeholder="可选"
              value={salesCountry}
              onChange={(e) => setSalesCountry(e.target.value)}
            />
          </DataQueryField>
          <DataQueryField label="主风险" className="min-w-0 w-full">
            <select
              className={filterSelectClass}
              value={primaryRisk}
              onChange={(e) => setPrimaryRisk(e.target.value)}
            >
              <option value="">全部</option>
              {RISK_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </DataQueryField>
          <DataQueryField label="覆盖组距" className="min-w-0 w-full">
            <select
              className={filterSelectClass}
              value={coverBand}
              onChange={(e) => setCoverBand(e.target.value)}
            >
              <option value="">全部</option>
              {COVER_BAND_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </DataQueryField>
        </DataQueryToolbar>
        <div className="flex flex-wrap items-center gap-3 border-t border-border/70 pt-4">
          <DataQuerySubmitButton size="sm" onClick={() => applyFilters()} />
          <Button type="button" variant="outline" size="sm" onClick={clearFacetFilters}>
            清除归类筛选
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={exporting || !hasReady}
            onClick={onExport}
          >
            {exporting ? '导出中…' : '导出 CSV'}
          </Button>
        </div>
      </DataQuerySection>

      <OverviewKpis overview={overview} loading={overviewQuery.isLoading} />

      <BreakdownPanel
        overview={overview}
        facetDim={facetDim}
        onFacetDimChange={setFacetDim}
        applied={applied}
        onBucketClick={onFacetBucket}
        loading={overviewQuery.isLoading}
      />

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 space-y-1.5">
              <CardTitle>明细下钻（SKU×仓）</CardTitle>
              <p className="text-sm font-normal text-text-sub">
                每一行 = 一个 SKU 在一个物理仓的存销快照。上方「命中行数」与本表分页总数相同，均来自当前筛选下的行计数（不是
                SKU 去重数）。健康监控中的缺货/滞销/失衡/未分配，也是对本表「主风险」列按行汇总。
              </p>
            </div>
            <label
              className="flex shrink-0 cursor-pointer items-center gap-1.5 text-sm text-text-sub"
              title="默认隐藏：有效供给=0 且近30日销量=0。取消勾选可调出这些空闲行。"
            >
              <input
                type="checkbox"
                className="size-3.5 rounded border-border accent-muted-foreground"
                checked={hideIdle}
                onChange={(e) => onToggleHideIdle(e.target.checked)}
              />
              隐藏无库存且无动销
            </label>
          </div>
        </CardHeader>
        {/* 与库存周转一致：保留 CardContent 两侧留白，表在框内滚动，不贴卡片边 */}
        <CardContent className="space-y-4">
          <div
            className={cn(
              inventoryTableFrameClass,
              'max-h-[min(70vh,720px)] overflow-y-auto overscroll-x-contain',
            )}
          >
            <table className="w-max min-w-full border-collapse text-sm">
              <thead className={cn(inventoryTableHeadClass, 'sticky top-0 z-10')}>
                <tr>
                  {TABLE_COLUMNS.map((col) => {
                    const numeric = !['sku', 'warehouse', 'primaryRisk'].includes(col.key);
                    return (
                      <th
                        key={col.key}
                        title={col.tip}
                        className={cn('cursor-help', numeric ? thNumClass : thTextClass)}
                      >
                        {col.label}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rowsQuery.isLoading ? (
                  <tr>
                    <td className={cn(tdTextClass, 'py-6 text-text-hint')} colSpan={11}>
                      加载中…
                    </td>
                  </tr>
                ) : rowsQuery.isError ? (
                  <tr>
                    <td className={cn(tdTextClass, 'py-6 text-red-600')} colSpan={11}>
                      加载失败：
                      {rowsQuery.error instanceof Error ? rowsQuery.error.message : '未知错误'}
                    </td>
                  </tr>
                ) : !data?.items.length ? (
                  <tr>
                    <td className={cn(tdTextClass, 'py-6 text-text-hint')} colSpan={11}>
                      暂无数据{!hasReady ? '（请先生成 Cube）' : ''}
                    </td>
                  </tr>
                ) : (
                  data.items.map((item) => (
                    <tr
                      key={item.id}
                      className="cursor-pointer border-b border-border/60 hover:bg-muted/40"
                      onClick={() => setDrawerSkuId(item.skuId)}
                    >
                      <td className={tdMonoClass}>{item.skuCode}</td>
                      <td className={tdTextClass}>
                        {cubeWarehouseLabel(item.warehouseCode)}
                      </td>
                      <td className={tdNumClass}>{fmtInt(item.effectiveQty)}</td>
                      <td className={tdNumClass}>{fmtInt(item.qtyDomesticUnshipped)}</td>
                      <td className={tdNumClass}>{fmtInt(item.sales7d)}</td>
                      <td className={tdNumClass}>{fmtInt(item.sales14d)}</td>
                      <td className={tdNumClass}>{fmtInt(item.sales30d)}</td>
                      <td className={tdNumClass}>{fmtNum(item.avgDaily30d)}</td>
                      <td className={tdNumClass}>{fmtNum(item.coverDays)}</td>
                      <td className={tdNumClass}>
                        {item.sellThrough30d == null
                          ? '—'
                          : `${(item.sellThrough30d * 100).toFixed(1)}%`}
                      </td>
                      <td
                        className={cn(
                          tdTextClass,
                          item.primaryRisk ? (RISK_TONE[item.primaryRisk] ?? '') : '',
                        )}
                      >
                        {item.primaryRisk ? (RISK_LABEL[item.primaryRisk] ?? item.primaryRisk) : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <ListPagination
            page={page}
            pageSize={pageSize}
            total={data?.total ?? 0}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </CardContent>
      </Card>

      <SkuDetailDialog
        ref={detailDialogRef}
        loading={skuDetailQuery.isLoading}
        skuId={drawerSkuId}
        productScope={productScope}
        skuCode={skuDetailQuery.data?.skuCode ?? null}
        rows={skuDetailQuery.data?.rows ?? []}
        regions={skuDetailQuery.data?.regions ?? []}
        regionSummarySource={skuDetailQuery.data?.regionSummarySource ?? 'snapshot'}
        domesticSummary={skuDetailQuery.data?.domesticSummary ?? null}
        sourceSalesAsOf={skuDetailQuery.data?.meta?.sourceSalesAsOf ?? null}
        queryReconcile={skuDetailQuery.data?.queryReconcile ?? null}
        onClose={() => setDrawerSkuId(null)}
      />
    </div>
  );
}

const DOMESTIC_INACTIVE_LINES = ['已选仓区或履约区域', '国内工厂不按仓统计'];

function OverviewKpis({
  overview,
  loading,
}: {
  overview?: InventorySalesAnalyticsOverview;
  loading: boolean;
}) {
  const t = overview?.totals;
  const domestic = overview?.domestic;
  const inactive = !loading && domestic?.applicable === false;
  const asOf = overview?.meta.sourceSalesAsOf ?? overview?.meta.snapshotDate ?? null;
  const asOfLabel = asOf ?? '—';

  const cards = [
    {
      key: 'sold',
      label: '近 30 日销量',
      tip: `当前筛选下，按仓销售占比分摊后的近 30 日销量合计；副文案为同期 7 日 / 14 日窗口。截至日为销量窗口截止日（业务日−2，因当天及昨天销量通常尚未入湖）。截至 ${asOfLabel}。`,
      value: loading ? '…' : fmtInt(t?.sales30dSum),
      lines: loading ? [] : [`截至 ${asOfLabel}`, `7 日 ${fmtInt(t?.sales7dSum)} · 14 日 ${fmtInt(t?.sales14dSum)}`],
    },
    {
      key: 'stock',
      label: '有效供给（在途+海外仓）',
      tip: '当前筛选下「有效供给」合计，与补货/规划同源：海外库存可售 + 调拨在途等；不含国内未发（见明细列）。命中行数见下方明细表说明。',
      value: loading ? '…' : fmtInt(t?.effectiveQtySum),
      lines: loading ? [] : [`命中 ${fmtInt(t?.rowCount)} 行`, '与下方明细行数相同'],
    },
    {
      key: 'cover',
      label: '可售天数（在途+海外仓）',
      tip: '有动销仓行的有效供给合计 ÷（这些行近 30 日销量 ÷ 30）。中位数是这些行各自可售天数的中位数。近 30 日没有销量的有效供给不计入。不含国内未发。',
      value: loading ? '…' : fmtNum(t?.weightedCoverDays ?? null, ' 天'),
      lines: loading ? [] : coverDayLines(t?.velocityQtySum, t?.medianCoverDays, t?.noVelocityQtySum),
    },
    {
      key: 'domestic-qty',
      label: '国内未发',
      tip: '采购跟单国内未发（待入库 / 部分入库 / 生产中），按 SKU 计一次。不按仓区拆。选了仓区或履约区域时本卡不显示数字。',
      value: loading ? '…' : inactive ? '—' : fmtInt(domestic?.qtySum ?? 0),
      lines: loading ? [] : inactive ? DOMESTIC_INACTIVE_LINES : [`${fmtInt(domestic?.skuCount ?? 0)} 个 SKU`],
    },
    {
      key: 'domestic-cover',
      label: '国内可售天数',
      tip: '有动销的国内未发合计 ÷（这些 SKU 近 30 日全网销量 ÷ 30）。中位数是这些 SKU 各自可售天数的中位数。近 30 日没有销量的件数不计入。全网销量含英国、加拿大。选了仓区或履约区域时本卡不显示数字。',
      value: loading ? '…' : inactive ? '—' : fmtNum(domestic?.weightedCoverDays ?? null, ' 天'),
      lines: loading
        ? []
        : inactive
          ? DOMESTIC_INACTIVE_LINES
          : coverDayLines(domestic?.velocityQtySum, domestic?.medianCoverDays, domestic?.noVelocityQtySum),
    },
    {
      key: 'health',
      label: '健康监控',
      tip: '数字来自下方明细「主风险」列，在同一筛选下按行计数。大数字 = 缺货+滞销+失衡+未分配之和（一行只记一种主风险；无主风险的行不计入）。',
      value: loading
        ? '…'
        : fmtInt(
            (t?.stockoutRisk ?? 0) +
              (t?.slowMoving ?? 0) +
              (t?.imbalance ?? 0) +
              (t?.unallocated ?? 0),
          ),
      lines: loading
        ? []
        : [
            `缺货 ${fmtInt(t?.stockoutRisk)} · 滞销 ${fmtInt(t?.slowMoving)}`,
            `失衡 ${fmtInt(t?.imbalance)} · 未分配 ${fmtInt(t?.unallocated)}`,
          ],
    },
  ];

  return (
    <div className="grid items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((kpi) => (
        <Card key={kpi.key} title={kpi.tip} className="h-full cursor-help">
          <CardContent className="flex h-full flex-col px-5 pb-5 pt-5">
            <p className={cn(inventoryKpiLabelClass, 'line-clamp-2 min-h-10 leading-5')}>{kpi.label}</p>
            <p className={cn(inventoryKpiValueClass, 'mt-2')}>{kpi.value}</p>
            <div className="mt-3 min-h-10 text-sm leading-5 text-text-hint">
              {kpi.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function BreakdownPanel({
  overview,
  facetDim,
  onFacetDimChange,
  applied,
  onBucketClick,
  loading,
}: {
  overview?: InventorySalesAnalyticsOverview;
  facetDim: FacetDim;
  onFacetDimChange: (d: FacetDim) => void;
  applied: AppliedFilters;
  onBucketClick: (dim: FacetDim, bucket: InventorySalesBreakdownBucket) => void;
  loading: boolean;
}) {
  const buckets = useMemo(() => {
    const b = overview?.breakdowns;
    if (!b) return [] as InventorySalesBreakdownBucket[];
    if (facetDim === 'risk') return b.byRisk;
    if (facetDim === 'warehouse') return b.byWarehouse;
    if (facetDim === 'lifecycle') return b.byLifecycle;
    return b.byCoverBand;
  }, [overview, facetDim]);

  const activeKeys = useMemo(() => {
    if (facetDim === 'risk') return applied.primaryRisk ? new Set([applied.primaryRisk]) : new Set<string>();
    if (facetDim === 'warehouse') return new Set(applied.warehouseCodes);
    if (facetDim === 'lifecycle') return new Set(applied.lifecycles);
    return applied.coverBand ? new Set([applied.coverBand]) : new Set<string>();
  }, [facetDim, applied]);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <CardTitle>五维归类</CardTitle>
            <p className="text-sm font-normal text-text-sub">
              同一筛选下互斥分组；仓区/生命周期点击可多选叠加，再点取消
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <nav className="flex flex-wrap gap-1 border-b border-border">
          {FACET_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => onFacetDimChange(tab.key)}
              className={cn(
                'relative -mb-px border-b-2 px-4 py-2.5 text-sm transition-colors',
                facetDim === tab.key
                  ? 'border-primary font-medium text-primary'
                  : 'border-transparent text-text-sub hover:text-text-main',
              )}
            >
              {tab.label}
            </button>
          ))}
        </nav>
        {loading ? (
          <p className="text-sm text-text-hint">归类加载中…</p>
        ) : !buckets.length ? (
          <p className="text-sm text-text-hint">暂无归类数据</p>
        ) : (
          <div className={inventoryTableFrameClass}>
            <table className="w-full min-w-[32rem] border-collapse text-sm">
              <thead className={inventoryTableHeadClass}>
                <tr>
                  <th className={thTextClass}>桶</th>
                  <th className={thNumClass}>行数</th>
                  <th className={thNumClass}>有效供给</th>
                  <th className={thNumClass}>30d 销</th>
                </tr>
              </thead>
              <tbody>
                {buckets.map((bucket) => {
                  const active = activeKeys.has(bucket.key);
                  return (
                    <tr
                      key={bucket.key}
                      className={cn(
                        'cursor-pointer border-b border-border/60 hover:bg-muted/40',
                        active && 'bg-orange-50',
                      )}
                      onClick={() => onBucketClick(facetDim, bucket)}
                    >
                      <td className={cn(tdTextClass, 'font-medium')}>{bucket.label}</td>
                      <td className={tdNumClass}>{fmtInt(bucket.rowCount)}</td>
                      <td className={tdNumClass}>{fmtInt(bucket.effectiveQtySum)}</td>
                      <td className={tdNumClass}>{fmtInt(bucket.sales30dSum)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const SkuDetailDialog = forwardRef<
  HTMLDialogElement,
  {
    loading: boolean;
    skuId: string | null;
    productScope: ProductScope;
    skuCode: string | null;
    rows: InventorySalesAnalyticsRowItem[];
    regions: InventorySalesRegionSummaryItem[];
    regionSummarySource: 'snapshot' | 'fallback_from_rows';
    domesticSummary: InventorySalesSkuDomesticSummary | null;
    sourceSalesAsOf: string | null;
    queryReconcile: InventorySalesAnalyticsSkuDetail['queryReconcile'];
    onClose: () => void;
  }
>(function SkuDetailDialog(
  {
    loading,
    skuId,
    productScope,
    skuCode: skuCodeProp,
    rows,
    regions,
    regionSummarySource,
    domesticSummary,
    sourceSalesAsOf,
    queryReconcile,
    onClose,
  },
  ref,
) {
  const skuCode = skuCodeProp ?? rows[0]?.skuCode ?? '';
  const timelineHref = skuId ? `/inventory/planning/${skuId}?scope=network` : '/inventory/planning';
  const unallocatedHref = skuId
    ? `/inventory/overview?tab=unallocated&skuId=${encodeURIComponent(skuId)}`
    : '/inventory/overview?tab=unallocated';

  const poolQueries = useQueries({
    queries: POOL_IDS.map((pool) => ({
      queryKey: ['inventory-sales-sku-pools', skuId, productScope, pool],
      queryFn: () =>
        api.getSupplyLots({
          skuId: skuId as string,
          pool,
          page: 1,
          pageSize: LOTS_PER_POOL_CAP,
          productScope,
        }),
      enabled: Boolean(skuId),
    })),
  });

  const unallocatedQuery = useQuery({
    queryKey: ['inventory-sales-sku-unallocated', skuId, productScope],
    queryFn: () =>
      api.getUnallocatedSupply({
        skuId: skuId as string,
        page: 1,
        pageSize: 50,
        productScope,
      }),
    enabled: Boolean(skuId),
  });

  const grouped = useMemo(() => {
    const items = poolQueries.flatMap((q) => q.data?.items ?? []);
    return groupLotsByPool(items);
  }, [poolQueries]);

  const metaByPool = useMemo(() => {
    const meta: Partial<
      Record<(typeof POOL_IDS)[number], { total: number; truncated: boolean }>
    > = {};
    for (let i = 0; i < POOL_IDS.length; i++) {
      const pool = POOL_IDS[i]!;
      const data = poolQueries[i]?.data;
      const poolTotal = data?.total ?? 0;
      const shown = data?.items?.length ?? 0;
      meta[pool] = { total: poolTotal, truncated: poolTotal > shown };
    }
    return meta;
  }, [poolQueries]);

  const lotsLoading = poolQueries.some((q) => q.isLoading);
  const lotsError = poolQueries.some((q) => q.isError);
  const unallocatedItems = unallocatedQuery.data?.items ?? [];
  const reconcileEntries = Object.entries(queryReconcile?.highlights ?? {});
  const hasUnmappedRegion = regions.some((r) => r.region === 'UNMAPPED');

  return (
    <dialog
      ref={ref}
      className="m-0 ml-auto h-full max-h-full w-full max-w-2xl border-l border-border bg-card p-0 shadow-card backdrop:bg-black/30"
      onClose={onClose}
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 flex-1">
            {skuCode ? <p className="font-mono text-sm text-text-sub">{skuCode}</p> : null}
            <h2 className="mt-1 text-module-title font-semibold text-text-main">SKU 区域与各仓存销</h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-sub">
              {skuId ? (
                <Link to={timelineHref} className="text-sm text-primary hover:underline">
                  打开库存时间轴
                </Link>
              ) : null}
              {sourceSalesAsOf ? <span>销量窗口截至 {sourceSalesAsOf}（近 30 日）</span> : null}
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>

        <div className="flex-1 space-y-8 overflow-y-auto px-5 py-4 text-sm">
          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-text-main">区域整体可售（协同视图）</h3>
              <span className="text-xs text-text-hint">
                按履约区域汇总库存与卖速，区分「仅在库」与「含在途」可售天数
              </span>
            </div>
            {!loading && regionSummarySource === 'fallback_from_rows' && regions.length > 0 ? (
              <p className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
                当前为按分仓行实时汇总（仅覆盖美/欧等已分仓区域），重建 Cube 后将包含英国、加拿大等全区域数据。
              </p>
            ) : null}
            {loading ? (
              <p className="text-text-hint">加载区域汇总…</p>
            ) : !regions.length ? (
              <p className="text-text-hint">暂无区域存销数据</p>
            ) : (
              <div className={inventoryTableFrameClass}>
                <table className="w-full border-collapse text-sm">
                  <thead className={inventoryTableHeadClass}>
                    <tr>
                      <th
                        className={cn(thTextClass, 'cursor-help')}
                        title="履约区域汇总（含英国、加拿大及未归区销量）。"
                      >
                        区域
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="区域有效供给合计 = 海外在库 + 调拨在途（不含国内未发）。"
                      >
                        有效供给
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="该区域近 30 日真实销量及日均（30日销 ÷ 30），欧洲含墨西哥、巴西。悬停可看 7d / 14d。"
                      >
                        30d / 日均
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="仅海外在库 ÷ 区域日均：在途尚未上架前，现货还能撑几天。≤ 14 天高亮提醒。"
                      >
                        在库可售
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="区域有效供给（在库+在途）÷ 区域日均：整个区域合计还能卖多久。"
                      >
                        总可售
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="区内各分仓（有动销）的最短~最长覆盖天数，用于判断是否适合区内互调。"
                      >
                        仓间区间
                      </th>
                      <th
                        className={cn(thTextClass, 'cursor-help')}
                        title="结合区域总可售、仅在库可售、仓间覆盖差异及区域参考提前期给出的协同建议。"
                      >
                        协同建议
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {regions.map((reg) => {
                      const statusMeta = COLLAB_STATUS_META[reg.collabStatus];
                      const hasRange =
                        reg.minWarehouseCoverDays != null &&
                        reg.maxWarehouseCoverDays != null &&
                        reg.minWarehouseCode != null &&
                        reg.maxWarehouseCode != null &&
                        reg.minWarehouseCode !== reg.maxWarehouseCode;
                      const rangeTip = hasRange
                        ? `最短：${cubeWarehouseLabel(reg.minWarehouseCode!)} ${fmtNum(reg.minWarehouseCoverDays, ' 天')}；最长：${cubeWarehouseLabel(reg.maxWarehouseCode!)} ${fmtNum(reg.maxWarehouseCoverDays, ' 天')}`
                        : reg.warehouseCount <= 1
                          ? '该区域仅 1 个仓区'
                          : '无多仓分摊动销可对比';
                      const statusTip = reg.regionLeadDays
                        ? `${statusMeta.tip}（参考提前期 ${reg.regionLeadDays} 天）`
                        : statusMeta.tip;
                      const onHandUrgent =
                        reg.onHandCoverDays != null &&
                        reg.onHandCoverDays <= 14 &&
                        reg.region !== 'UNMAPPED';
                      const regionTitle =
                        reg.stockSource === 'native_supplemented'
                          ? '包含未进入周转占比列的原生仓区库存（如英国/加拿大或无占比原生仓），因此有效供给可能大于下方分仓表之和。'
                          : reg.region === 'UNMAPPED'
                            ? '历史未识别区域的销量单列展示；下方分仓表已将其按全网占比分摊。'
                            : '与下方同区域各仓有效供给之和一致。';
                      return (
                        <tr key={reg.region} className="border-b border-border/60 align-top">
                          <td className={tdTextClass} title={regionTitle}>
                            <div className="font-medium text-text-main">{reg.regionLabel}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-text-hint">
                              {reg.warehouseCount > 0 ? <span>{reg.warehouseCount} 仓</span> : null}
                              {reg.stockSource === 'native_supplemented' ? (
                                <span className="rounded bg-muted px-1 py-0.5 text-[11px] text-text-sub">
                                  含原生仓
                                </span>
                              ) : null}
                              {reg.stockSource === 'sales_only' && reg.region !== 'UNMAPPED' ? (
                                <span className="text-[11px]">无在库/在途</span>
                              ) : null}
                            </div>
                          </td>
                          <td className={tdNumClass}>
                            <div className="font-medium text-text-main">{fmtInt(reg.effectiveQty)}</div>
                            <div className="mt-0.5 text-xs text-text-hint">
                              库 {fmtInt(reg.qtyAvailable)} · 途 {fmtInt(reg.qtyInTransit)}
                            </div>
                          </td>
                          <td
                            className={cn(tdNumClass, 'cursor-help')}
                            title={`7d ${fmtInt(reg.sales7d)} · 14d ${fmtInt(reg.sales14d)} · 30d ${fmtInt(reg.sales30d)}`}
                          >
                            <div>{fmtInt(reg.sales30d)}</div>
                            <div className="mt-0.5 text-xs text-text-hint">
                              {reg.avgDaily30d != null ? `日均 ${fmtNum(reg.avgDaily30d)}` : '无动销'}
                            </div>
                          </td>
                          <td
                            className={cn(
                              tdNumClass,
                              onHandUrgent ? 'font-medium text-red-600' : 'text-text-main',
                            )}
                          >
                            {fmtNum(reg.onHandCoverDays, ' 天')}
                          </td>
                          <td className={cn(tdNumClass, 'font-semibold text-text-main')}>
                            {fmtNum(reg.coverDays, ' 天')}
                          </td>
                          <td className={cn(tdNumClass, 'cursor-help text-xs text-text-sub')} title={rangeTip}>
                            {hasRange
                              ? `${fmtNum(reg.minWarehouseCoverDays)}~${fmtNum(reg.maxWarehouseCoverDays)} 天`
                              : '—'}
                          </td>
                          <td className={tdTextClass}>
                            <span
                              title={statusTip}
                              className={cn(
                                'inline-flex cursor-help items-center rounded border px-1.5 py-0.5 text-xs font-medium',
                                statusMeta.badgeClass,
                              )}
                            >
                              {statusMeta.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {!loading && domesticSummary ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/20 px-3.5 py-2.5 text-xs">
                <div className="space-y-0.5">
                  <p className="font-medium text-text-main">国内未发（全网共用）</p>
                  <p className="text-text-hint">不归属单一区域，可按各区缺口优先调拨发运</p>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-numeric tabular-nums">
                  <span>
                    未发 <strong className="text-text-main">{fmtInt(domesticSummary.qtyDomesticUnshipped)}</strong> 件
                  </span>
                  {domesticSummary.networkSales30d != null ? (
                    <span className="text-text-sub">
                      全网 30d {fmtInt(domesticSummary.networkSales30d)}（日均 {fmtNum(domesticSummary.avgDaily30d)}）
                    </span>
                  ) : null}
                  <span>
                    国内可售{' '}
                    <strong className="text-text-main">
                      {fmtNum(domesticSummary.coverDays, ' 天')}
                    </strong>
                  </span>
                </div>
              </div>
            ) : null}
            {!loading && hasUnmappedRegion ? (
              <p className="text-xs text-text-hint">
                说明：历史「未归区」销量在上表单列以保留各区真实卖速；下方分仓表仍按全网占比分摊，因此上下 30d 销量之和可能存在未归区差额。
              </p>
            ) : null}
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-text-main">各仓存销对比</h3>
            {loading ? (
              <p className="text-text-hint">加载存销…</p>
            ) : !rows.length ? (
              <p className="text-text-hint">暂无存销行</p>
            ) : (
              <div className={inventoryTableFrameClass}>
                <table className="w-full border-collapse text-sm">
                  <thead className={inventoryTableHeadClass}>
                    <tr>
                      <th
                        className={cn(thTextClass, 'cursor-help')}
                        title="周转仓区及所属履约区域。未分仓表示销售占比没能拆到美东、美西、德国等仓区。"
                      >
                        仓区
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="该仓有效供给（海外库存+在途）。不含国内未发。悬停可看在库与在途拆分。"
                      >
                        有效供给
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="采购跟单国内未发（待入库/部分入库/生产中）；SKU 级，不计入分仓有效供给。"
                      >
                        国内未发
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="近 30 天按履约区域分摊后的销量。欧洲含墨西哥、巴西。"
                      >
                        30d
                      </th>
                      <th
                        className={cn(thNumClass, 'cursor-help')}
                        title="有效供给 ÷ 日均：还能撑几天。"
                      >
                        覆盖
                      </th>
                      <th
                        className={cn(thTextClass, 'cursor-help')}
                        title="缺货风险 > 滞销 > 仓间失衡 > 未分配。"
                      >
                        主风险
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const regCode = fulfillmentRegionForCubeWarehouse(r.warehouseCode);
                      const regLabel = REGION_LABEL_BY_CODE[regCode] ?? regCode;
                      return (
                        <tr key={r.id} className="border-b border-border/60">
                          <td className={tdTextClass}>
                            <span>{cubeWarehouseLabel(r.warehouseCode)}</span>
                            <span className="ml-1.5 text-xs text-text-hint">{regLabel}</span>
                          </td>
                          <td
                            className={cn(tdNumClass, 'cursor-help')}
                            title={`在库 ${fmtInt(r.qtyAvailable)} · 在途 ${fmtInt(r.qtyInTransit)}`}
                          >
                            {fmtInt(r.effectiveQty)}
                          </td>
                          <td className={tdNumClass}>{fmtInt(r.qtyDomesticUnshipped)}</td>
                          <td className={tdNumClass}>{fmtInt(r.sales30d)}</td>
                          <td className={tdNumClass}>{fmtNum(r.coverDays)}</td>
                          <td
                            className={cn(
                              tdTextClass,
                              r.primaryRisk ? (RISK_TONE[r.primaryRisk] ?? '') : '',
                            )}
                          >
                            {r.primaryRisk
                              ? (RISK_LABEL[r.primaryRisk] ?? r.primaryRisk)
                              : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-text-main">库存明细（来源与数量）</h3>
            {lotsLoading ? <p className="text-text-hint">加载库存明细…</p> : null}
            {lotsError ? (
              <p className="text-amber-700">库存明细加载失败，请稍后重试或打开时间轴。</p>
            ) : null}
            {!lotsLoading && !lotsError ? (
              <SupplyPoolSections
                grouped={grouped}
                metaByPool={metaByPool}
                timelineHref={timelineHref}
              />
            ) : null}
          </section>

          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-text-main">未匹配库存（待补目的仓）</h3>
              <Link to={unallocatedHref} className="text-sm text-primary hover:underline">
                查看全部待补目的仓
              </Link>
            </div>
            {unallocatedQuery.isLoading ? (
              <p className="text-text-hint">加载待补目的仓…</p>
            ) : unallocatedQuery.isError ? (
              <p className="text-amber-700">待补目的仓加载失败</p>
            ) : !unallocatedItems.length ? (
              <p className="rounded-md bg-muted/20 px-3 py-2 text-text-sub">暂无未匹配库存</p>
            ) : (
              <div className={inventoryTableFrameClass}>
                <table className="w-full border-collapse text-sm">
                  <thead className={inventoryTableHeadClass}>
                    <tr>
                      <th className={thTextClass}>池</th>
                      <th className={thNumClass}>数量</th>
                      <th className={thTextClass}>可用日</th>
                      <th className={thTextClass}>调拨单号</th>
                      <th className={thTextClass}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unallocatedItems.map((row) => {
                      const docNo = resolveUnallocatedTransferDocNo(row);
                      const jumpQ = docNo || row.skuCode;
                      return (
                        <tr key={row.id} className="border-b border-border/60">
                          <td className={tdTextClass}>
                            {POOL_DISPLAY_LABEL[row.pool] ?? row.pool}
                          </td>
                          <td className={tdNumClass}>{fmtInt(row.qty)}</td>
                          <td className={tdMonoClass}>{row.availableAt ?? '未知'}</td>
                          <td className={cn(tdMonoClass, 'max-w-[12rem] truncate')} title={docNo ?? undefined}>
                            {docNo ?? '—'}
                          </td>
                          <td className={tdTextClass}>
                            <Link
                              className="text-primary hover:underline"
                              to={transferDetailHref(jumpQ)}
                            >
                              {docNo ? '调拨明细' : '按 SKU 查看'}
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {(unallocatedQuery.data?.total ?? 0) > unallocatedItems.length ? (
                  <p className="border-t border-border px-3 py-2 text-xs text-amber-700">
                    仅展示前 {unallocatedItems.length} 条，共{' '}
                    {unallocatedQuery.data?.total ?? unallocatedItems.length} 条。
                    <Link to={unallocatedHref} className="ml-1 text-primary hover:underline">
                      查看全部
                    </Link>
                  </p>
                ) : null}
              </div>
            )}
          </section>

          <details className="rounded-md border border-border/70 bg-muted/10 px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium text-text-main">
              查询快照对账
              {reconcileEntries.length
                ? `（${reconcileEntries.length}）`
                : queryReconcile?.available
                  ? ''
                  : '（无）'}
            </summary>
            <div className="mt-3 space-y-1">
              {queryReconcile?.available ? (
                reconcileEntries.length ? (
                  <dl className="space-y-1">
                    {reconcileEntries.map(([k, v]) => (
                      <div
                        key={k}
                        className="grid grid-cols-[8rem_1fr] gap-3 border-b border-border/60 py-2"
                      >
                        <dt className="text-text-sub">{k}</dt>
                        <dd className="break-all text-text-main">{v || '—'}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="text-text-hint">有快照但对账字段为空</p>
                )
              ) : (
                <p className="text-text-hint">{queryReconcile?.note ?? '无查询快照'}</p>
              )}
            </div>
          </details>
        </div>
      </div>
    </dialog>
  );
});
