import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/lib/api';
import { ListPagination } from '@/components/ListPagination';
import { InventorySnapshotStatusLine } from '@/components/InventorySnapshotStatusLine';
import {
  InventoryTabShell,
  inventoryFilterLabelClass,
  inventoryFilterSelectClass,
  inventoryTableFrameClass,
  inventoryTableHeadClass,
  inventoryTableHintClass,
  inventoryTableTdClass,
  inventoryTableThClass,
} from '@/components/InventoryTabShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import { useInventoryProjectGroupsParam } from '@/lib/inventory-project-groups-url';

type ShelfFilter = 'open' | 'shelved' | 'all';

type AppliedTransferFilters = {
  date: string;
  q: string;
  shelf: ShelfFilter;
};

const PREFERRED_COLUMNS = [
  'SKU',
  'SKU编码',
  '调拨单号',
  '调拨明细单号',
  '单据编号',
  '明细单号',
  '调拨数量',
  '在途数量',
  '数量',
  '发货数量',
  '目的仓',
  '调入仓',
  '收货仓',
  '仓库编码',
  '运输状态',
  '调拨状态',
  '状态',
  '预计上架日期',
  '预计到仓日',
  'ETA',
  '预计上架时间',
  '预计可售日',
];

const PAGE_SIZE = 50;

export function TransferDetailPage() {
  const { projectGroups, setProjectGroups } = useInventoryProjectGroupsParam();
  const [searchParams] = useSearchParams();
  const qFromUrl = searchParams.get('q')?.trim() ?? '';
  const [q, setQ] = useState(qFromUrl);
  const [date, setDate] = useState('');
  const [shelf, setShelf] = useState<ShelfFilter>('open');
  const [page, setPage] = useState(1);
  const [applied, setApplied] = useState<AppliedTransferFilters>({
    date: '',
    q: qFromUrl,
    shelf: 'open',
  });
  const [defaultDateReady, setDefaultDateReady] = useState(false);

  useEffect(() => {
    setQ(qFromUrl);
    setApplied((prev) => ({ ...prev, q: qFromUrl }));
    setPage(1);
  }, [qFromUrl]);

  const datesQuery = useQuery({
    queryKey: ['inventory-transfer-detail-dates'],
    queryFn: () => api.getTransferDetailDates(),
  });

  useEffect(() => {
    if (defaultDateReady) return;
    const first = datesQuery.data?.items?.[0]?.snapshotDate;
    if (!first) return;
    setDate(first);
    setApplied((prev) => ({ ...prev, date: first }));
    setDefaultDateReady(true);
  }, [defaultDateReady, datesQuery.data?.items]);

  const listQuery = useQuery({
    queryKey: ['inventory-transfer-detail', applied, page, projectGroups],
    queryFn: () =>
      api.getTransferDetail({
        date: applied.date || undefined,
        q: applied.q || undefined,
        page,
        pageSize: PAGE_SIZE,
        shelf: applied.shelf,
        projectGroups: projectGroups.length ? projectGroups : undefined,
      }),
    enabled: Boolean(applied.date),
  });

  useEffect(() => {
    setPage(1);
  }, [projectGroups, applied]);

  const applyFilters = () => {
    setPage(1);
    setApplied({
      date: date.trim(),
      q: q.trim(),
      shelf,
    });
  };

  const resetFilters = () => {
    const first = datesQuery.data?.items?.[0]?.snapshotDate ?? '';
    setQ('');
    setShelf('open');
    setDate(first);
    setPage(1);
    setApplied({ date: first, q: '', shelf: 'open' });
  };

  const columns = useMemo(() => {
    const fromRun = listQuery.data?.columns ?? [];
    const preferred = PREFERRED_COLUMNS.filter((c) => fromRun.includes(c));
    const rest = fromRun.filter((c) => !PREFERRED_COLUMNS.includes(c)).slice(0, 8);
    const picked = preferred.length ? [...preferred, ...rest] : fromRun.slice(0, 12);
    return picked.length ? picked : ['SKU', '调拨数量', '目的仓', '运输状态'];
  }, [listQuery.data?.columns]);

  const items = listQuery.data?.items ?? [];
  const summary = listQuery.data?.summary;
  const selectedDate = applied.date || listQuery.data?.snapshotDate || '';

  return (
    <InventoryTabShell
      title="调拨明细"
      description="在途权威源。已上架可筛查看，不计入在途。"
      showProductScope={false}
      status={
        <InventorySnapshotStatusLine
          selectedSnapshotDate={(listQuery.data?.snapshotDate ?? selectedDate) || null}
          emptyMessage="尚无调拨明细快照。"
        />
      }
      cardTitle="调拨明细"
      cardDescription={
        summary
          ? `未上架 ${summary.openQtyRows} 行 · 已上架 ${summary.shelvedQtyRows} 行`
          : undefined
      }
      toolbar={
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
            <span>快照日期</span>
            <select
              className={inventoryFilterSelectClass}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            >
              {(datesQuery.data?.items ?? []).map((d) => (
                <option key={d.snapshotDate} value={d.snapshotDate}>
                  {d.snapshotDate}（{d.rowCount} 行）
                </option>
              ))}
              {!datesQuery.data?.items?.length ? <option value="">暂无快照</option> : null}
            </select>
          </label>
          <label className={inventoryFilterLabelClass}>
            <span>上架状态</span>
            <select
              className={inventoryFilterSelectClass}
              value={shelf}
              onChange={(e) => setShelf(e.target.value as ShelfFilter)}
            >
              <option value="open">未上架（计入在途）</option>
              <option value="shelved">仅已上架</option>
              <option value="all">全部</option>
            </select>
          </label>
          <label className={inventoryFilterLabelClass}>
            <span>SKU / 调拨单号</span>
            <Input
              className="h-9 w-56"
              placeholder="SKU / 调拨单号"
              value={q}
              onChange={(e) => setQ(e.target.value)}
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
          <span className={inventoryTableHintClass}>条件需点「应用筛选」后生效</span>
        </div>
      }
    >
      {!selectedDate ? (
        <p className={inventoryTableHintClass}>暂无数据。</p>
      ) : listQuery.isLoading ? (
        <p className={inventoryTableHintClass}>加载中...</p>
      ) : (
        <div className={inventoryTableFrameClass}>
          <table className="w-full min-w-[720px] text-sm">
            <thead className={inventoryTableHeadClass}>
              <tr>
                {columns.map((col) => (
                  <th key={col} className={inventoryTableThClass}>
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((row, idx) => (
                <tr
                  key={`${row.skuCode}-${idx}`}
                  className={
                    row.shelved
                      ? 'border-b border-border/60 bg-muted/30 text-text-hint'
                      : 'border-b border-border/60'
                  }
                >
                  {columns.map((col) => (
                    <td
                      key={col}
                      className={`${inventoryTableTdClass} whitespace-nowrap font-numeric tabular-nums`}
                    >
                      {col === 'SKU' || col === 'SKU编码'
                        ? row.skuCode
                        : (row.payload[col] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
              {!items.length ? (
                <tr>
                  <td className={`p-6 ${inventoryTableHintClass}`} colSpan={columns.length}>
                    当前筛选下无行。可切换「全部」后点「应用筛选」查看已上架。
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}
      {(listQuery.data?.total ?? 0) > 0 ? (
        <ListPagination
          page={page}
          pageSize={PAGE_SIZE}
          total={listQuery.data?.total ?? 0}
          onPageChange={setPage}
        />
      ) : null}
    </InventoryTabShell>
  );
}
