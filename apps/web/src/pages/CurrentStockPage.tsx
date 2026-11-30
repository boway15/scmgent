import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { ListPagination } from '@/components/ListPagination';
import { InventorySnapshotStatusLine } from '@/components/InventorySnapshotStatusLine';
import {
  InventoryTabShell,
  inventoryFilterLabelClass,
  inventoryFilterSelectClass,
  inventoryKpiLabelClass,
  inventoryKpiValueClass,
  inventoryTableFrameClass,
  inventoryTableHeadClass,
  inventoryTableHintClass,
  inventoryTableTdClass,
  inventoryTableTdMonoClass,
  inventoryTableThClass,
} from '@/components/InventoryTabShell';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

type CurrentStockItem = {
  skuCode: string;
  qtyOverseasStock: number;
  qtyOverseas: number;
  qtyPlatform: number;
  qtyInTransit: number;
  qtyDomesticUnshipped: number;
  qtyFactory: number;
  qtyCurrent: number;
  unassignedTransit: number;
  unknownExcluded: number;
};

const PAGE_SIZE = 50;

export function CurrentStockPage() {
  const [q, setQ] = useState('');
  const [date, setDate] = useState('');
  const [page, setPage] = useState(1);

  const datesQuery = useQuery({
    queryKey: ['inventory-current-stock-dates'],
    queryFn: () => api.getCurrentStockDates(),
  });

  const listQuery = useQuery({
    queryKey: ['inventory-current-stock', date, q, page],
    queryFn: () =>
      api.getCurrentStock({
        date: date || undefined,
        q: q || undefined,
        page,
        pageSize: PAGE_SIZE,
      }),
  });

  useEffect(() => {
    if (date) return;
    const first = datesQuery.data?.items?.[0]?.snapshotDate;
    if (first) setDate(first);
  }, [date, datesQuery.data?.items]);

  const summary = listQuery.data?.summary;
  const items = (listQuery.data?.items ?? []) as CurrentStockItem[];
  const selectedDate = date || listQuery.data?.snapshotDate || '';
  const selectedMeta = (datesQuery.data?.items ?? []).find((d) => d.snapshotDate === selectedDate);
  const statusHint =
    selectedMeta?.status === 'partial'
      ? '事实表为 partial：部分权威源当日缺失或已回退昨快照，在途等字段可能不完整。'
      : null;

  return (
    <InventoryTabShell
      title="当前库存"
      description="权威口径：海外库存（海外仓 + 平台仓，库存查询，已剔除在途仓/国内仓）+ 在途（调拨明细，不含已上架）+ 国内未发（采购跟单：待入库 / 部分入库 / 生产中）。调拨明细每天 07:30 拉取，事实表随 08:50 流水线生成。"
      showProductScope={false}
      status={
        <InventorySnapshotStatusLine
          selectedSnapshotDate={(listQuery.data?.snapshotDate ?? selectedDate) || null}
          emptyMessage="尚无当前库存快照。调拨明细于每天 07:30 拉取，库存事实表在每天 08:50 流水线生成。"
          statusHint={selectedDate ? statusHint : null}
        />
      }
      kpis={
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['海外库存', summary?.qtyOverseasStock ?? summary?.qtyOverseas],
            ['在途', summary?.qtyInTransit],
            ['国内未发', summary?.qtyDomesticUnshipped ?? summary?.qtyFactory],
            ['当前库存', summary?.qtyCurrent],
          ].map(([label, value]) => (
            <Card key={String(label)}>
              <CardHeader className="pb-2">
                <p className={inventoryKpiLabelClass}>{label}</p>
              </CardHeader>
              <CardContent className={inventoryKpiValueClass}>
                {Number(value ?? 0).toLocaleString()}
              </CardContent>
            </Card>
          ))}
        </div>
      }
      cardTitle="库存明细"
      toolbar={
        <div className="flex flex-wrap items-end gap-3">
          <label className={inventoryFilterLabelClass}>
            <span>快照日期</span>
            <select
              className={inventoryFilterSelectClass}
              value={selectedDate}
              onChange={(e) => {
                setDate(e.target.value);
                setPage(1);
              }}
            >
              {(datesQuery.data?.items ?? []).map((d) => (
                <option key={d.snapshotDate} value={d.snapshotDate}>
                  {d.snapshotDate}（{d.status}）
                </option>
              ))}
              {!datesQuery.data?.items?.length ? <option value="">暂无快照</option> : null}
            </select>
          </label>
          <label className={inventoryFilterLabelClass}>
            <span>SKU</span>
            <Input
              className="h-9 w-48"
              placeholder="SKU"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
          </label>
        </div>
      }
    >
      {!selectedDate ? (
        <p className={inventoryTableHintClass}>请选择或等待快照生成。</p>
      ) : (
        <div className={inventoryTableFrameClass}>
          <table className="w-full min-w-[640px] text-sm">
            <thead className={inventoryTableHeadClass}>
              <tr>
                <th className={inventoryTableThClass}>SKU</th>
                <th className={inventoryTableThClass}>海外库存</th>
                <th className={inventoryTableThClass}>在途</th>
                <th className={inventoryTableThClass}>国内未发</th>
                <th className={inventoryTableThClass}>当前库存</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const overseasStock =
                  row.qtyOverseasStock ?? row.qtyOverseas + row.qtyPlatform;
                const domestic = row.qtyDomesticUnshipped ?? row.qtyFactory;
                return (
                  <tr key={row.skuCode} className="border-b border-border/60">
                    <td className={inventoryTableTdMonoClass}>{row.skuCode}</td>
                    <td className={`${inventoryTableTdClass} font-numeric tabular-nums`}>
                      {overseasStock.toLocaleString()}
                      {row.unknownExcluded > 0 ? (
                        <span className="ml-1 text-sm text-amber-700">
                          未归类 {row.unknownExcluded}
                        </span>
                      ) : null}
                      {row.qtyPlatform > 0 ? (
                        <span className={`ml-1 ${inventoryTableHintClass}`}>
                          含平台 {row.qtyPlatform.toLocaleString()}
                        </span>
                      ) : null}
                    </td>
                    <td className={`${inventoryTableTdClass} font-numeric tabular-nums`}>
                      {row.qtyInTransit.toLocaleString()}
                      {row.unassignedTransit > 0 ? (
                        <span className="ml-1 text-sm text-amber-700">
                          未定仓 {row.unassignedTransit}
                        </span>
                      ) : null}
                    </td>
                    <td className={`${inventoryTableTdClass} font-numeric tabular-nums`}>
                      {domestic.toLocaleString()}
                    </td>
                    <td className={`${inventoryTableTdClass} font-numeric font-medium tabular-nums`}>
                      {row.qtyCurrent.toLocaleString()}
                    </td>
                  </tr>
                );
              })}
              {!items.length ? (
                <tr>
                  <td className={`p-6 ${inventoryTableHintClass}`} colSpan={5}>
                    当前筛选下无行。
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
