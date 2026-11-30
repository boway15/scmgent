import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import {
  InventoryTabShell,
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
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { api, type UnallocatedSupplyRow } from '@/lib/api';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import { useInventoryProjectGroupsParam } from '@/lib/inventory-project-groups-url';
import { useProductScope } from '@/lib/product-scope';
import { POOL_DISPLAY_LABEL } from '@/lib/inventory-pool-labels';
import {
  resolveUnallocatedTransferDocNo,
  transferDetailHref,
  unallocatedDataSourceLabel,
} from '@/lib/unallocated-transfer-link';

const POOL_LABEL = POOL_DISPLAY_LABEL;

function formatSuggestedDestinations(row: UnallocatedSupplyRow): string {
  if (!row.suggestedDestinations.length) {
    return '无销售占比，需在迅捷 / 飞书补目的仓或占比';
  }
  return row.suggestedDestinations
    .map((d) => `${d.warehouseCode} × ${d.qty}`)
    .join('；');
}

export function InventoryUnallocatedPage() {
  const { productScope } = useProductScope();
  const { projectGroups, setProjectGroups } = useInventoryProjectGroupsParam();
  const [searchParams, setSearchParams] = useSearchParams();
  const skuId = searchParams.get('skuId')?.trim() || undefined;
  const [pool, setPool] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');

  useEffect(() => {
    setPage(1);
  }, [skuId, pool, appliedKeyword, productScope, projectGroups]);

  const list = useQuery({
    queryKey: [
      'inventory-unallocated',
      skuId,
      pool,
      page,
      pageSize,
      appliedKeyword,
      productScope,
      projectGroups,
    ],
    queryFn: () =>
      api.getUnallocatedSupply({
        skuId,
        pool: pool === 'all' ? undefined : pool,
        page,
        pageSize,
        q: appliedKeyword || undefined,
        productScope,
        projectGroups: projectGroups.length ? projectGroups : undefined,
      }),
  });
  const total = list.data?.total ?? list.data?.count ?? 0;

  const items = list.data?.items ?? [];
  const skuCodes = useMemo(
    () => [...new Set(items.map((row) => row.skuCode))],
    [items],
  );

  return (
    <InventoryTabShell
      title="待补目的仓"
      description="在途调拨尚未指定目的仓的批次。请在飞书「调拨明细」补目的仓，等待同步后离开本页。本系统只读排查，不在此确认落仓。国内未发不在本列表。"
      actions={
        skuId ? (
          <Button
            variant="outline"
            onClick={() => {
              const next = new URLSearchParams(searchParams);
              next.delete('skuId');
              setSearchParams(next);
            }}
          >
            查看全部
          </Button>
        ) : null
      }
      kpis={
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Card>
            <CardHeader className="pb-2">
              <p className={inventoryKpiLabelClass}>待补批次</p>
            </CardHeader>
            <CardContent className={inventoryKpiValueClass}>
              {list.data?.openCount ?? list.data?.count ?? 0}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <p className={inventoryKpiLabelClass}>待补件数</p>
            </CardHeader>
            <CardContent className={inventoryKpiValueClass}>
              {list.data?.openQty ?? 0}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <p className={inventoryKpiLabelClass}>涉及 SKU</p>
            </CardHeader>
            <CardContent className={inventoryKpiValueClass}>
              {skuCodes.length}
            </CardContent>
          </Card>
        </div>
      }
      cardTitle={`待补批次（${total}）`}
      toolbar={
        <ListSearchBar
          keyword={keyword}
          onKeywordChange={setKeyword}
          onSearch={() => {
            setAppliedKeyword(keyword.trim());
            setPage(1);
          }}
          placeholder="SKU / 名称 / 工厂"
        >
          <ProjectGroupSearchSelect
            source="scoped"
            value={projectGroups}
            onChange={setProjectGroups}
            placeholder="搜索项目组…"
            className="w-56 shrink-0"
          />
          <select
            className={inventoryFilterSelectClass}
            value={pool}
            onChange={(event) => {
              setPool(event.target.value);
              setPage(1);
            }}
            aria-label="池"
          >
            <option value="all">全部池</option>
            <option value="local">{POOL_DISPLAY_LABEL.local}</option>
            <option value="in_transit">{POOL_DISPLAY_LABEL.in_transit}</option>
            <option value="overseas">{POOL_DISPLAY_LABEL.overseas}</option>
          </select>
        </ListSearchBar>
      }
    >
      {list.isLoading ? (
        <p className="text-sm text-text-sub">加载中...</p>
      ) : (
        <div className={inventoryTableFrameClass}>
          <table className="w-full text-sm">
            <thead className={inventoryTableHeadClass}>
              <tr>
                <th className={inventoryTableThClass}>SKU</th>
                <th className={inventoryTableThClass}>池</th>
                <th className={inventoryTableThClass}>数量</th>
                <th className={inventoryTableThClass}>可用日</th>
                <th className={inventoryTableThClass}>调拨单号</th>
                <th className={inventoryTableThClass}>数据来源</th>
                <th className={inventoryTableThClass}>建议落仓（按销售占比，只读）</th>
                <th className={inventoryTableThClass}>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const docNo = resolveUnallocatedTransferDocNo(row);
                const jumpQ = docNo || row.skuCode;
                const jumpLabel = docNo ? '查看调拨明细' : '按 SKU 查看调拨';
                return (
                  <tr key={row.id} className="border-b border-border/60 align-top">
                    <td className={inventoryTableTdClass}>
                      <Link
                        className="font-mono text-primary hover:underline"
                        to={`/inventory/planning/${row.skuId}?scope=network`}
                      >
                        {row.skuCode}
                      </Link>
                      <div className={inventoryTableHintClass}>{row.skuName}</div>
                    </td>
                    <td className={inventoryTableTdClass}>{POOL_LABEL[row.pool]}</td>
                    <td className={inventoryTableTdMonoClass}>{row.qty}</td>
                    <td className={inventoryTableTdMonoClass}>{row.availableAt ?? '未知'}</td>
                    <td className={inventoryTableTdMonoClass}>{docNo ?? '—'}</td>
                    <td className={inventoryTableTdClass}>
                      {unallocatedDataSourceLabel(row.pool)}
                    </td>
                    <td className={`${inventoryTableTdClass} text-text-sub`}>
                      {formatSuggestedDestinations(row)}
                    </td>
                    <td className={inventoryTableTdClass}>
                      <Link
                        className="text-primary hover:underline"
                        to={transferDetailHref(jumpQ)}
                      >
                        {jumpLabel}
                      </Link>
                    </td>
                  </tr>
                );
              })}
              {!items.length ? (
                <tr>
                  <td colSpan={8} className="p-6 text-sm text-text-sub">
                    当前没有待补目的仓的开放批次。
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}
      {!list.isLoading && total > 0 ? (
        <ListPagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} />
      ) : null}
    </InventoryTabShell>
  );
}
