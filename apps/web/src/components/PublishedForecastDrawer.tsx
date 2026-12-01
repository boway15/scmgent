import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

function formatDaily(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function PublishedForecastDrawer({
  skuId,
  skuCode,
  onClose,
}: {
  skuId: string;
  skuCode: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const query = useQuery({
    queryKey: ['published-forecast-breakdown', skuId],
    queryFn: () => api.getPublishedForecastBreakdown(skuId),
  });
  const data = query.data;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="m-0 ml-auto h-full max-h-full w-full max-w-4xl border-l border-border bg-card p-0 shadow-card backdrop:bg-black/30"
      onClose={onClose}
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border p-4">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-sm text-text-sub">{data?.skuCode ?? skuCode}</p>
            <h2 className="whitespace-normal break-words text-lg font-semibold leading-snug text-text-main">
              已发布销售预测
            </h2>
            <p className="mt-1 text-sm text-text-sub">
              预测日均 {formatDaily(data?.networkAvg)}，是下面「全网」各周期的算术平均，0 也计入。
              {data?.versionNo ? ` 版本 ${data.versionNo}。` : ''}
            </p>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
            关闭
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {query.isPending ? <p className="text-sm text-text-sub">加载中…</p> : null}
          {query.isError ? (
            <p className="text-sm text-destructive">
              {query.error instanceof Error ? query.error.message : '预测明细加载失败'}
            </p>
          ) : null}
          {data && data.periods.length === 0 ? (
            <p className="text-sm text-text-sub">这个 SKU 没有已发布销售预测。</p>
          ) : null}
          {data && data.periods.length > 0 ? (
            <table className="min-w-full border-collapse text-sm">
              <thead className="sticky top-0 z-10 bg-card">
                <tr className="border-b border-border text-left text-text-sub">
                  <th className="px-2 py-2 font-medium">销售区域</th>
                  <th className="px-2 py-2 font-medium">平台</th>
                  {data.periods.map((period) => (
                    <th key={period} className="px-2 py-2 text-right font-medium">
                      {period}
                      {period === data.currentPeriod ? (
                        <span className="ml-1 text-xs font-normal text-primary">当期</span>
                      ) : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-border bg-bg-layout font-medium">
                  <td className="px-2 py-2">全网</td>
                  <td className="px-2 py-2 text-text-hint">合计</td>
                  {data.network.map((value, index) => (
                    <td key={data.periods[index]} className="px-2 py-2 text-right font-mono tabular-nums">
                      {formatDaily(value)}
                    </td>
                  ))}
                </tr>
                {data.leaves.map((leaf) => (
                  <tr key={`${leaf.salesRegion}-${leaf.platform}`} className="border-b border-border">
                    <td className="px-2 py-2">{leaf.salesRegion}</td>
                    <td className="px-2 py-2">{leaf.platform}</td>
                    {leaf.values.map((value, index) => (
                      <td
                        key={data.periods[index]}
                        className="px-2 py-2 text-right font-mono tabular-nums"
                      >
                        {formatDaily(value)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
