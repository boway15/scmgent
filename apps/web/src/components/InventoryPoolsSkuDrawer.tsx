import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import {
  POOL_IDS,
  SupplyPoolSections,
  groupLotsByPool,
} from '@/components/inventory-pool-lot-tables';
import type { ProductScope } from '@/lib/product-scope';

const LOTS_PER_POOL_CAP = 200;

export type InventoryPoolsSkuDrawerSummary = {
  localQty: number;
  inTransitQty: number;
  overseasQty: number;
};

type Props = {
  skuId: string;
  skuCode: string;
  skuName: string;
  open: boolean;
  onClose: () => void;
  productScope: ProductScope;
  warehouse?: string;
  projectGroups?: string[];
  summary?: InventoryPoolsSkuDrawerSummary;
};

export function InventoryPoolsSkuDrawer({
  skuId,
  skuCode,
  skuName,
  open,
  onClose,
  productScope,
  warehouse,
  projectGroups,
  summary,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const poolQueries = useQueries({
    queries: POOL_IDS.map((pool) => ({
      queryKey: [
        'inventory-pools-sku-drawer',
        skuId,
        productScope,
        warehouse ?? '',
        projectGroups ?? [],
        pool,
      ],
      queryFn: () =>
        api.getSupplyLots({
          skuId,
          pool,
          warehouse: warehouse || undefined,
          page: 1,
          pageSize: LOTS_PER_POOL_CAP,
          productScope,
          projectGroups: projectGroups?.length ? projectGroups : undefined,
        }),
      enabled: open && Boolean(skuId),
    })),
  });

  const grouped = useMemo(() => {
    const items = poolQueries.flatMap((q) => q.data?.items ?? []);
    return groupLotsByPool(items);
  }, [poolQueries]);

  const lotsLoading = poolQueries.some((q) => q.isLoading);
  const lotsError = poolQueries.some((q) => q.isError);
  const anyTruncated = POOL_IDS.some((pool, i) => {
    const data = poolQueries[i]?.data;
    if (!data) return false;
    return data.total > (data.items?.length ?? 0);
  });
  const totalLotCount = poolQueries.reduce((sum, q) => sum + (q.data?.total ?? 0), 0);

  const summaryTotal = summary
    ? summary.localQty + summary.inTransitQty + summary.overseasQty
    : null;

  const summaryQtyByPool: Record<(typeof POOL_IDS)[number], number | null> = {
    local: summary?.localQty ?? null,
    in_transit: summary?.inTransitQty ?? null,
    overseas: summary?.overseasQty ?? null,
  };

  const metaByPool = useMemo(() => {
    const meta: Partial<
      Record<
        (typeof POOL_IDS)[number],
        { total: number; truncated: boolean; listSummaryQty: number | null }
      >
    > = {};
    for (let i = 0; i < POOL_IDS.length; i++) {
      const pool = POOL_IDS[i]!;
      const data = poolQueries[i]?.data;
      const poolTotal = data?.total ?? 0;
      const shown = data?.items?.length ?? 0;
      meta[pool] = {
        total: poolTotal,
        truncated: poolTotal > shown,
        listSummaryQty: summaryQtyByPool[pool],
      };
    }
    return meta;
  }, [poolQueries, summary]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const timelineHref = `/inventory/planning/${skuId}?scope=network`;

  return (
    <dialog
      ref={dialogRef}
      className="m-0 ml-auto h-full max-h-full w-full max-w-xl border-l border-border bg-card p-0 shadow-card backdrop:bg-black/30"
      onClose={onClose}
    >
      <div className="flex h-full flex-col">
        <div className="shrink-0 border-b border-border px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-mono text-sm text-text-sub">{skuCode}</p>
              <h2 className="mt-1 whitespace-normal break-words text-lg font-semibold leading-snug text-text-main">
                {skuName}
              </h2>
              <Link
                to={timelineHref}
                className="mt-2 inline-flex text-sm text-primary hover:underline"
              >
                打开库存时间轴
              </Link>
            </div>
            <Button variant="outline" size="sm" onClick={onClose}>
              关闭
            </Button>
          </div>

          {summary ? (
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <SummaryKpi label="国内未发" value={summary.localQty} />
              <SummaryKpi label="在途" value={summary.inTransitQty} />
              <SummaryKpi label="海外库存" value={summary.overseasQty} />
              <SummaryKpi label="合计" value={summaryTotal ?? '—'} emphasize />
            </div>
          ) : null}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {lotsLoading ? (
            <p className="text-sm text-text-sub">加载库存明细…</p>
          ) : null}
          {lotsError ? (
            <p className="text-sm text-amber-700">库存明细加载失败，请重试。</p>
          ) : null}

          {!lotsLoading && !lotsError ? (
            <div className="space-y-6">
              <SupplyPoolSections
                grouped={grouped}
                metaByPool={metaByPool}
                timelineHref={timelineHref}
              />

              {anyTruncated ? (
                <p className="text-xs text-amber-700">
                  部分类别批次超过单页上限（各 {LOTS_PER_POOL_CAP} 条）。
                  <Link to={timelineHref} className="ml-1 text-primary hover:underline">
                    打开时间轴查看全部
                  </Link>
                </p>
              ) : null}

              {totalLotCount === 0 &&
              !(summary && summary.localQty + summary.inTransitQty + summary.overseasQty > 0) ? (
                <p className="text-sm text-text-sub">该 SKU 没有开放批次。</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}

function SummaryKpi({
  label,
  value,
  emphasize,
}: {
  label: string;
  value: number | string;
  emphasize?: boolean;
}) {
  return (
    <div className="rounded-md border border-border/60 bg-muted/20 px-2.5 py-2">
      <p className="text-sm leading-tight text-text-sub">{label}</p>
      <p
        className={`mt-1 font-numeric tabular-nums text-text-main ${
          emphasize ? 'text-base font-semibold' : 'text-sm'
        }`}
      >
        {value}
      </p>
    </div>
  );
}
