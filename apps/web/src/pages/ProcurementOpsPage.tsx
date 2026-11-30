import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ListPagination } from '@/components/ListPagination';
import {
  InventoryTabShell,
  inventoryFilterLabelClass,
  inventoryFilterSelectClass,
} from '@/components/InventoryTabShell';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import { useInventoryProjectGroupsParam } from '@/lib/inventory-project-groups-url';
import {
  loadProcurementOpsVisibleColumns,
  saveProcurementOpsVisibleColumns,
} from '@/lib/procurement-ops-columns';
import { useProductScope } from '@/lib/product-scope';
import { FeishuMirrorSnapshotTable } from '@/components/FeishuMirrorSnapshotTable';
import { InventorySnapshotStatusLine } from '@/components/InventorySnapshotStatusLine';
import { useResizableColumnWidths } from '@/hooks/use-resizable-column-widths';
import {
  defaultFeishuMirrorColumnWidth,
  loadProcurementOpsColumnWidths,
  saveProcurementOpsColumnWidths,
} from '@/lib/feishu-mirror-column-widths';

const DEFAULT_PAGE_SIZE = 20;

export function ProcurementOpsPage() {
  useEffect(() => {
    document.title = '全链库存 · AJ-Agent';
    return () => {
      document.title = 'AJ-Agent';
    };
  }, []);

  const columnWidths = useResizableColumnWidths({
    storageKey: 'scm.procurement-ops.column-widths-v3',
    loadWidths: loadProcurementOpsColumnWidths,
    saveWidths: saveProcurementOpsColumnWidths,
    defaultColumnWidth: defaultFeishuMirrorColumnWidth,
    maxWidth: 360,
    legacyStorageKeys: [
      'scm.procurement-ops.column-widths-v1',
      'scm.procurement-ops.column-widths-v2',
    ],
  });
  const { productScope } = useProductScope();
  const { projectGroups, setProjectGroups } = useInventoryProjectGroupsParam();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [salesCountry, setSalesCountry] = useState('');
  const [lifecycle, setLifecycle] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [snapshotDate, setSnapshotDate] = useState('');
  const [applied, setApplied] = useState({
    q: '',
    category: '',
    salesCountry: '',
    lifecycle: '',
  });
  const [visibleColumns, setVisibleColumns] = useState<string[] | null>(null);
  const [showColumnPicker, setShowColumnPicker] = useState(false);
  const [draftColumns, setDraftColumns] = useState<string[]>([]);
  const [columnFilter, setColumnFilter] = useState('');
  const [drawerItem, setDrawerItem] = useState<{
    skuCode: string;
    payload: Record<string, string>;
  } | null>(null);
  const [exporting, setExporting] = useState(false);

  const columnDialogRef = useRef<HTMLDialogElement>(null);
  const detailDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = columnDialogRef.current;
    if (!el) return;
    if (showColumnPicker) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [showColumnPicker]);

  useEffect(() => {
    const el = detailDialogRef.current;
    if (!el) return;
    if (drawerItem) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [drawerItem]);

  const datesQuery = useQuery({
    queryKey: ['procurement-ops-dates'],
    queryFn: () => api.getProcurementOpsDates(),
  });

  useEffect(() => {
    if (snapshotDate) return;
    const first = datesQuery.data?.items?.[0]?.snapshotDate;
    if (first) setSnapshotDate(first);
  }, [snapshotDate, datesQuery.data?.items]);

  const listQuery = useQuery({
    queryKey: ['procurement-ops', applied, projectGroups, page, pageSize, snapshotDate, productScope],
    queryFn: () =>
      api.getProcurementOps({
        q: applied.q || undefined,
        projectGroups: projectGroups.length ? projectGroups : undefined,
        category: applied.category || undefined,
        salesCountry: applied.salesCountry || undefined,
        lifecycle: applied.lifecycle || undefined,
        page,
        pageSize,
        snapshotDate: snapshotDate || undefined,
        productScope,
      }),
  });

  useEffect(() => {
    setPage(1);
  }, [productScope]);

  const data = listQuery.data;
  const catalog = data?.columns ?? [];
  const defaultVisible = data?.defaultVisibleColumns?.length
    ? data.defaultVisibleColumns
    : catalog;

  const appliedColumns = useMemo(() => {
    if (visibleColumns?.length) return visibleColumns;
    return loadProcurementOpsVisibleColumns(defaultVisible);
  }, [visibleColumns, defaultVisible]);

  const selectedDate = snapshotDate || data?.selectedSnapshotDate || '';

  const applyFilters = () => {
    setPage(1);
    setApplied({ q, category, salesCountry, lifecycle });
  };

  const openColumnPicker = () => {
    setDraftColumns(appliedColumns);
    setShowColumnPicker(true);
  };

  const applyColumnPicker = () => {
    const next = draftColumns.length ? draftColumns : ['SKU'];
    setVisibleColumns(next);
    saveProcurementOpsVisibleColumns(next);
    setShowColumnPicker(false);
  };

  const toggleDraft = (id: string) => {
    setDraftColumns((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      return next.length ? next : ['SKU'];
    });
  };

  const filteredCatalog = catalog.filter((col) =>
    !columnFilter.trim()
      ? true
      : col.toLocaleLowerCase().includes(columnFilter.trim().toLocaleLowerCase()),
  );

  const onExport = async () => {
    setExporting(true);
    try {
      await api.exportProcurementOpsCsv({
        q: applied.q || undefined,
        projectGroups: projectGroups.length ? projectGroups : undefined,
        category: applied.category || undefined,
        salesCountry: applied.salesCountry || undefined,
        lifecycle: applied.lifecycle || undefined,
        snapshotDate: snapshotDate || undefined,
        productScope,
        columns: appliedColumns,
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <InventoryTabShell
        title="全链库存"
        description="飞书全链库存宽表镜像（与库存周转分维）；每日 06:00 自动同步，可切换历史日期。列头右缘可拖动调宽，点击行查看全字段。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={openColumnPicker}>
              列设置
            </Button>
            <Button variant="outline" disabled={exporting || !data?.total} onClick={() => void onExport()}>
              {exporting ? '导出中…' : '导出 CSV'}
            </Button>
          </div>
        }
        status={
          <InventorySnapshotStatusLine
            isStale={data?.isStale}
            selectedSnapshotDate={data?.selectedSnapshotDate || selectedDate || null}
            syncedAt={data?.syncedAt}
            emptyMessage="尚无全链库存快照，请等待每日 06:00 任务或在系统任务页触发。"
          />
        }
        cardTitle="全链库存"
        cardHeaderRight={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => columnWidths.resetWidths(appliedColumns)}
          >
            重置列宽
          </Button>
        }
        toolbar={
          <div className="flex flex-wrap items-end gap-3">
            <label className={inventoryFilterLabelClass}>
              <span>快照日期</span>
              <select
                className={inventoryFilterSelectClass}
                value={selectedDate}
                onChange={(e) => {
                  setSnapshotDate(e.target.value);
                  setPage(1);
                }}
              >
                {(datesQuery.data?.items ?? []).map((d) => (
                  <option key={d.snapshotDate} value={d.snapshotDate}>
                    {d.snapshotDate}（{d.rowCount} 行）
                  </option>
                ))}
                {!datesQuery.data?.items?.length ? (
                  <option value="">暂无快照</option>
                ) : null}
              </select>
            </label>
            <Input
              className="h-9 w-44"
              placeholder="SKU / 名称"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && applyFilters()}
            />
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
            <Input
              className="h-9 w-36"
              placeholder="品类"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
            <Input
              className="h-9 w-36"
              placeholder="销售国家"
              value={salesCountry}
              onChange={(e) => setSalesCountry(e.target.value)}
            />
            <Input
              className="h-9 w-36"
              placeholder="生命周期"
              value={lifecycle}
              onChange={(e) => setLifecycle(e.target.value)}
            />
            <Button onClick={applyFilters}>查询</Button>
          </div>
        }
      >
        <FeishuMirrorSnapshotTable
          columns={appliedColumns}
          items={data?.items ?? []}
          loading={listQuery.isLoading}
          getWidth={columnWidths.getWidth}
          onResizeStart={columnWidths.onResizeStart}
          layoutKey={columnWidths.layoutKey}
          onRowClick={(item) => setDrawerItem({ skuCode: item.skuCode, payload: item.payload })}
        />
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
      </InventoryTabShell>

      <dialog
        ref={columnDialogRef}
        className="m-0 ml-auto h-full max-h-full w-full max-w-md border-l border-border bg-card p-0 shadow-lg backdrop:bg-black/30"
        onClose={() => setShowColumnPicker(false)}
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h2 className="text-module-title font-semibold text-text-main">列设置</h2>
            <Button variant="outline" size="sm" onClick={() => setShowColumnPicker(false)}>
              关闭
            </Button>
          </div>
          <div className="space-y-3 overflow-y-auto p-4">
            <Input
              placeholder="筛选列名"
              value={columnFilter}
              onChange={(e) => setColumnFilter(e.target.value)}
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setDraftColumns(
                    defaultVisible.length ? [...defaultVisible] : [...catalog],
                  )
                }
              >
                恢复默认（全部）
              </Button>
              <Button size="sm" onClick={applyColumnPicker}>
                应用
              </Button>
            </div>
            <div className="space-y-1 text-sm">
              {filteredCatalog.map((col) => (
                <label key={col} className="flex items-center gap-2 py-0.5">
                  <input
                    type="checkbox"
                    checked={draftColumns.includes(col)}
                    onChange={() => toggleDraft(col)}
                  />
                  <span>{col}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </dialog>

      <dialog
        ref={detailDialogRef}
        className="m-0 ml-auto h-full max-h-full w-full max-w-lg border-l border-border bg-card p-0 shadow-lg backdrop:bg-black/30"
        onClose={() => setDrawerItem(null)}
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h2 className="text-module-title font-semibold text-text-main">
              {drawerItem?.skuCode ?? 'SKU 明细'}
            </h2>
            <Button variant="outline" size="sm" onClick={() => setDrawerItem(null)}>
              关闭
            </Button>
          </div>
          <dl className="space-y-2 overflow-y-auto p-4 text-sm">
            {Object.entries(drawerItem?.payload ?? {}).map(([key, value]) => (
              <div
                key={key}
                className="grid grid-cols-[10rem_1fr] gap-2 border-b border-border/60 py-1"
              >
                <dt className="text-text-sub">{key}</dt>
                <dd className="break-all">{value || '—'}</dd>
              </div>
            ))}
          </dl>
        </div>
      </dialog>
    </>
  );
}
