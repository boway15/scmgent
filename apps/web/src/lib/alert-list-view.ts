import type { api } from '@/lib/api';
import { INVENTORY_RISK_SCENES, PRICE_REASON_LABEL } from '@/lib/inventory-risk-scenes';
import { orderRecommendationFields, shipRecommendationFields, RECOMMEND_EMPTY } from '@/lib/alert-recommendation-display';

export type AlertListItem = Awaited<ReturnType<typeof api.getAlerts>>['items'][number];

const ACTION_LABEL = Object.fromEntries(INVENTORY_RISK_SCENES.map((item) => [item.view, item.label]));

/** 与列表 QtyCell / DateCell 一致 */
export const ALERT_EMPTY = '—';
/** 与建议列 RecommendDateCell / RecommendQtyCell 空值一致（与 alert-recommendation-display 同源） */
export { RECOMMEND_EMPTY } from '@/lib/alert-recommendation-display';

export function formatAlertQty(value: number | null | undefined): string {
  if (value == null) return ALERT_EMPTY;
  return value.toLocaleString('zh-CN');
}

/** 历史销量三列：表头「销量」下分 7/14/30 天（区域×渠道 / SKU，截止业务日−2） */
export function formatAlertSalesDays(item: {
  turnoverSales7d?: number | null;
  turnoverSales14d?: number | null;
  turnoverSales30d?: number | null;
}): [string, string, string] {
  return [
    formatAlertQty(item.turnoverSales7d),
    formatAlertQty(item.turnoverSales14d),
    formatAlertQty(item.turnoverSales30d),
  ];
}

/** 历史销量 7/14/30 天，单格展示 */
export function formatAlertSalesWindow(item: {
  turnoverSales7d?: number | null;
  turnoverSales14d?: number | null;
  turnoverSales30d?: number | null;
}): string {
  return formatAlertSalesDays(item).join('/');
}

export function formatAlertDays(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return ALERT_EMPTY;
  return `${Math.round(value)}天`;
}

export function formatAlertDate(value: string | null | undefined): string {
  if (!value) return ALERT_EMPTY;
  return value.slice(0, 10);
}

export function formatAlertGap(value: number | null | undefined, covered?: boolean): string {
  if (covered) return '0';
  if (value == null) return ALERT_EMPTY;
  return formatAlertQty(value);
}

/** 分类与原因合一：主场景 + 即将断货时的细分原因 + 操作提示 */
export function formatAlertCategory(item: Pick<
  AlertListItem,
  'action' | 'priceReason' | 'hasShippableLots' | 'hasUnallocatedLocal'
>): string {
  const hints: string[] = [];
  if (
    (item.action === 'stockout_imminent' || item.action === 'price') &&
    item.priceReason &&
    item.priceReason !== 'already_out'
  ) {
    hints.push(PRICE_REASON_LABEL[item.priceReason] ?? item.priceReason);
  }
  if ((item.action === 'ship_urgent' || item.action === 'ship') && !item.hasShippableLots) {
    hints.push('暂无可发，等完工');
  }
  if (item.hasUnallocatedLocal) hints.push('有未定仓未发');
  const main = item.action ? (ACTION_LABEL[item.action] ?? item.action) : ALERT_EMPTY;
  if (!hints.length) return main;
  return `${main}（${hints.join('；')}）`;
}

function recommendationCells(item: AlertListItem): [string, string, string, string, string, string] {
  const order = orderRecommendationFields(item);
  const ship = shipRecommendationFields(item);
  return [
    order.yesLabel,
    order.yes ? order.date : RECOMMEND_EMPTY,
    order.qty,
    ship.yesLabel,
    ship.yes ? ship.date : RECOMMEND_EMPTY,
    ship.qty,
  ];
}

/** 导出表头：无 children 的列纵向合并两行；有 children 的列第一行合并、第二行是子列 */
export type AlertExportHeaderSpan = {
  label: string;
  children?: readonly string[];
};

/** SKU 全网导出，分组与页面表头一致；销量拆成 7/14/30 天 */
export const SKU_LIST_HEADER: readonly AlertExportHeaderSpan[] = [
  { label: 'SKU' },
  { label: '销量', children: ['7天', '14天', '30天'] },
  { label: '分类' },
  { label: '库存', children: ['工厂', '在途', '海外'] },
  { label: '预计可售天数', children: ['依据', '当期日均', '含工厂', '海外+在途', '预计断货'] },
  { label: '需求', children: ['150d', '120d', '90d'] },
  { label: '缺口', children: ['90d', '120d', '150d'] },
  { label: '建议下单', children: ['是否', '下单日期', '下单数量'] },
  { label: '建议发货', children: ['是否', '发货日期', '发货数量'] },
  {
    label: '规划（网络口径）',
    children: ['预测日均', '建议补货', '建议调拨'],
  },
];

const COVERAGE_BASIS_LABEL: Record<string, string> = {
  demand_plan: '需求计划',
  forecast: '销售预测',
  turnover: '周转日均',
};

/** 预计可售天数的扣减依据 */
export function formatCoverageBasis(value: string | null | undefined): string {
  if (!value) return ALERT_EMPTY;
  return COVERAGE_BASIS_LABEL[value] ?? value;
}

export function formatAlertAvgDaily(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return ALERT_EMPTY;
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

/** 全网建议量 × 本单元预测占比。占比缺失时没有本单元数量。 */
export function unitShareQty(
  total: number | null | undefined,
  share: number | null | undefined,
): number | null {
  if (total == null || !Number.isFinite(total)) return null;
  if (share == null || !Number.isFinite(share)) return null;
  return Math.round(Math.max(0, total) * Math.max(0, share));
}

/** 全网建议调拨：发货缺口与国内未调拨数量取小。 */
export function networkTransferTotal(item: {
  shipQty?: number | null;
  shipWindowCovered?: boolean;
  domesticUntransferredQty?: number | null;
}): number {
  if (item.shipWindowCovered) return 0;
  const gap = Math.max(0, Math.round(Number(item.shipQty) || 0));
  const pool = Math.max(0, Math.round(Number(item.domesticUntransferredQty) || 0));
  if (gap <= 0 || pool <= 0) return 0;
  return Math.min(gap, pool);
}

export function planningMetricExportValues(
  item: AlertListItem,
  daily: number | null | undefined = item.forecastAvgDaily,
  suggestedQty: number | null | undefined = item.suggestedQty,
  transferQty: number | null | undefined = item.transferQty,
): [string, string, string] {
  const transfer =
    transferQty != null && transferQty > 0 ? formatAlertQty(transferQty) : RECOMMEND_EMPTY;
  return [
    formatAlertAvgDaily(daily),
    formatAlertQty(suggestedQty),
    transfer,
  ];
}

export function skuListRowValues(item: AlertListItem): string[] {
  const [oYes, oDate, oQty, sYes, sDate, sQty] = recommendationCells(item);
  return [
    item.skuCode,
    ...formatAlertSalesDays(item),
    formatAlertCategory(item),
    formatAlertQty(item.networkLocalQty),
    formatAlertQty(item.networkInTransitQty),
    formatAlertQty(item.networkOverseasQty),
    formatCoverageBasis(item.coverageBasis),
    formatAlertAvgDaily(item.networkAvgDaily),
    formatAlertDays(item.networkBandDays),
    formatAlertDays(item.networkOnHandTransitDays),
    formatAlertDate(item.networkStockoutDate),
    formatAlertQty(item.demand150),
    formatAlertQty(item.demand120),
    formatAlertQty(item.demand90),
    formatAlertGap(item.gap90, item.orderWindowCovered),
    formatAlertGap(item.gap120, item.orderWindowCovered),
    formatAlertGap(item.gap150, item.orderWindowCovered),
    oYes,
    oDate,
    oQty,
    sYes,
    sDate,
    sQty,
    ...planningMetricExportValues(item),
  ];
}

/** SKU × 区域×渠道导出（不含「操作」列；已去掉仓库/等级/原因独立列） */
export const WAREHOUSE_LIST_HEADER: readonly AlertExportHeaderSpan[] = [
  { label: 'SKU' },
  { label: '销量', children: ['7天', '14天', '30天'] },
  { label: '履约区域' },
  { label: '平台' },
  { label: '分类' },
  { label: '天数' },
  {
    label: '本单元(区域×平台)',
    children: ['工厂未定', '在途', '海外', '海外可售', '在途可售', '海外在途可售', '在途未定', '未来需求', '预计缺货'],
  },
  {
    label: '全网合计(本SKU)',
    children: ['天数', '海外在途可售', '工厂', '在途', '海外', '未来需求', '预计缺货'],
  },
  {
    label: '规划（本单元口径）',
    children: ['预测日均', '建议补货', '建议调拨'],
  },
];

export function warehouseListRowValues(item: AlertListItem): string[] {
  return [
    item.skuCode,
    ...formatAlertSalesDays(item),
    item.fulfillmentRegion ?? ALERT_EMPTY,
    item.platform ?? ALERT_EMPTY,
    formatAlertCategory(item),
    formatAlertDays(item.bandDays),
    formatAlertQty(item.awaitingInboundQty),
    formatAlertQty(item.inTransitQty),
    formatAlertQty(item.overseasQty),
    formatAlertDays(item.onHandCoverageDays),
    formatAlertDays(item.inTransitCoverageDays),
    formatAlertDays(item.warehouseOnHandTransitDays),
    formatAlertQty(item.inTransitUndatedQty),
    formatAlertQty(item.futureNeedQty),
    formatAlertDate(item.projectedStockoutDate),
    formatAlertDays(item.networkBandDays),
    formatAlertDays(item.networkOnHandTransitDays),
    formatAlertQty(item.networkLocalQty),
    formatAlertQty(item.networkInTransitQty),
    formatAlertQty(item.networkOverseasQty),
    formatAlertQty(item.networkFutureNeedQty),
    formatAlertDate(item.networkStockoutDate),
    ...planningMetricExportValues(
      item,
      item.unitForecastPeriodAvg,
      unitShareQty(item.suggestedQty, item.unitForecastShare),
      unitShareQty(networkTransferTotal(item), item.unitForecastShare),
    ),
  ];
}
