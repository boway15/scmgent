import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InventoryHealthBadge } from '@/components/InventoryHealthBadge';
import { formatDemandGateFlags, totalDraftQty } from '@/lib/reorder-xunjie';
import {
  draftFromRow,
  recommendedQtyOf,
  type ReorderSuggestionTableRow,
} from '@/components/ReorderSuggestionsTable';

type ChannelBreakdownItem = {
  fulfillmentRegion?: string | null;
  platform?: string | null;
  platforms?: Array<{ platform: string; weight: number }>;
  suggestedQty?: number;
  suggestedDate?: string;
  healthStatus?: string;
  coverageDays?: number | null;
  reason?: string;
  needsManualConfirm?: boolean;
  demandGateFlags?: string[];
  triggerWarehouses?: string[];
};

type Props = {
  row: ReorderSuggestionTableRow | null;
  onClose: () => void;
};

function fmtNum(v: unknown, digits = 1): string {
  if (v == null || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return digits === 0 ? String(Math.round(n)) : n.toFixed(digits);
}

export function ReorderSuggestionDetailDrawer({ row, onClose }: Props) {
  if (!row) return null;
  const metrics = (row.metrics ?? {}) as Record<string, unknown>;
  const breakdown = Array.isArray(metrics.channelBreakdown)
    ? (metrics.channelBreakdown as ChannelBreakdownItem[])
    : [];
  const triggerWarehouses = Array.isArray(metrics.triggerWarehouses)
    ? (metrics.triggerWarehouses as string[])
    : [];
  const stockoutDate =
    typeof metrics.timelineStockoutDate === 'string' ? metrics.timelineStockoutDate : null;
  const avgDaily = metrics.planningAvgDaily ?? metrics.forecastAvgDaily ?? metrics.avgDaily;
  const exportedAt =
    row.exportedAt ?? (typeof metrics.exportedAt === 'string' ? metrics.exportedAt : null);
  const exportedBy = typeof metrics.exportedBy === 'string' ? metrics.exportedBy : null;
  const recommendedQty = recommendedQtyOf(row);
  const currentQty = totalDraftQty(draftFromRow(row));

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div
        className="flex h-full w-full max-w-lg flex-col bg-card shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-mono text-base font-semibold text-text-main">{row.skuCode}</span>
              {row.healthStatus ? <InventoryHealthBadge status={row.healthStatus} /> : null}
              {row.needsManualConfirm ? (
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">
                  需复核
                </span>
              ) : null}
            </div>
            {row.merchantName || row.merchantCode ? (
              <p className="mt-0.5 truncate text-xs text-text-sub">
                {row.merchantName ?? row.merchantCode}
              </p>
            ) : null}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="关闭">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
          <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/30 p-3">
            <div>
              <div className="text-xs text-text-sub">总建议备货数</div>
              <div className="font-numeric font-medium text-text-main">
                {recommendedQty.toLocaleString('zh-CN')}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-sub">当前备货数</div>
              <div className="font-numeric font-medium text-text-main">
                {currentQty.toLocaleString('zh-CN')}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-sub">添加日期</div>
              <div className="font-numeric font-medium text-text-main">
                {row.addedDate?.replaceAll('-', '/') ?? '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-sub">建议下单日</div>
              <div className="font-numeric font-medium text-text-main">
                {row.suggestedDate?.replaceAll('-', '/') ?? '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-sub">可售天数</div>
              <div className="font-numeric font-medium text-text-main">
                {row.coverageDays != null ? `${fmtNum(row.coverageDays, 1)} 天` : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-sub">预计缺货日</div>
              <div className="font-numeric font-medium text-text-main">
                {stockoutDate ? stockoutDate.replaceAll('-', '/') : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-sub">工厂交货周期 / 总交期</div>
              <div className="font-numeric font-medium text-text-main">
                {row.leadTimeDays != null ? `${row.leadTimeDays} 天` : '未设置'}
                {' / '}
                {row.totalLeadDays != null ? `${row.totalLeadDays} 天` : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-sub">参考日均销量</div>
              <div className="font-numeric font-medium text-text-main">
                {avgDaily != null ? `${fmtNum(avgDaily, 2)} / 天` : '—'}
              </div>
            </div>
          </div>

          {row.needsManualConfirm ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <div className="font-medium">需人工复核原因</div>
              <p className="mt-1">{formatDemandGateFlags(row.demandGateFlags ?? metrics.demandGateFlags)}</p>
            </div>
          ) : null}

          {exportedAt ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
              <div className="font-medium">已导出迅捷</div>
              <p className="mt-1">
                时间：{new Date(exportedAt).toLocaleString('zh-CN')}
                {exportedBy ? ` · 操作人：${exportedBy}` : ''}
              </p>
            </div>
          ) : null}

          {triggerWarehouses.length ? (
            <div>
              <div className="mb-1 text-xs font-medium text-text-sub">关联候选仓库</div>
              <div className="flex flex-wrap gap-1.5">
                {triggerWarehouses.map((wh) => (
                  <span
                    key={wh}
                    className="rounded border border-border bg-muted/40 px-2 py-0.5 text-xs text-text-main"
                  >
                    {wh}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {breakdown.length ? (
            <div>
              <div className="mb-2 text-xs font-medium text-text-sub">
                区域构成明细（共 {breakdown.length} 项）
              </div>
              <div className="space-y-2">
                {breakdown.map((item, idx) => {
                  const platformShares = Array.isArray(item.platforms)
                    ? item.platforms
                        .filter((p) => p?.platform && Number.isFinite(p.weight) && p.weight > 0)
                        .map((p) => `${p.platform.toUpperCase()} ${Math.round(p.weight * 100)}%`)
                        .join(' / ')
                    : '';
                  return (
                    <div
                      key={`${item.fulfillmentRegion}-${item.platform}-${idx}`}
                      className="rounded-md border border-border p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-text-main">
                          {[item.fulfillmentRegion, item.platform].filter(Boolean).join(' / ') || '全网'}
                        </span>
                        <span className="font-numeric font-semibold text-primary">
                          建议 {item.suggestedQty ?? 0}
                        </span>
                      </div>
                      {platformShares ? (
                        <div className="mt-1 text-text-sub">涉及平台：{platformShares}</div>
                      ) : null}
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-text-sub">
                        <span>建议下单日：{item.suggestedDate?.replaceAll('-', '/') ?? '—'}</span>
                        <span>
                          可售：{item.coverageDays != null ? `${fmtNum(item.coverageDays, 1)}天` : '—'}
                        </span>
                      </div>
                      {item.reason ? (
                        <p className="mt-1 leading-relaxed text-text-sub">{item.reason}</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {row.reason ? (
            <div>
              <div className="mb-1 text-xs font-medium text-text-sub">建议计算说明</div>
              <p className="whitespace-pre-wrap rounded-md border border-border bg-muted/20 p-3 text-xs leading-relaxed text-text-main">
                {row.reason}
              </p>
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between border-t border-border px-5 py-3">
          {row.skuId ? (
            <Link
              to={`/inventory/planning/${row.skuId}`}
              className="text-sm font-medium text-primary hover:underline"
            >
              前往 SKU 库存规划详情 →
            </Link>
          ) : (
            <span />
          )}
          <Button variant="outline" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
      </div>
    </div>
  );
}
