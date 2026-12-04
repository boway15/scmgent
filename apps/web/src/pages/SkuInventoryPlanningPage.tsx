import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/PageHeader';
import { InventoryHealthBadge } from '@/components/InventoryHealthBadge';
import { SupplyPoolSections } from '@/components/inventory-pool-lot-tables';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api, type SkuPlanningView } from '@/lib/api';
import {
  formatDemandGateFlags,
  formatHealthStatusLabel,
  formatPlanningWarehouseLabel,
  PLANNING_FIELD_TIPS,
  PLANNING_TERM_LEGEND,
} from '@/lib/inventory-planning-glossary';
import { POOL_DISPLAY_LABEL } from '@/lib/inventory-pool-labels';
import { groupLotsByPool } from '@/lib/inventory-pools-sku-drawer';

type PlanningView = SkuPlanningView & {
  stockoutAdjusted?: boolean;
  allocation?: {
    method: 'sales_share' | 'native_warehouse' | 'unallocated';
    snapshotDate: string | null;
    overseasTotal: number;
    allocatedQty: number;
    undatedTransitQty: number;
    shareSumWarning: boolean;
  };
};

const POSITION_ROWS = [
  ['qtyAvailable', '可售库存', '+'],
  ['qtyInProduction', '生产中', '+'],
  ['qtyInTransit', '在途', '+'],
  ['qtyConfirmedOpen', '已确认开放量', '+'],
  ['qtyReserved', '已分配', '−'],
  ['qtyBackorder', '欠单', '−'],
] as const;

const LEAD_TIME_ROWS = [
  ['productionDays', '生产'],
  ['domesticDays', '国内运输'],
  ['bookingDays', '订舱'],
  ['transitDays', '国际运输'],
  ['customsDays', '清关'],
  ['inboundDays', '入仓'],
] as const;

const FIELD_TIPS = PLANNING_FIELD_TIPS;

function FieldTip({ label, tip }: { label: string; tip: string }) {
  return (
    <span className="cursor-help border-b border-dotted border-text-sub/50" title={tip}>
      {label}
    </span>
  );
}

function DecisionMetric({
  label,
  value,
  tip,
  emphasize,
}: {
  label: string;
  value: string | number;
  tip: string;
  emphasize?: boolean;
}) {
  return (
    <div className="min-w-[5.5rem]">
      <p className="text-xs text-text-sub">
        <FieldTip label={label} tip={tip} />
      </p>
      <p
        className={`mt-0.5 font-mono text-sm font-semibold ${
          emphasize ? 'text-primary' : 'text-text-main'
        }`}
      >
        {value}
      </p>
    </div>
  );
}

function leadHorizonExpectedEnding(item: PlanningView): string {
  const points = item.timeline?.points;
  if (!points?.length) return '暂无';
  const match = points.find((p) => p.horizonDays === item.leadTime.totalLeadDays);
  const point = match ?? points.reduce((best, p) => (p.horizonDays > best.horizonDays ? p : best));
  return String(Math.round(point.expectedEnding));
}

function timelinePoWarning(timeline: NonNullable<SkuPlanningView['timeline']>): string | null {
  if (timeline.uncoverableByNewPo) return '新计划已来不及覆盖确定缺货。';
  if (timeline.tooLateForNewPo) return '已过最晚下单日，新计划可能赶不上确定缺货。';
  return null;
}

function decisionConclusion(item: PlanningView): string {
  if (item.needsManualConfirm) return '需人工确认';
  if (item.suggestedQty > 0) return '建议备货';
  return '暂不备货';
}

function formatAvg(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toFixed(2);
}

function DemandMiniChart({
  recent,
  planning,
}: {
  recent: Array<{ date: string; qty: number }>;
  planning: Array<{ date: string; qty: number }>;
}) {
  const recentSlice = recent.slice(-14);
  const planSlice = planning.slice(0, Math.min(7, planning.length));
  const maxQty = Math.max(1, ...recentSlice.map((r) => r.qty), ...planSlice.map((p) => p.qty));
  return (
    <div className="flex h-14 items-end gap-0.5 rounded-md border border-dashed border-orange-200 bg-gradient-to-b from-orange-50 to-white px-1.5 py-1">
      {recentSlice.map((row) => (
        <div
          key={`s-${row.date}`}
          title={`${row.date} 实销 ${row.qty}`}
          className="flex-1 rounded-sm bg-orange-300/80"
          style={{ height: `${Math.max(8, (row.qty / maxQty) * 100)}%` }}
        />
      ))}
      {planSlice.map((row) => (
        <div
          key={`p-${row.date}`}
          title={`${row.date} 规划 ${row.qty}`}
          className="flex-1 rounded-sm bg-primary/50"
          style={{ height: `${Math.max(8, (row.qty / maxQty) * 100)}%` }}
        />
      ))}
    </div>
  );
}

function TimelineTable({ item }: { item: PlanningView }) {
  const poWarning = item.timeline ? timelinePoWarning(item.timeline) : null;
  if (!item.timeline?.points?.length) {
    return (
      <>
        <div className="grid gap-3 text-sm md:grid-cols-4">
          <div>
            <p className="text-text-sub">当前有效供给</p>
            <p className="font-mono text-text-main">{item.position.effectiveQty}</p>
          </div>
          <div>
            <p className="text-text-sub">预计断货日</p>
            <p className="font-mono text-text-main">{item.stockoutDateEstimate ?? '暂无'}</p>
          </div>
          <div>
            <p className="text-text-sub">最近预计可售日</p>
            <p className="font-mono text-text-main">
              {item.etaAvailableNearest ?? '暂无跟单补给'}
            </p>
          </div>
          <div>
            <p className="text-text-sub">再订货点</p>
            <p className="font-mono text-text-main">{item.reorderPoint ?? '暂无'}</p>
          </div>
        </div>
        <p className="text-xs text-text-hint">
          尚未生成供给批次时间轴。请先在「库存三池」同步快照/跟单，或等待每日流水线任务。
        </p>
      </>
    );
  }

  return (
    <>
      {poWarning ? (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {poWarning}
        </p>
      ) : null}
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-text-sub">
            <th className="py-2 pr-2">节点</th>
            <th className="py-2 pr-2">日期</th>
            <th className="py-2 pr-2">
              <FieldTip label="确定余额" tip={FIELD_TIPS.confirmedEnding} />
            </th>
            <th className="py-2 pr-2">
              <FieldTip label="预计余额" tip={FIELD_TIPS.expectedEnding} />
            </th>
            <th className="py-2 pr-2">
              <FieldTip label="累计需求" tip={FIELD_TIPS.cumulativeDemand} />
            </th>
            <th className="py-2 pr-2">
              <FieldTip label="管道" tip={FIELD_TIPS.plannedInbound} />
            </th>
            <th className="py-2 pr-2">本节点供给事件</th>
          </tr>
        </thead>
        <tbody>
          {item.timeline.points.map((point) => {
            const nodeEvents = (point.supplyEvents ?? []).filter(
              (event) => event.availableAt === point.asOf,
            );
            return (
              <tr
                key={point.horizonDays}
                className={
                  point.confirmedEnding <= 0 ? 'bg-red-50' : 'border-b border-border/50'
                }
              >
                <td className="py-2 pr-2 font-mono">
                  {point.horizonDays === 0 ? '今天' : `${point.horizonDays}天`}
                </td>
                <td className="py-2 pr-2 font-mono">{point.asOf}</td>
                <td
                  className={`py-2 pr-2 font-mono font-semibold ${
                    point.confirmedEnding <= 0 ? 'text-red-600' : 'text-text-main'
                  }`}
                >
                  {Math.round(point.confirmedEnding)}
                </td>
                <td className="py-2 pr-2 font-mono">{Math.round(point.expectedEnding)}</td>
                <td className="py-2 pr-2 font-mono">{Math.round(point.cumulativeDemand)}</td>
                <td className="py-2 pr-2 font-mono text-xs text-text-sub">
                  {point.plannedInbound > 0 ? `管道 +${point.plannedInbound}` : '—'}
                </td>
                <td className="py-2 pr-2 text-xs">
                  {nodeEvents.length === 0 ? (
                    <span className="text-text-hint">—</span>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {nodeEvents.map((event) => (
                        <span
                          key={`${event.pool}-${event.qty}-${event.availableAt}-${event.supplyClass}`}
                          className="rounded bg-orange-50 px-1.5 py-0.5 text-orange-900"
                        >
                          {(POOL_DISPLAY_LABEL[event.pool as keyof typeof POOL_DISPLAY_LABEL] ??
                            event.pool) + ` +${event.qty} · ${event.availableAt}`}
                        </span>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="mt-3 grid gap-2 text-xs text-text-hint sm:grid-cols-2">
        <p>
          破安全库存日：
          <span className="font-mono text-text-main">
            {item.timeline.safetyBreachDateConfirmed ?? '暂无'}
          </span>
        </p>
        <p>
          交期地平线预计余额：
          <span className="font-mono text-text-main">{leadHorizonExpectedEnding(item)}</span>
          <span className="ml-1">（交期 {item.leadTime.totalLeadDays} 天）</span>
        </p>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-text-hint">
        {item.scope === 'network'
          ? '数据源：三池开放批次里已到可用日的「确定档」。未完工的在产逻辑仓只在开放批次展示，不进确定线。'
          : '数据源：该仓三池批次。确定线=海外库存+真实预计上架日的在途；预计线=已达出货交期的国内未发；计划线仅展示管道。'}
      </p>
    </>
  );
}

function SectionLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="text-xs font-normal text-primary hover:underline">
      {label}
    </Link>
  );
}

function SupplyChainReadonlySections({
  skuCode,
  skuId,
}: {
  skuCode: string;
  skuId: string;
}) {
  const pools = useQuery({
    queryKey: ['sku-cockpit-pools', skuId],
    queryFn: () => api.getSupplyLots({ skuId, page: 1, pageSize: 100 }),
    enabled: Boolean(skuId),
  });

  const poolRows = pools.data?.items ?? [];
  const groupedLots = useMemo(() => groupLotsByPool(poolRows), [poolRows]);
  const q = encodeURIComponent(skuCode);
  const timelineHref = `/inventory/planning/${skuId}?scope=network`;

  return (
    <Card className="shadow-card">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">供给批次明细（三池）</CardTitle>
        <SectionLink to={`/inventory/overview?tab=detail&q=${q}`} label="查看全部" />
      </CardHeader>
      <CardContent>
        <p className="mb-3 text-xs leading-relaxed text-text-hint">
          本页只读系统内三池开放批次（已由现有同步写入）：海外←库存查询；在途←调拨明细（不含已上架）；国内未发←采购跟单（待入库/部分入库/生产中）。不直连飞书、不另拉 PMC 发运。
        </p>
        {pools.isLoading ? (
          <p className="text-sm text-text-sub">加载开放批次…</p>
        ) : pools.isError ? (
          <p className="text-sm text-red-600">开放批次加载失败</p>
        ) : (
          <SupplyPoolSections grouped={groupedLots} timelineHref={timelineHref} />
        )}
      </CardContent>
    </Card>
  );
}

/** Align with server resolvePlanningScope: no warehouse → network. */
function resolveClientPlanningScope(
  scopeParam: string | undefined,
  warehouseParam: string | undefined,
): 'network' | 'warehouse' {
  if (scopeParam === 'warehouse' && warehouseParam && warehouseParam !== 'ALL') {
    return 'warehouse';
  }
  return 'network';
}

export function SkuInventoryPlanningPage() {
  const { skuId = '' } = useParams<{ skuId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const warehouseParam = searchParams.get('warehouse')?.trim() || undefined;
  const scopeParam = searchParams.get('scope')?.trim().toLowerCase() || undefined;
  const scope = resolveClientPlanningScope(scopeParam, warehouseParam);
  const warehouseCode = scope === 'warehouse' ? warehouseParam : undefined;

  const warehouses = useQuery({
    queryKey: ['warehouses'],
    queryFn: api.getWarehouses,
  });
  const planning = useQuery({
    queryKey: ['inventory-planning', skuId, scope, warehouseCode],
    queryFn: () =>
      api.getSkuPlanning(skuId, {
        scope,
        warehouseCode:
          scope === 'warehouse' ? warehouseCode ?? warehouses.data?.[0]?.code : undefined,
      }),
    enabled:
      Boolean(skuId) &&
      (scope === 'network' || Boolean(warehouseCode || warehouses.data?.[0]?.code)),
  });

  const warehouseNameByCode = useMemo(
    () => new Map((warehouses.data ?? []).map((w) => [w.code, w.name])),
    [warehouses.data],
  );
  const labelWarehouse = (code: string) =>
    formatPlanningWarehouseLabel(code, warehouseNameByCode.get(code));

  if (planning.isLoading || (scope === 'warehouse' && warehouses.isLoading && !warehouseCode)) {
    return <p className="text-text-sub">加载库存规划中...</p>;
  }
  if (planning.isError || !planning.data) {
    return (
      <Card>
        <CardContent className="pt-6 text-sm text-red-600">
          {planning.error instanceof Error ? planning.error.message : '库存规划加载失败'}
        </CardContent>
      </Card>
    );
  }

  const item = planning.data as PlanningView;
  const isNetwork = item.scope === 'network';
  const showStockoutAdjustedNote =
    item.demandSource === 'historical' && item.stockoutAdjusted === true;
  const coverageLabel = Number.isFinite(item.coverageDays)
    ? `${item.coverageDays} 天`
    : '无消耗';
  const stockoutLabel =
    item.timeline?.stockoutDateConfirmed ??
    item.timeline?.stockoutDateExpected ??
    item.stockoutDateEstimate ??
    '暂无';
  const reorderLabel = item.timeline?.reorderDate ?? item.suggestedDate ?? '暂无';
  const conclusion = decisionConclusion(item);
  const evidence = item.demandEvidence;

  return (
    <div className="space-y-6">
      <PageHeader
        title={
          <>
            SKU 库存规划 · {item.skuCode}
            {item.isAccessory ? (
              <span className="ml-2 rounded bg-muted px-2 py-0.5 text-sm font-normal text-text-sub">
                配件
              </span>
            ) : null}
          </>
        }
      >
        <Link
          to={`/pmc/suggestions?sku=${encodeURIComponent(item.skuCode)}`}
          className="rounded-md border border-border bg-white px-3 py-2 text-sm text-text-main hover:bg-muted"
        >
          返回备货建议
        </Link>
      </PageHeader>

      <details className="rounded-lg border border-border bg-muted/20 px-4 py-3 text-xs text-text-sub shadow-card">
        <summary className="cursor-pointer text-sm font-medium text-text-main">英文术语对照</summary>
        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
          {PLANNING_TERM_LEGEND.map((row) => (
            <div key={row.term}>
              <dt className="font-mono text-text-main">{row.term}</dt>
              <dd className="mt-0.5 leading-relaxed">{row.meaning}</dd>
            </div>
          ))}
        </dl>
      </details>

      {/* ① 决策条 */}
      <Card className="shadow-card">
        <CardContent className="space-y-4 pt-6">
          <div className="flex flex-wrap items-center gap-3">
            {isNetwork ? (
              <span className="text-sm text-text-sub">网络规划（全网络需求）</span>
            ) : (
              <>
                <span className="rounded-md border border-border bg-muted/40 px-2 py-1 text-sm text-text-main">
                  分仓时间轴 · {labelWarehouse(item.warehouseCode)}
                </span>
                <Link
                  to={`/inventory/planning/${item.skuId}?scope=network`}
                  className="text-sm text-primary hover:underline"
                >
                  返回网络规划
                </Link>
                <label className="text-sm text-text-sub" htmlFor="planning-warehouse">
                  切换仓
                </label>
                <select
                  id="planning-warehouse"
                  className="h-10 rounded-md border border-border bg-white px-3 font-mono text-sm"
                  value={item.warehouseCode}
                  onChange={(event) => {
                    const next = new URLSearchParams(searchParams);
                    next.set('scope', 'warehouse');
                    next.set('warehouse', event.target.value);
                    setSearchParams(next);
                  }}
                >
                  {(warehouses.data ?? [])
                    .filter(
                      (warehouse) =>
                        warehouse.code !== 'OVERSEAS' &&
                        warehouse.code !== 'IN-PRODUCTION' &&
                        warehouse.code !== 'ALL',
                    )
                    .map((warehouse) => (
                      <option key={warehouse.code} value={warehouse.code}>
                        {warehouse.code} · {warehouse.name}
                      </option>
                    ))}
                </select>
              </>
            )}
            <InventoryHealthBadge health={item.healthStatus} />
            {item.coverageHealthStatus && item.coverageHealthStatus !== item.healthStatus ? (
              <span className="text-xs text-text-hint">
                覆盖天数灯（对照，不驱动下单）：
                {formatHealthStatusLabel(item.coverageHealthStatus)}
              </span>
            ) : null}
            {item.needsManualConfirm ? (
              <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-900">
                需人工确认
                {item.demandGateFlags?.length
                  ? `（${formatDemandGateFlags(item.demandGateFlags)}）`
                  : ''}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-end gap-6 border-t border-border/60 pt-4">
            <DecisionMetric
              label="结论"
              value={conclusion}
              tip="展示层结论：需人工确认优先；否则建议量>0 为建议备货，否则暂不备货。健康灯单独展示。"
              emphasize={conclusion === '建议备货' || conclusion === '需人工确认'}
            />
            <DecisionMetric
              label="建议备货量"
              value={item.suggestedQty}
              tip={FIELD_TIPS.suggestedQty}
              emphasize
            />
            <DecisionMetric label="最晚下单日" value={reorderLabel} tip={FIELD_TIPS.reorderDate} />
            <DecisionMetric label="断货日" value={stockoutLabel} tip={FIELD_TIPS.stockoutDate} />
            <DecisionMetric label="覆盖天数" value={coverageLabel} tip={FIELD_TIPS.coverageDays} />
          </div>
          <p className="text-xs leading-relaxed text-text-hint">
            有效供给 {item.position.effectiveQty}
            {' · '}日均需求 {item.avgDaily.toFixed(2)}
            {' · '}安全库存 {item.safetyStockDays} 天
            {item.suggestedDate ? ` · 建议下单 ${item.suggestedDate}` : ''}
            {item.suggestedQtyGross != null && item.suggestedQtyGross !== item.suggestedQty
              ? ` · 毛缺口 ${item.suggestedQtyGross}`
              : ''}
            {item.confirmedCoverageDays != null
              ? ` · 确定线 ${
                  Number.isFinite(item.confirmedCoverageDays)
                    ? `${Number(item.confirmedCoverageDays).toFixed(1)} 天`
                    : '∞'
                }`
              : ''}
          </p>
        </CardContent>
      </Card>

      {!isNetwork && item.allocation?.method === 'unallocated' ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          飞书无销售占比，库存记在「海外未定仓合计 OVERSEAS」，本仓确定线与 7/15/30 天预警不可用。
        </p>
      ) : null}
      {(item.unallocatedNetworkQty ?? 0) > 0 ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          出货前未定仓 {item.unallocatedNetworkQty} 件（在产 + 海外合计），发运单确定目的仓后计入各仓确定线。
          <Link
            className="ml-2 underline"
            to={`/inventory/overview?tab=unallocated&skuId=${encodeURIComponent(item.skuId)}`}
          >
            去待分配
          </Link>
        </p>
      ) : null}

      {/* ② 双栏证据舱 */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="shadow-card">
          <CardHeader>
            <CardTitle className="text-base">需求证据</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-4 text-sm">
              <div>
                <p className="text-xs text-text-sub">近 7 / 14 / 30 天日均</p>
                <p className="font-mono font-semibold text-text-main">
                  {formatAvg(evidence?.recentAvgDaily7)} / {formatAvg(evidence?.recentAvgDaily14)}{' '}
                  / {formatAvg(evidence?.recentAvgDaily30)}
                </p>
              </div>
              <div>
                <p className="text-xs text-text-sub">
                  <FieldTip label="规划日均" tip={FIELD_TIPS.avgDaily} />
                </p>
                <p className="font-mono font-semibold text-primary">{item.avgDaily.toFixed(2)}</p>
              </div>
            </div>
            {evidence?.recentDailySeries?.length ? (
              <DemandMiniChart
                recent={evidence.recentDailySeries}
                planning={evidence.planningDemandSeries ?? []}
              />
            ) : (
              <p className="text-xs text-text-hint">暂无近窗销量序列</p>
            )}
            <p className="text-xs text-text-hint">
              需求口径：{item.demandSource === 'forecast' ? '已发布销售预测' : '历史销量回退'}
              {item.planningDemandSource
                ? ` · 时间轴需求：${
                    item.planningDemandSource === 'demand_plan' ? '需求计划' : '销售预测'
                  }`
                : ''}
              {showStockoutAdjustedNote ? ' · 日需求已按有库存天数修正' : ''}
              {evidence?.recentWmape != null
                ? ` · 近窗 WMAPE ${(evidence.recentWmape * 100).toFixed(1)}%`
                : ''}
            </p>
            {item.demandUnconstrainedDaily != null ? (
              <p className="text-xs text-text-hint">
                还原近窗日均 {item.demandUnconstrainedDaily.toFixed(2)}
                {item.demandStockoutDays != null
                  ? ` · 疑似缺货约 ${item.demandStockoutDays} 天`
                  : ''}
                {item.demandCapped ? ' · 已打 1.5 倍封顶' : ''}
              </p>
            ) : null}
          </CardContent>
        </Card>

        <Card className="shadow-card">
          <CardHeader>
            <CardTitle className="text-base">供给摘要</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {isNetwork && item.supplyPools ? (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">
                    <FieldTip label="海外库存" tip={FIELD_TIPS.overseasQty} />
                  </p>
                  <p className="font-mono font-semibold">{item.supplyPools.overseasQty}</p>
                </div>
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">
                    <FieldTip label="在途" tip={FIELD_TIPS.inTransitQty} />
                  </p>
                  <p className="font-mono font-semibold">{item.supplyPools.inTransitQty}</p>
                </div>
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">
                    <FieldTip label="国内未发" tip={FIELD_TIPS.localQty} />
                  </p>
                  <p className="font-mono font-semibold">{item.supplyPools.localQty}</p>
                </div>
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">
                    <FieldTip label="无可用日" tip={FIELD_TIPS.dateUnknownQty} />
                  </p>
                  <p className="font-mono font-semibold">{item.supplyPools.dateUnknownQty}</p>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">可售</p>
                  <p className="font-mono font-semibold">{item.position.qtyAvailable}</p>
                </div>
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">在途</p>
                  <p className="font-mono font-semibold">{item.position.qtyInTransit}</p>
                </div>
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">生产中</p>
                  <p className="font-mono font-semibold">{item.position.qtyInProduction}</p>
                </div>
                <div className="rounded-md bg-bg-layout p-2">
                  <p className="text-xs text-text-sub">
                    <FieldTip label="有效供给" tip={FIELD_TIPS.effectiveQty} />
                  </p>
                  <p className="font-mono font-semibold text-primary">
                    {item.position.effectiveQty}
                  </p>
                </div>
              </div>
            )}
            <div className="flex items-center justify-between border-t border-border/60 pt-3 text-sm">
              <span className="text-text-sub">
                {isNetwork
                  ? '提前期合计（出货前生产段）'
                  : item.leadTime.profileId
                    ? '提前期合计（交期模板）'
                    : '提前期合计（分层默认）'}
              </span>
              <strong className="font-mono text-primary">{item.leadTime.totalLeadDays} 天</strong>
            </div>
            <p className="text-xs text-text-hint">
              <FieldTip label="有效供给" tip={FIELD_TIPS.effectiveQty} />{' '}
              {item.position.effectiveQty}
              {isNetwork ? ' · 网络口径含国内未发' : ' · 分仓不含国内未发'}
              ；六段明细见下方折叠区。
            </p>
          </CardContent>
        </Card>
      </div>

      {item.latePoActions && item.latePoActions.length > 0 ? (
        <Card className="shadow-card">
          <CardHeader>
            <CardTitle>新单来不及时的可选动作（只读）</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {item.latePoActions.map((action) => (
              <div key={`${action.kind}-${action.label}`} className="rounded-md border border-border p-3">
                <p className="font-medium text-text-main">{action.label}</p>
                <p className="mt-1 text-text-sub">{action.detail}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* ③ 时间轴 */}
      <Card className="shadow-card">
        <CardHeader>
          <CardTitle>
            {isNetwork ? '网络库存时间轴（未来可售投影）' : '库存时间轴（未来可售投影）'}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <TimelineTable item={item} />
        </CardContent>
      </Card>

      {/* ④ 批次溯源 */}
      <SupplyChainReadonlySections skuCode={item.skuCode} skuId={item.skuId} />

      {/* ⑤ 次要区 */}
      <details className="rounded-lg border border-border bg-card px-4 py-3 shadow-card">
        <summary className="cursor-pointer text-sm font-medium text-text-main">
          位置明细 · 提前期六段 · 分仓一览
        </summary>
        <div className="mt-4 space-y-4">
          <div className="grid gap-4 xl:grid-cols-2">
            <div>
              <h3 className="mb-2 text-sm font-semibold text-text-main">
                {isNetwork ? '网络库存位置（汇总）' : '库存位置拆分'}
              </h3>
              <div className="space-y-2 text-sm">
                {POSITION_ROWS.map(([key, label, operator]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between border-b border-border/60 pb-2"
                  >
                    <span className="text-text-sub">
                      {operator} {label}
                    </span>
                    <span className="font-mono text-text-main">{item.position[key]}</span>
                  </div>
                ))}
                <div className="flex items-center justify-between pt-1 font-semibold">
                  <span>
                    <FieldTip label="有效供给" tip={FIELD_TIPS.effectiveQty} />
                  </span>
                  <span className="font-mono text-primary">{item.position.effectiveQty}</span>
                </div>
              </div>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-text-main">供应链提前期六段</h3>
              <div className="grid grid-cols-2 gap-2 text-sm md:grid-cols-3">
                {LEAD_TIME_ROWS.map(([key, label]) => (
                  <div key={key} className="rounded-md bg-bg-layout p-3">
                    <p className="text-text-sub">{label}</p>
                    <p className="mt-1 font-mono text-lg text-text-main">
                      {item.leadTime[key]} 天
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {isNetwork && item.warehouses && item.warehouses.length > 0 ? (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-text-main">分仓一览（下钻）</h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-text-sub">
                    <th className="py-2 pr-2">仓码</th>
                    <th className="py-2 pr-2">
                      <FieldTip label="健康灯" tip={FIELD_TIPS.warehouseHealth} />
                    </th>
                    <th className="py-2 pr-2">
                      <FieldTip label="有效供给" tip={FIELD_TIPS.warehouseEffective} />
                    </th>
                    <th className="py-2 pr-2">
                      <FieldTip label="最近到货" tip={FIELD_TIPS.nearestArrival} />
                    </th>
                    <th className="py-2 pr-2">缺货日</th>
                    <th className="py-2 pr-2">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {item.warehouses.map((row) => (
                    <tr key={row.warehouseCode} className="border-b border-border/50">
                      <td className="py-2 pr-2 font-mono text-xs">
                        {labelWarehouse(row.warehouseCode)}
                      </td>
                      <td className="py-2 pr-2">
                        <InventoryHealthBadge health={row.healthStatus} />
                      </td>
                      <td className="py-2 pr-2 font-mono">{row.effectiveQty}</td>
                      <td className="py-2 pr-2 font-mono">{row.nearestAvailableAt ?? '—'}</td>
                      <td className="py-2 pr-2 text-xs text-text-hint">见分仓时间轴</td>
                      <td className="py-2 pr-2">
                        <Link
                          className="text-primary hover:underline"
                          to={`/inventory/planning/${item.skuId}?scope=warehouse&warehouse=${encodeURIComponent(row.warehouseCode)}`}
                        >
                          分仓时间轴
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </details>
    </div>
  );
}
