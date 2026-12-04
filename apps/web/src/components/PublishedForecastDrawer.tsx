import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { api, type PublishedForecastBreakdown } from '@/lib/api';

function formatDaily(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function sameToken(left: string | null | undefined, right: string | null | undefined): boolean {
  return (left ?? '').trim().toUpperCase() === (right ?? '').trim().toUpperCase();
}

type FocusSummary = {
  avg: number | null;
  values: Array<number | null>;
  platforms: string[];
};

function headerSummary(input: {
  focused: boolean;
  focusRegion: string;
  focusPlatform: string;
  focusSummary: FocusSummary | null;
  loaded: boolean;
  networkAvg: number | null | undefined;
  versionNo: string | null | undefined;
}): string {
  const version = input.versionNo ? ` 版本 ${input.versionNo}。` : '';
  if (!input.focused) {
    return `全网预测日均 ${formatDaily(input.networkAvg)}，是各周期的算术平均，0 也计入。${version}`;
  }
  const unit = input.focusPlatform
    ? `本单元 ${input.focusRegion} · ${input.focusPlatform}`
    : `本区域 ${input.focusRegion}（合并全平台）`;
  if (!input.loaded) return `${unit}。${version}`;
  if (!input.focusSummary) return `${unit} 没有已发布销售预测。下面是全渠道全平台。${version}`;
  const platNote =
    !input.focusPlatform && input.focusSummary.platforms.length
      ? `（涉及平台：${input.focusSummary.platforms.join(' / ')}）`
      : '';
  return `${unit}${platNote}。预测日均 ${formatDaily(input.focusSummary.avg)}，是各周期的算术平均，0 也计入。${version}`;
}

function PeriodList({
  periods,
  values,
  currentPeriod,
}: {
  periods: string[];
  values: Array<number | null>;
  currentPeriod: string;
}) {
  return (
    <ul className="mt-3 divide-y divide-border rounded-md border border-border/60">
      {periods.map((period, index) => (
        <li key={period} className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-sm">
          <span className="text-text-sub">
            {period}
            {period === currentPeriod ? <span className="ml-1 text-text-hint">当期</span> : null}
          </span>
          <span className="font-numeric tabular-nums text-text-main">{formatDaily(values[index])}</span>
        </li>
      ))}
    </ul>
  );
}

export function PublishedForecastDrawer({
  skuId,
  skuCode,
  salesRegion,
  platform,
  onClose,
}: {
  skuId: string;
  skuCode: string;
  salesRegion?: string | null;
  platform?: string | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const query = useQuery({
    queryKey: ['published-forecast-breakdown', skuId],
    queryFn: () => api.getPublishedForecastBreakdown(skuId),
  });
  const data = query.data;
  const focusRegion = salesRegion?.trim() ?? '';
  const focusPlatform = platform?.trim() ?? '';
  const focused = Boolean(focusRegion);

  const focusSummary = useMemo<FocusSummary | null>(() => {
    if (!data || !focused) return null;
    const matched = data.leaves.filter(
      (leaf) =>
        sameToken(leaf.salesRegion, focusRegion) &&
        (!focusPlatform || sameToken(leaf.platform, focusPlatform)),
    );
    if (!matched.length) return null;
    if (matched.length === 1 && focusPlatform) {
      const only = matched[0]!;
      return {
        avg: only.avg,
        values: only.values,
        platforms: [only.platform],
      };
    }
    const values = data.periods.map((_, idx) => {
      let sum = 0;
      let has = false;
      for (const leaf of matched) {
        const v = leaf.values[idx];
        if (v != null && Number.isFinite(v)) {
          sum += v;
          has = true;
        }
      }
      return has ? Math.round(sum * 100) / 100 : null;
    });
    const nums = values.filter((v): v is number => v != null && Number.isFinite(v));
    const avg = nums.length
      ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100
      : null;
    return {
      avg,
      values,
      platforms: [...new Set(matched.map((l) => l.platform).filter(Boolean))],
    };
  }, [data, focused, focusRegion, focusPlatform]);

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
      className="m-0 ml-auto h-full max-h-full w-full max-w-xl border-l border-border bg-card p-0 shadow-card backdrop:bg-black/30"
      onClose={onClose}
    >
      <div className="flex h-full flex-col">
        <div className="shrink-0 border-b border-border px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-mono text-sm text-text-sub">{data?.skuCode ?? skuCode}</p>
              <h2 className="mt-1 whitespace-normal break-words text-lg font-semibold leading-snug text-text-main">
                已发布销售预测
              </h2>
              <p className="mt-2 text-sm text-text-sub">
                {headerSummary({
                  focused,
                  focusRegion,
                  focusPlatform,
                  focusSummary,
                  loaded: Boolean(data),
                  networkAvg: data?.networkAvg,
                  versionNo: data?.versionNo,
                })}
              </p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm text-text-main">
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
            <div className="space-y-6">
              {focused ? (
                <section>
                  <h3 className="text-sm font-medium text-text-main">
                    {focusPlatform ? '本单元' : '本区域（全平台合并）'}
                  </h3>
                  <p className="mt-1 text-sm text-text-sub">
                    {focusPlatform ? `${focusRegion} · ${focusPlatform}` : focusRegion}
                    {!focusPlatform && focusSummary?.platforms.length
                      ? ` · 涉及平台：${focusSummary.platforms.join(' / ')}`
                      : ''}
                  </p>
                  <p className="mt-2 text-sm text-text-main">
                    预测日均{' '}
                    <span className="font-numeric tabular-nums">{formatDaily(focusSummary?.avg)}</span>
                  </p>
                  {focusSummary ? (
                    <PeriodList
                      periods={data.periods}
                      values={focusSummary.values}
                      currentPeriod={data.currentPeriod}
                    />
                  ) : (
                    <p className="mt-2 text-sm text-text-sub">
                      {focusPlatform
                        ? '这个区域×平台没有已发布销售预测。'
                        : '这个区域没有已发布销售预测。'}
                    </p>
                  )}
                </section>
              ) : null}
              <ForecastChannelSection data={data} />
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}

function ForecastChannelSection({ data }: { data: PublishedForecastBreakdown }) {
  return (
    <section>
      <h3 className="text-sm font-medium text-text-main">全渠道全平台</h3>
      <p className="mt-1 text-sm text-text-sub">
        全网预测日均 {formatDaily(data.networkAvg)}，是各周期的算术平均，0 也计入。
      </p>
      <div className="mt-3 overflow-x-auto rounded-md border border-border/60">
        <table className="min-w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-text-sub">
              <th className="px-2 py-2 font-medium">销售区域</th>
              <th className="px-2 py-2 font-medium">平台</th>
              <th className="px-2 py-2 text-right font-medium">日均</th>
              {data.periods.map((period) => (
                <th key={period} className="px-2 py-2 text-right font-medium">
                  {period}
                  {period === data.currentPeriod ? (
                    <span className="ml-1 font-normal text-text-hint">当期</span>
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border">
              <td className="px-2 py-2">全网</td>
              <td className="px-2 py-2 text-text-hint">合计</td>
              <td className="px-2 py-2 text-right font-numeric tabular-nums">{formatDaily(data.networkAvg)}</td>
              {data.network.map((value, index) => (
                <td key={data.periods[index]} className="px-2 py-2 text-right font-numeric tabular-nums">
                  {formatDaily(value)}
                </td>
              ))}
            </tr>
            {data.leaves.map((leaf) => {
              return (
                <tr
                  key={`${leaf.salesRegion}-${leaf.platform}`}
                  className="border-b border-border"
                >
                  <td className="px-2 py-2">{leaf.salesRegion}</td>
                  <td className="px-2 py-2">{leaf.platform}</td>
                  <td className="px-2 py-2 text-right font-numeric tabular-nums">{formatDaily(leaf.avg)}</td>
                  {leaf.values.map((value, index) => (
                    <td
                      key={data.periods[index]}
                      className="px-2 py-2 text-right font-numeric tabular-nums"
                    >
                      {formatDaily(value)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
