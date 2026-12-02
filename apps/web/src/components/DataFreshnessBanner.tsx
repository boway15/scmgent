import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, type DataFreshness } from '@/lib/api';
import { cn, formatDateTimeCst } from '@/lib/utils';
import { useCurrentUser } from '@/hooks/useAuth';

const OVERALL_LABEL: Record<DataFreshness['overall'], string> = {
  fresh: '今日数据已就绪',
  partial: '部分源降级或回退',
  stale: '数据可能不是最新',
  running: '每日流水线运行中',
};

function headline(data: DataFreshness): string {
  const finished = data.dailyPipeline.finishedAt
    ? formatDateTimeCst(data.dailyPipeline.finishedAt)
    : null;
  if (data.overall === 'fresh' && finished) {
    return `${OVERALL_LABEL.fresh} · 更新于 ${finished}`;
  }
  if (data.overall === 'running') return OVERALL_LABEL.running;
  return OVERALL_LABEL[data.overall];
}

export function DataFreshnessBanner() {
  const user = useCurrentUser();
  const [expanded, setExpanded] = useState(false);
  const freshness = useQuery({
    queryKey: ['data-freshness'],
    queryFn: () => api.getDataFreshness(),
    staleTime: 60_000,
    refetchInterval: 60_000,
  });

  if (freshness.isLoading || freshness.isError || !freshness.data) return null;

  const data = freshness.data;
  const isAlert = data.overall === 'partial' || data.overall === 'stale';
  const canSeeTasks =
    user.data?.role?.code === 'super_admin' || user.data?.role?.code === 'admin';

  return (
    <div
      className={cn(
        'rounded-md border px-3 py-2 text-sm',
        data.overall === 'fresh' && 'border-border bg-muted/30 text-text-sub',
        data.overall === 'running' && 'border-sky-200 bg-sky-50 text-sky-900',
        isAlert && 'border-amber-200 bg-amber-50 text-amber-900',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>{headline(data)}</p>
        <div className="flex items-center gap-2">
          {canSeeTasks && isAlert ? (
            <Link to="/system/tasks" className="underline underline-offset-2">
              查看定时任务
            </Link>
          ) : null}
          <button
            type="button"
            className="text-xs underline underline-offset-2"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? '收起明细' : '展开明细'}
          </button>
        </div>
      </div>
      {expanded ? (
        <ul className="mt-2 space-y-1 text-xs">
          <li>
            销量：最新 {data.salesDaily.latestDate ?? '—'}（{data.salesDaily.status}）
          </li>
          <li>
            库存事实：{data.stockPosition.snapshotDate ?? '—'} /{' '}
            {data.stockPosition.status ?? '无'}
            {data.stockPosition.stale.length
              ? `；回退源 ${data.stockPosition.stale.join(', ')}`
              : ''}
          </li>
          <li>
            每日流水线：{data.dailyPipeline.status ?? '未跑'}
            {data.dailyPipeline.finishedAt
              ? ` · ${formatDateTimeCst(data.dailyPipeline.finishedAt)}`
              : ''}
          </li>
        </ul>
      ) : null}
    </div>
  );
}
