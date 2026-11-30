import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ListPagination } from '@/components/ListPagination';
import { InventoryPoolsSkuDrawer } from '@/components/InventoryPoolsSkuDrawer';
import {
  InventoryTabShell,
  inventoryFilterLabelClass,
  inventoryFilterSelectClass,
  inventoryTableFrameClass,
  inventoryTableHeadClass,
  inventoryTableHintClass,
  inventoryTableTdClass,
  inventoryTableTdMonoClass,
  inventoryTableThClass,
} from '@/components/InventoryTabShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, type SupplyLotSummaryFilters, type SupplyLotSummaryRow } from '@/lib/api';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import { useInventoryProjectGroupsParam } from '@/lib/inventory-project-groups-url';
import { useProductScope } from '@/lib/product-scope';
import { POOL_DISPLAY_LABEL } from '@/lib/inventory-pool-labels';
import { cn } from '@/lib/utils';

type AppliedPoolFilters = {
  keyword: string;
  warehouse: string;
  hasOverseas: boolean;
  hasInTransit: boolean;
  hasLocal: boolean;
  hasUndatedTransit: boolean;
  multiTransitBatch: boolean;
};

const EMPTY_APPLIED_FILTERS: AppliedPoolFilters = {
  keyword: '',
  warehouse: '',
  hasOverseas: false,
  hasInTransit: false,
  hasLocal: false,
  hasUndatedTransit: false,
  multiTransitBatch: false,
};

function hasActiveFilters(applied: AppliedPoolFilters): boolean {
  return Boolean(
    applied.keyword ||
      applied.warehouse ||
      applied.hasOverseas ||
      applied.hasInTransit ||
      applied.hasLocal ||
      applied.hasUndatedTransit ||
      applied.multiTransitBatch,
  );
}

function toSummaryFilters(applied: AppliedPoolFilters): SupplyLotSummaryFilters {
  return {
    q: applied.keyword || undefined,
    warehouse: applied.warehouse || undefined,
    hasOverseas: applied.hasOverseas || undefined,
    hasInTransit: applied.hasInTransit || undefined,
    hasLocal: applied.hasLocal || undefined,
    hasUndatedTransit: applied.hasUndatedTransit || undefined,
    multiTransitBatch: applied.multiTransitBatch || undefined,
    groupBy: 'sku',
  };
}

function skuTotalQty(row: SupplyLotSummaryRow): number {
  return row.localQty + row.inTransitQty + row.overseasQty;
}

function FilterChip({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'h-8 rounded-md border px-3 text-sm transition-colors',
        active
          ? 'border-primary bg-accent text-accent-foreground'
          : 'border-border bg-card text-text-sub hover:bg-muted hover:text-text-main',
      )}
    >
      {label}
    </button>
  );
}

type DrawerSku = {
  skuId: string;
  skuCode: string;
  skuName: string;
  localQty: number;
  inTransitQty: number;
  overseasQty: number;
};

export function InventoryPoolsPage() {
  const { productScope } = useProductScope();
  const { projectGroups, setProjectGroups } = useInventoryProjectGroupsParam();
  const [searchParams] = useSearchParams();
  const initialQ = searchParams.get('q')?.trim() ?? '';
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [keyword, setKeyword] = useState(initialQ);
  const [warehouse, setWarehouse] = useState('');
  const [hasOverseas, setHasOverseas] = useState(false);
  const [hasInTransit, setHasInTransit] = useState(false);
  const [hasLocal, setHasLocal] = useState(false);
  const [hasUndatedTransit, setHasUndatedTransit] = useState(false);
  const [multiTransitBatch, setMultiTransitBatch] = useState(false);
  const [applied, setApplied] = useState<AppliedPoolFilters>(() =>
    initialQ ? { ...EMPTY_APPLIED_FILTERS, keyword: initialQ } : EMPTY_APPLIED_FILTERS,
  );
  const [exporting, setExporting] = useState(false);
  const [drawerSku, setDrawerSku] = useState<DrawerSku | null>(null);
  const qc = useQueryClient();

  const warehouses = useQuery({
    queryKey: ['inventory-pool-warehouses'],
    queryFn: () => api.getSupplyLotWarehouses(),
  });

  useEffect(() => {
    setPage(1);
  }, [applied, productScope, projectGroups]);

  const list = useQuery({
    queryKey: ['inventory-pools-sku-summary', page, pageSize, applied, productScope, projectGroups],
    queryFn: () =>
      api.getSupplyLotSummaries({
        ...toSummaryFilters(applied),
        page,
        pageSize,
        productScope,
        projectGroups: projectGroups.length ? projectGroups : undefined,
      }),
  });

  const sync = useMutation({
    mutationFn: api.syncSupplyLots,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-pools-sku-summary'] });
      qc.invalidateQueries({ queryKey: ['inventory-pools-sku-drawer'] });
      qc.invalidateQueries({ queryKey: ['inventory-pool-warehouses'] });
    },
  });

  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const loading = list.isLoading;

  const applyFilters = () => {
    setPage(1);
    setApplied({
      keyword: keyword.trim(),
      warehouse: warehouse.trim(),
      hasOverseas,
      hasInTransit,
      hasLocal,
      hasUndatedTransit,
      multiTransitBatch,
    });
  };

  const resetFilters = () => {
    setKeyword('');
    setWarehouse('');
    setHasOverseas(false);
    setHasInTransit(false);
    setHasLocal(false);
    setHasUndatedTransit(false);
    setMultiTransitBatch(false);
    setPage(1);
    setApplied(EMPTY_APPLIED_FILTERS);
  };

  const onExport = async () => {
    setExporting(true);
    try {
      await api.exportSupplyLotSummariesCsv({
        ...toSummaryFilters(applied),
        productScope,
        projectGroups: projectGroups.length ? projectGroups : undefined,
      });
    } finally {
      setExporting(false);
    }
  };

  const openDrawer = (row: SupplyLotSummaryRow) => {
    setDrawerSku({
      skuId: row.skuId,
      skuCode: row.skuCode,
      skuName: row.skuName,
      localQty: row.localQty,
      inTransitQty: row.inTransitQty,
      overseasQty: row.overseasQty,
    });
  };

  return (
    <>
      <InventoryTabShell
        title="库存明细"
        description="按 SKU 查看三类库存合计（海外 / 在途 / 国内未发）；点行可看仓、单号与到货日。数据来自系统已同步的库存日结，本页只读。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={exporting || !total} onClick={() => void onExport()}>
              {exporting ? '导出中…' : '导出汇总 CSV'}
            </Button>
            <Button onClick={() => sync.mutate()} disabled={sync.isPending}>
              {sync.isPending ? '更新中…' : '更新库存'}
            </Button>
          </div>
        }
        status={
          sync.isSuccess && sync.data ? (
            <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-text-sub">
              {sync.data.lotCount > 0 ? (
                <>
                  已按库存日结
                  {sync.data.snapshotDate ? (
                    <span className="font-mono"> {sync.data.snapshotDate} </span>
                  ) : (
                    ' '
                  )}
                  刷新：共 {sync.data.lotCount} 条批次（{sync.data.eligibleCount}{' '}
                  条可进规划时间轴）。日常由定时任务自动更新，一般不必手动点。
                </>
              ) : (
                <>
                  更新完成，但未生成批次（共 0 条）。请确认库存日结任务已跑出最近一日数据；若刚部署，可稍后再点「更新库存」。
                </>
              )}
            </div>
          ) : null
        }
        cardTitle={`SKU 三类合计（${total}）`}
        toolbar={
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="w-56 shrink-0 space-y-1 text-sm">
                <span className="text-text-sub">项目组（可多选，不选为全部）</span>
                <ProjectGroupSearchSelect
                  source="scoped"
                  value={projectGroups}
                  onChange={setProjectGroups}
                  placeholder="搜索项目组…"
                  className="w-full min-w-0"
                />
              </label>
              <label className={inventoryFilterLabelClass}>
                <span>仓/位置</span>
                <select
                  className={inventoryFilterSelectClass}
                  value={warehouse}
                  onChange={(e) => setWarehouse(e.target.value)}
                >
                  <option value="">全部</option>
                  {(warehouses.data?.items ?? []).map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </label>
              <label className={inventoryFilterLabelClass}>
                <span>关键词</span>
                <Input
                  className="h-9 w-64"
                  placeholder="SKU / 名称 / 工厂"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      applyFilters();
                    }
                  }}
                />
              </label>
              <Button onClick={applyFilters}>应用筛选</Button>
              <Button variant="ghost" onClick={resetFilters}>
                重置
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <FilterChip
                active={hasOverseas}
                label="有海外库存"
                onClick={() => setHasOverseas((v) => !v)}
              />
              <FilterChip
                active={hasInTransit}
                label="有在途"
                onClick={() => setHasInTransit((v) => !v)}
              />
              <FilterChip
                active={multiTransitBatch}
                label="在途多批"
                onClick={() => setMultiTransitBatch((v) => !v)}
              />
              <FilterChip
                active={hasUndatedTransit}
                label="无期在途"
                onClick={() => setHasUndatedTransit((v) => !v)}
              />
              <FilterChip
                active={hasLocal}
                label="有国内未发"
                onClick={() => setHasLocal((v) => !v)}
              />
              <span className={inventoryTableHintClass}>
                快捷条件需点「应用筛选」后生效
              </span>
            </div>
          </>
        }
      >
        {loading ? (
          <p className="text-sm text-text-sub">加载中...</p>
        ) : (
          <div className={inventoryTableFrameClass}>
            <table className="w-full text-sm">
              <thead className={inventoryTableHeadClass}>
                <tr>
                  <th className={inventoryTableThClass}>SKU</th>
                  <th className={inventoryTableThClass}>名称</th>
                  <th className={inventoryTableThClass}>{POOL_DISPLAY_LABEL.local}</th>
                  <th className={inventoryTableThClass}>{POOL_DISPLAY_LABEL.in_transit}</th>
                  <th className={inventoryTableThClass}>{POOL_DISPLAY_LABEL.overseas}</th>
                  <th className={inventoryTableThClass}>合计</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr
                    key={row.skuId}
                    className="cursor-pointer border-b border-border/60 transition-colors hover:bg-muted/40"
                    onClick={() => openDrawer(row)}
                  >
                    <td className={`${inventoryTableTdMonoClass} text-primary`}>{row.skuCode}</td>
                    <td className={`max-w-xs ${inventoryTableTdClass}`}>{row.skuName}</td>
                    <td className={inventoryTableTdMonoClass}>{row.localQty || '—'}</td>
                    <td className={inventoryTableTdMonoClass}>
                      {row.inTransitQty || '—'}
                      {row.undatedTransitQty > 0 ? (
                        <div className="text-sm text-amber-700">无期 {row.undatedTransitQty}</div>
                      ) : null}
                    </td>
                    <td className={inventoryTableTdMonoClass}>{row.overseasQty || '—'}</td>
                    <td className={`${inventoryTableTdMonoClass} font-medium`}>
                      {skuTotalQty(row) || '—'}
                    </td>
                  </tr>
                ))}
                {!items.length ? (
                  <tr>
                    <td colSpan={6} className="p-6 text-sm text-text-sub">
                      {hasActiveFilters(applied)
                        ? '当前筛选条件下没有匹配的 SKU，请调整仓/位置、关键词或快捷条件后重试。'
                        : '暂无汇总。点「更新库存」按最近库存日结生成列表；日常由定时任务自动更新。'}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
        {!loading && total > 0 ? (
          <ListPagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} />
        ) : null}
      </InventoryTabShell>

      {drawerSku ? (
        <InventoryPoolsSkuDrawer
          skuId={drawerSku.skuId}
          skuCode={drawerSku.skuCode}
          skuName={drawerSku.skuName}
          open={Boolean(drawerSku)}
          onClose={() => setDrawerSku(null)}
          productScope={productScope}
          projectGroups={projectGroups.length ? projectGroups : undefined}
          summary={{
            localQty: drawerSku.localQty,
            inTransitQty: drawerSku.inTransitQty,
            overseasQty: drawerSku.overseasQty,
          }}
        />
      ) : null}
    </>
  );
}
