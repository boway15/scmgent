import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db, inventorySupplyLots, reorderSuggestions, skus, spus } from '@scm/db';
import {
  forecastQuantityShare,
  meanOfForecastPeriods,
  publishedForecastDailyRecord,
  publishedNetworkAvgDaily,
} from './alert-network-coverage.js';
import { loadPlanningDemandDepsForSkus } from './demand-plan-load.js';
import {
  addInTransitWindow,
  classifyInTransitArrival,
  type InTransitWindowQty,
} from './alert-horizon-demand.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { addDaysIso } from './inventory-iso-date.js';
import {
  loadMergedPublishedForecastBySkuIds,
  loadPublishedLeafForecastBySkuIds,
  type PublishedLeafEntry,
} from './forecast-published-resolve.js';
import { readTurnoverSnapshot } from './inventory-turnover-snapshot.js';
import { resolveEffectiveMoq } from './replenishment.js';
import { CHANNEL_SHARE_HISTORY_DAYS } from './region-channel-inventory.js';
import { ALERT_SALES_REGION_SQL } from './alert-sales-windows.js';
import { normalizeSalesPlatformSync } from './sales-platform.js';
import { loadRegionMappingTables, resolveFulfillmentRegion } from './region-mapping.js';
import {
  buildRegionSupplyPools,
  buildSkuChannelWeightPlans,
  isSharedSupplyWarehouse,
  resolveUnitAllocatedSupply,
  type AlertPoolQtys,
  type AlertTransitWindowQtys,
} from './alert-list-region-channel-supply.js';
import {
  mergeRegionPlatformLeaves,
  type RegionPlatformLeaf,
} from './region-channel-planning.js';
import { calcForwardAvgDaily } from './forecast-demand.js';

export type AlertListSupply = {
  /**
   * 本单元/本仓件数。区域×渠道行为履约区×渠道计划分摊；占比为空时为 null。
   * 物理仓行：该目的仓开放批次，无批次时健康快照，仍没有则为 0。
   */
  localQty: number | null;
  overseasQty: number | null;
  inTransitQty: number | null;
  /** 本仓未来需求：待处理建议量，否则时间轴建议量，否则本仓日均 × 交期 */
  futureNeedQty: number | null;
  /** 本仓预计缺货：预警断货日，否则时间轴断货日 */
  projectedStockoutDate: string | null;
  /** 全网合计：优先 open lots 三池（stock_position 同源）；否则飞书周转；都没有则为 null */
  networkLocalQty: number | null;
  /**
   * 工厂未定：采购跟单「待入库」的未入库数量合计。
   * 待入库批次记为 production_status=completed，不按区域和平台分摊。
   */
  awaitingInboundQty: number;
  networkOverseasQty: number | null;
  networkInTransitQty: number | null;
  networkFutureNeedQty: number | null;
  /** 业务日所在月/周的生效日均：已发布预测优先，否则周转「本月预测日均」 */
  networkAvgDaily: number | null;
  /** 已发布销售预测曲线（年月或 ISO 周 → 日均）。预计可售天数按这条曲线逐日扣减，不用需求计划。 */
  networkForecastDaily: Record<string, number> | null;
  /**
   * 预计可售天数的扣减依据。
   * forecast=已发布销售预测（有曲线则逐日扣，否则按当期日均一次折算）；
   * turnover=没有已发布预测时用周转「本月预测日均」。
   * demand_plan 仅保留给显式传入 coverageFromDemandPlan 的调用，列表不使用。
   */
  coverageBasis: 'demand_plan' | 'forecast' | 'turnover' | null;
  /** 库存周转「7/14/30天销量」，SKU 全网口径 */
  turnoverSales7d: number | null;
  turnoverSales14d: number | null;
  turnoverSales30d: number | null;
  /** 本仓健康快照日均，用于在途件数折算可售天数 */
  warehouseAvgDaily: number | null;
  /**
   * 本单元（履约区×平台）已发布预测叶子前向日均；无叶子为 null。
   * 列表可售天数优先用此值。
   */
  unitForecastAvgDaily: number | null;
  /**
   * 本单元已发布预测全周期日均的算术平均，0 也计入。
   * 与列表「预测日均」同一算法，只取该区域×平台叶子。无叶子为 null。
   */
  unitForecastPeriodAvg: number | null;
  /** 本单元预测件数 / 全网预测件数。无全网预测时为 null。 */
  unitForecastShare: number | null;
  /** 本仓采购交期（生产 + 海运 + 入仓），用于建议下单日 */
  totalLeadDays: number | null;
  /** 本单元在途：无上架日或日期为估算（分摊后；占比空为 null） */
  inTransitUndatedQty: number | null;
  inTransitWithin45: number | null;
  inTransitWithin60: number | null;
  /** SKU 全网在途窗口，各仓相同 */
  networkInTransitWithin45: number;
  networkInTransitWithin60: number;
  networkInTransitUndatedQty: number;
  /** 已发布销售预测的分层，用于远月缓冲。 */
  forecastProfileClass: string | null;
  forecastP90Daily: Record<string, number> | null;
  /** SKU 起订量优先，否则 SPU。没有则为 0。 */
  moq: number;
};

type PoolQtys = {
  local: number;
  overseas: number;
  inTransit: number;
};

const EMPTY_POOLS: PoolQtys = { local: 0, overseas: 0, inTransit: 0 };

function p90Record(map: Map<string, number> | undefined): Record<string, number> | null {
  if (!map?.size) return null;
  return Object.fromEntries(map);
}

/** 物理仓：sku::warehouse；区域：sku::region；区域×渠道：sku::region::PLATFORM；仅 SKU：sku:: */
export function alertSupplyKey(
  skuId: string,
  warehouseCode: string | null | undefined,
  fulfillmentRegion?: string | null,
  platform?: string | null,
) {
  if (warehouseCode) return `${skuId}::${warehouseCode}`;
  const region = (fulfillmentRegion ?? '').trim().toUpperCase();
  const plat = (platform ?? '').trim().toUpperCase();
  if (region && plat) return `${skuId}::${region}::${plat}`;
  if (region) return `${skuId}::${region}`;
  if (plat) return `${skuId}::::${plat}`;
  return `${skuId}::`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      return asRecord(JSON.parse(trimmed) as unknown);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseQtyText(value: string | undefined): number | null {
  if (value == null || !value.trim()) return null;
  const parsed = Number(value.replace(/,/g, ''));
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed);
}

function readIsoDate(value: string | undefined): string | null {
  if (!value) return null;
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Math.round(Number(value));
  }
  return null;
}

export function readTimelineSuggestedQty(metrics: unknown): number | null {
  return readFiniteNumber(asRecord(metrics)?.timelineSuggestedQty);
}

export function readTimelineStockoutDate(metrics: unknown): string | null {
  const value = asRecord(metrics)?.timelineStockoutDate;
  if (typeof value !== 'string') return null;
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

/** 没有开放批次时，本仓回退到健康快照里的可售 / 在途 / 在产。全网合计不走这里。 */
export function readSnapshotPools(metrics: unknown): PoolQtys | null {
  const position = asRecord(asRecord(metrics)?.inventoryPosition);
  if (!position) return null;
  const available = readFiniteNumber(position.qtyAvailable);
  const transit = readFiniteNumber(position.qtyInTransit);
  const production = readFiniteNumber(position.qtyInProduction);
  const confirmed = readFiniteNumber(position.qtyConfirmedOpen);
  if (available == null && transit == null && production == null && confirmed == null) {
    return null;
  }
  return {
    overseas: available ?? 0,
    inTransit: transit ?? 0,
    local: (production ?? 0) + (confirmed ?? 0),
  };
}

/** 飞书周转合计：供应商订单 / 海外仓在库 / 调拨在途，以及采购周期内预测需求。 */
export function readTurnoverListSupply(snapshot: Record<string, string> | null): {
  pools: PoolQtys | null;
  futureNeedQty: number | null;
  projectedStockoutDate: string | null;
  avgDaily: number | null;
  salesQty7d: number | null;
  salesQty14d: number | null;
  salesQty30d: number | null;
} {
  if (!snapshot || !Object.keys(snapshot).length) {
    return {
      pools: null,
      futureNeedQty: null,
      projectedStockoutDate: null,
      avgDaily: null,
      salesQty7d: null,
      salesQty14d: null,
      salesQty30d: null,
    };
  }
  const local = parseQtyText(snapshot['供应商订单']);
  const overseas = parseQtyText(snapshot['海外仓在库'] ?? snapshot['海外仓库存_合计']);
  const inTransit = parseQtyText(snapshot['调拨在途合计'] ?? snapshot['调拨在途_合计']);
  const pools =
    local == null && overseas == null && inTransit == null
      ? null
      : {
          local: local ?? 0,
          overseas: overseas ?? 0,
          inTransit: inTransit ?? 0,
        };
  const dailyRaw = snapshot['本月预测日均销量'];
  const dailyParsed = dailyRaw == null || !dailyRaw.trim() ? null : Number(dailyRaw.replace(/,/g, ''));
  const avgDaily = dailyParsed != null && Number.isFinite(dailyParsed) ? dailyParsed : null;
  const daily = avgDaily == null ? null : Math.round(avgDaily);
  const leadDays = parseQtyText(snapshot['采购周期']);
  const futureNeedQty =
    daily != null && leadDays != null && leadDays > 0 ? Math.round(daily * leadDays) : null;
  return {
    pools,
    futureNeedQty,
    projectedStockoutDate: readIsoDate(
      snapshot['预计海外仓断货时间'] ?? snapshot['预计海外断货时间'],
    ),
    avgDaily,
    salesQty7d: parseQtyText(snapshot['7天销量']),
    salesQty14d: parseQtyText(snapshot['14天销量']),
    salesQty30d: parseQtyText(snapshot['30天销量']),
  };
}

export function resolveCoverageBasis(input: {
  forecastDaily?: Record<string, number> | null;
  fromDemandPlan?: boolean;
  publishedDaily?: number | null;
  turnoverDaily?: number | null;
}): 'demand_plan' | 'forecast' | 'turnover' | null {
  const hasCurve = Boolean(input.forecastDaily && Object.keys(input.forecastDaily).length > 0);
  if (hasCurve) return input.fromDemandPlan ? 'demand_plan' : 'forecast';
  if (input.publishedDaily != null && input.publishedDaily > 0) return 'forecast';
  if (input.turnoverDaily != null && input.turnoverDaily > 0) return 'turnover';
  return null;
}

export function resolveAlertListSupply(input: {
  alertStockoutDate?: string | null;
  hasOpenLots: boolean;
  lotPools: PoolQtys;
  /** SKU 全网 open lots 三池；有批次时优先于飞书周转 */
  networkLotPools?: PoolQtys | null;
  suggestionQty: number | null;
  metrics: unknown;
  turnover?: Record<string, string> | null;
  avgDaily?: number | null;
  totalLeadDays?: number | null;
  publishedNetworkAvgDaily?: number | null;
  publishedForecastDaily?: Record<string, number> | null;
  forecastProfileClass?: string | null;
  forecastP90Daily?: Record<string, number> | null;
  inTransitWindow?: InTransitWindowQty;
  networkInTransitWindow?: InTransitWindowQty;
  skuMoq?: number | null;
  spuMoq?: number | null;
  /** 采购跟单待入库的未入库数量合计；缺省 0 */
  awaitingInboundQty?: number | null;
  /**
   * 区域×渠道：无渠道占比时本单元件数不可用（显示 —），不回退全网。
   * 为 true 时忽略 lotPools / inTransitWindow 的本单元侧数值。
   */
  unitQtyUnavailable?: boolean;
  /** 区域×平台已发布预测前向日均 */
  unitForecastAvgDaily?: number | null;
  /** 区域×平台已发布预测全周期算术平均，0 也计入 */
  unitForecastPeriodAvg?: number | null;
  /** 本单元预测件数占全网的比例 */
  unitForecastShare?: number | null;
  /** 显式指定时按需求计划曲线计依据。列表预计可售天数不传，固定用已发布销售预测。 */
  coverageFromDemandPlan?: boolean;
}): AlertListSupply {
  const turnover = readTurnoverListSupply(input.turnover ?? null);
  const snapshotPools = readSnapshotPools(input.metrics);
  const warehousePools = input.hasOpenLots ? input.lotPools : (snapshotPools ?? EMPTY_POOLS);
  const unitForecastDaily =
    input.unitForecastAvgDaily != null &&
    Number.isFinite(input.unitForecastAvgDaily) &&
    input.unitForecastAvgDaily > 0
      ? input.unitForecastAvgDaily
      : null;
  /** 交期：健康快照优先；仅有单元预测时回退 90 天，避免本单元未来需求整列空白 */
  const leadDays =
    input.totalLeadDays != null && Number.isFinite(input.totalLeadDays) && input.totalLeadDays > 0
      ? input.totalLeadDays
      : unitForecastDaily != null
        ? 90
        : null;
  const unitLeadDemand =
    unitForecastDaily != null && leadDays != null
      ? Math.round(unitForecastDaily * leadDays)
      : null;
  const snapshotLeadDemand =
    input.avgDaily != null && input.avgDaily > 0 && leadDays != null
      ? Math.round(input.avgDaily * leadDays)
      : null;
  const alertDate = input.alertStockoutDate?.slice(0, 10);
  const stockoutFromAlert =
    alertDate && /^\d{4}-\d{2}-\d{2}$/.test(alertDate) ? alertDate : null;
  const network = input.networkLotPools ?? turnover.pools;
  const transit = input.inTransitWindow ?? { within45: 0, within60: 0, undated: 0 };
  const networkTransit = input.networkInTransitWindow ?? { within45: 0, within60: 0, undated: 0 };
  const unitUnavailable = Boolean(input.unitQtyUnavailable);
  return {
    localQty: unitUnavailable ? null : warehousePools.local,
    overseasQty: unitUnavailable ? null : warehousePools.overseas,
    inTransitQty: unitUnavailable ? null : warehousePools.inTransit,
    futureNeedQty:
      input.suggestionQty ??
      readTimelineSuggestedQty(input.metrics) ??
      unitLeadDemand ??
      snapshotLeadDemand,
    projectedStockoutDate: stockoutFromAlert ?? readTimelineStockoutDate(input.metrics),
    networkLocalQty: network?.local ?? null,
    networkOverseasQty: network?.overseas ?? null,
    networkInTransitQty: network?.inTransit ?? null,
    networkFutureNeedQty: turnover.futureNeedQty,
    networkAvgDaily: input.publishedNetworkAvgDaily ?? turnover.avgDaily ?? null,
    networkForecastDaily: input.publishedForecastDaily ?? null,
    coverageBasis: resolveCoverageBasis({
      forecastDaily: input.publishedForecastDaily,
      fromDemandPlan: input.coverageFromDemandPlan,
      publishedDaily: input.publishedNetworkAvgDaily,
      turnoverDaily: turnover.avgDaily,
    }),
    turnoverSales7d: turnover.salesQty7d,
    turnoverSales14d: turnover.salesQty14d,
    turnoverSales30d: turnover.salesQty30d,
    warehouseAvgDaily: input.avgDaily != null && Number.isFinite(input.avgDaily) ? input.avgDaily : null,
    unitForecastAvgDaily:
      input.unitForecastAvgDaily != null &&
      Number.isFinite(input.unitForecastAvgDaily) &&
      input.unitForecastAvgDaily > 0
        ? input.unitForecastAvgDaily
        : null,
    unitForecastPeriodAvg:
      input.unitForecastPeriodAvg != null && Number.isFinite(input.unitForecastPeriodAvg)
        ? input.unitForecastPeriodAvg
        : null,
    unitForecastShare:
      input.unitForecastShare != null && Number.isFinite(input.unitForecastShare)
        ? input.unitForecastShare
        : null,
    totalLeadDays:
      input.totalLeadDays != null && Number.isFinite(input.totalLeadDays) ? input.totalLeadDays : null,
    inTransitUndatedQty: unitUnavailable ? null : transit.undated,
    inTransitWithin45: unitUnavailable ? null : transit.within45,
    inTransitWithin60: unitUnavailable ? null : transit.within60,
    networkInTransitWithin45: networkTransit.within45,
    networkInTransitWithin60: networkTransit.within60,
    networkInTransitUndatedQty: networkTransit.undated,
    forecastProfileClass: input.forecastProfileClass ?? null,
    forecastP90Daily: input.forecastP90Daily ?? null,
    moq: resolveEffectiveMoq(input.skuMoq, input.spuMoq),
    awaitingInboundQty:
      input.awaitingInboundQty != null && Number.isFinite(input.awaitingInboundQty)
        ? Math.max(0, Math.trunc(input.awaitingInboundQty))
        : 0,
  };
}

type SupplyRow = {
  skuId: string;
  warehouseCode: string | null;
  projectedStockoutDate: string | null;
  fulfillmentRegion?: string | null;
  platform?: string | null;
};

type LotSumRow = {
  skuId: string;
  warehouseCode: string;
  pool: 'overseas' | 'in_transit' | 'local';
  qty: number;
};

type SnapshotRow = {
  skuId: string;
  warehouseCode: string;
  metrics: unknown;
  avgDaily: number | string | null;
  totalLeadDays: number | null;
};

function lotDate(value: string | Date | null): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

async function loadChannelShareHistoryQty(params: {
  skuIds: string[];
  businessDate: string;
}): Promise<Map<string, Map<string, Record<string, number>>>> {
  /** skuId → region → platform → 近窗销量合计 */
  const out = new Map<string, Map<string, Record<string, number>>>();
  if (!params.skuIds.length) return out;
  const end = params.businessDate;
  const start = addDaysIso(end, -(CHANNEL_SHARE_HISTORY_DAYS - 1));
  const SKU_CHUNK = 400;
  for (let offset = 0; offset < params.skuIds.length; offset += SKU_CHUNK) {
    const chunk = params.skuIds.slice(offset, offset + SKU_CHUNK);
    const queryResult = await db.execute(sql`
      SELECT
        sku_id AS "skuId",
        ${ALERT_SALES_REGION_SQL} AS "region",
        channel AS "channel",
        COALESCE(SUM(qty_sold), 0)::int AS "qty"
      FROM sales_history
      WHERE sku_id IN (${sql.join(
        chunk.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        AND sale_date BETWEEN ${start} AND ${end}
      GROUP BY sku_id, ${ALERT_SALES_REGION_SQL}, channel
    `);
    for (const row of Array.from(
      queryResult as unknown as Array<{
        skuId: string;
        region: string;
        channel: string | null;
        qty: number;
      }>,
    )) {
      const qty = Number(row.qty) || 0;
      if (qty <= 0) continue;
      const region = (row.region || 'UNMAPPED').toUpperCase();
      const platform = normalizeSalesPlatformSync(row.channel);
      const byRegion = out.get(row.skuId) ?? new Map<string, Record<string, number>>();
      const byPlatform = byRegion.get(region) ?? {};
      byPlatform[platform] = (byPlatform[platform] ?? 0) + qty;
      byRegion.set(region, byPlatform);
      out.set(row.skuId, byRegion);
    }
  }
  return out;
}

function leavesByRegionFromSku(
  leaves: Map<string, PublishedLeafEntry> | undefined,
): Map<string, Map<string, RegionPlatformLeaf>> {
  const byRegion = new Map<string, Map<string, RegionPlatformLeaf>>();
  if (!leaves) return byRegion;
  for (const leaf of leaves.values()) {
    const region = (leaf.salesRegion ?? '').trim().toUpperCase();
    const platform = (leaf.platform ?? '').trim().toUpperCase();
    if (!region || !platform) continue;
    const m = byRegion.get(region) ?? new Map<string, RegionPlatformLeaf>();
    m.set(platform, leaf);
    byRegion.set(region, m);
  }
  return byRegion;
}

function historyDailyFromQty(qtyByPlatform: Record<string, number>): Record<string, number> {
  const daily: Record<string, number> = {};
  for (const [platform, qty] of Object.entries(qtyByPlatform)) {
    daily[platform] = qty > 0 ? qty / CHANNEL_SHARE_HISTORY_DAYS : 0;
  }
  return daily;
}

export async function loadAlertListSupply(rows: SupplyRow[]): Promise<Map<string, AlertListSupply>> {
  const result = new Map<string, AlertListSupply>();
  if (!rows.length) return result;

  const skuIds = [...new Set(rows.map((row) => row.skuId))];
  const needsRegionChannel = rows.some((row) => !row.warehouseCode && (row.fulfillmentRegion || row.platform));
  const businessDate = getShanghaiBusinessDate();
  const [
    lotRows,
    awaitingInboundRows,
    transitRows,
    suggestionRows,
    snapshotResult,
    forecastBySku,
    planningBundle,
    moqRows,
    regionTables,
    leafBySku,
    historyQtyBySku,
  ] = await Promise.all([
      db
        .select({
          skuId: inventorySupplyLots.skuId,
          warehouseCode: inventorySupplyLots.warehouseCode,
          pool: inventorySupplyLots.pool,
          qty: sql<number>`coalesce(sum(${inventorySupplyLots.qty}), 0)::int`,
        })
        .from(inventorySupplyLots)
        .where(
          and(inArray(inventorySupplyLots.skuId, skuIds), eq(inventorySupplyLots.status, 'open')),
        )
        .groupBy(
          inventorySupplyLots.skuId,
          inventorySupplyLots.warehouseCode,
          inventorySupplyLots.pool,
        ),
      db
        .select({
          skuId: inventorySupplyLots.skuId,
          qty: sql<number>`coalesce(sum(${inventorySupplyLots.qty}), 0)::int`,
        })
        .from(inventorySupplyLots)
        .where(
          and(
            inArray(inventorySupplyLots.skuId, skuIds),
            eq(inventorySupplyLots.status, 'open'),
            eq(inventorySupplyLots.pool, 'local'),
            eq(inventorySupplyLots.productionStatus, 'completed'),
          ),
        )
        .groupBy(inventorySupplyLots.skuId),
      db
        .select({
          skuId: inventorySupplyLots.skuId,
          warehouseCode: inventorySupplyLots.warehouseCode,
          qty: inventorySupplyLots.qty,
          availableAt: inventorySupplyLots.availableAt,
          etaEstimated: inventorySupplyLots.etaEstimated,
          dateUnknown: inventorySupplyLots.dateUnknown,
        })
        .from(inventorySupplyLots)
        .where(
          and(
            inArray(inventorySupplyLots.skuId, skuIds),
            eq(inventorySupplyLots.status, 'open'),
            eq(inventorySupplyLots.pool, 'in_transit'),
          ),
        ),
      db
        .select({
          skuId: reorderSuggestions.skuId,
          warehouseCode: reorderSuggestions.warehouseCode,
          suggestedQty: reorderSuggestions.suggestedQty,
        })
        .from(reorderSuggestions)
        .where(
          and(
            inArray(reorderSuggestions.skuId, skuIds),
            eq(reorderSuggestions.status, 'pending'),
            isNull(reorderSuggestions.supersededAt),
          ),
        )
        .orderBy(desc(reorderSuggestions.generatedAt)),
      db.execute(sql`
        SELECT
          sku_id AS "skuId",
          warehouse_code AS "warehouseCode",
          metrics,
          avg_daily AS "avgDaily",
          total_lead_days AS "totalLeadDays"
        FROM inventory_health_snapshots
        WHERE sku_id IN (${sql.join(
          skuIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      `),
      loadMergedPublishedForecastBySkuIds(skuIds),
      loadPlanningDemandDepsForSkus(skuIds),
      db
        .select({ id: skus.id, skuMoq: skus.moq, spuMoq: spus.moq })
        .from(skus)
        .leftJoin(spus, eq(skus.spuId, spus.id))
        .where(inArray(skus.id, skuIds)),
      needsRegionChannel ? loadRegionMappingTables(db) : Promise.resolve(null),
      needsRegionChannel ? loadPublishedLeafForecastBySkuIds(skuIds) : Promise.resolve(null),
      needsRegionChannel
        ? loadChannelShareHistoryQty({ skuIds, businessDate })
        : Promise.resolve(null),
    ]);
  const moqBySku = new Map(moqRows.map((row) => [row.id, row]));

  const emptyWindow: InTransitWindowQty = { within45: 0, within60: 0, undated: 0 };
  const transitByWhKey = new Map<string, InTransitWindowQty>();
  const transitBySku = new Map<string, InTransitWindowQty>();
  for (const row of transitRows) {
    const slice = classifyInTransitArrival({
      today: businessDate,
      availableAt: lotDate(row.availableAt),
      etaEstimated: row.etaEstimated,
      dateUnknown: row.dateUnknown,
      qty: Number(row.qty) || 0,
    });
    const whKey = `${row.skuId}::${row.warehouseCode}`;
    transitByWhKey.set(whKey, addInTransitWindow(transitByWhKey.get(whKey) ?? emptyWindow, slice));
    transitBySku.set(row.skuId, addInTransitWindow(transitBySku.get(row.skuId) ?? emptyWindow, slice));
  }

  const lotsByWhKey = new Map<string, PoolQtys>();
  const lotsBySku = new Map<string, PoolQtys>();
  const lotSeenWh = new Set<string>();
  const lotSeenBySku = new Set<string>();
  const warehousesBySku = new Map<string, Set<string>>();
  for (const row of lotRows as LotSumRow[]) {
    const whKey = `${row.skuId}::${row.warehouseCode}`;
    lotSeenWh.add(whKey);
    lotSeenBySku.add(row.skuId);
    const pools = lotsByWhKey.get(whKey) ?? { ...EMPTY_POOLS };
    if (row.pool === 'local') pools.local += Number(row.qty) || 0;
    if (row.pool === 'overseas') pools.overseas += Number(row.qty) || 0;
    if (row.pool === 'in_transit') pools.inTransit += Number(row.qty) || 0;
    lotsByWhKey.set(whKey, pools);
    const skuPools = lotsBySku.get(row.skuId) ?? { ...EMPTY_POOLS };
    if (row.pool === 'local') skuPools.local += Number(row.qty) || 0;
    if (row.pool === 'overseas') skuPools.overseas += Number(row.qty) || 0;
    if (row.pool === 'in_transit') skuPools.inTransit += Number(row.qty) || 0;
    lotsBySku.set(row.skuId, skuPools);
    const whSet = warehousesBySku.get(row.skuId) ?? new Set<string>();
    whSet.add(row.warehouseCode);
    warehousesBySku.set(row.skuId, whSet);
  }

  const awaitingInboundBySku = new Map<string, number>();
  for (const row of awaitingInboundRows) {
    awaitingInboundBySku.set(row.skuId, Number(row.qty) || 0);
  }

  const suggestionByKey = new Map<string, number>();
  for (const row of suggestionRows) {
    if (!row.warehouseCode) continue;
    const key = alertSupplyKey(row.skuId, row.warehouseCode);
    if (!suggestionByKey.has(key)) suggestionByKey.set(key, row.suggestedQty);
  }

  const metricsByKey = new Map<string, SnapshotRow>();
  const regionSnapshotAgg = new Map<string, { avgDaily: number; totalLeadDays: number | null }>();
  for (const row of Array.from(snapshotResult as unknown as SnapshotRow[])) {
    metricsByKey.set(alertSupplyKey(row.skuId, row.warehouseCode), row);
    if (regionTables && row.warehouseCode) {
      const region = resolveFulfillmentRegion(row.warehouseCode, regionTables);
      const rKey = `${row.skuId}::${region}`;
      const cur = regionSnapshotAgg.get(rKey) ?? { avgDaily: 0, totalLeadDays: null };
      const daily = row.avgDaily == null ? 0 : Number(row.avgDaily);
      const lead = row.totalLeadDays == null ? null : Number(row.totalLeadDays);
      regionSnapshotAgg.set(rKey, {
        avgDaily: cur.avgDaily + (Number.isFinite(daily) ? daily : 0),
        totalLeadDays:
          lead != null && Number.isFinite(lead)
            ? cur.totalLeadDays == null
              ? lead
              : Math.max(cur.totalLeadDays, lead)
            : cur.totalLeadDays,
      });
    }
  }

  const turnoverBySku = new Map<string, Record<string, string>>();
  for (const [skuId, encodingMeta] of planningBundle.encodingMetaBySku) {
    turnoverBySku.set(skuId, readTurnoverSnapshot(encodingMeta));
  }

  /** skuId → 区域供给池（含共享池摊区后）+ 叶子（供单元预测日均） */
  const regionSupplyBySku = new Map<
    string,
    {
      byRegion: Map<string, { pools: AlertPoolQtys; transit: AlertTransitWindowQtys }>;
      planByRegion: Map<
        string,
        { channelShareSource: 'forecast' | 'history' | 'empty'; weights: Record<string, number> }
      >;
      leavesByRegion: Map<string, Map<string, RegionPlatformLeaf>>;
    }
  >();

  if (needsRegionChannel && regionTables) {
    const asOf = new Date(`${businessDate}T00:00:00.000Z`);
    for (const skuId of skuIds) {
      const whCodes = warehousesBySku.get(skuId) ?? new Set<string>();
      const slices = [...whCodes].map((warehouseCode) => {
        const whKey = `${skuId}::${warehouseCode}`;
        return {
          warehouseCode,
          pools: lotsByWhKey.get(whKey) ?? { ...EMPTY_POOLS },
          transit: transitByWhKey.get(whKey) ?? emptyWindow,
        };
      });

      const historyByRegion = historyQtyBySku?.get(skuId) ?? new Map<string, Record<string, number>>();
      const leavesByRegion = leavesByRegionFromSku(leafBySku?.get(skuId));
      const regionQtyByRegion: Record<string, number> = {};
      // 先按仓归区得到区域件数（不含共享），供占比计划的 regionQty
      for (const slice of slices) {
        if (isSharedSupplyWarehouse(slice.warehouseCode)) continue;
        const region = resolveFulfillmentRegion(slice.warehouseCode, regionTables);
        const qty = slice.pools.local + slice.pools.overseas + slice.pools.inTransit;
        regionQtyByRegion[region] = (regionQtyByRegion[region] ?? 0) + qty;
      }
      for (const region of historyByRegion.keys()) {
        regionQtyByRegion[region] ??= 0;
      }
      for (const region of leavesByRegion.keys()) {
        regionQtyByRegion[region] ??= 0;
      }

      const historyQtyMap = new Map<string, Record<string, number>>();
      const historyDailyMap = new Map<string, Record<string, number>>();
      for (const [region, qtyByPlatform] of historyByRegion) {
        historyQtyMap.set(region, qtyByPlatform);
        historyDailyMap.set(region, historyDailyFromQty(qtyByPlatform));
      }

      const weightPlans = buildSkuChannelWeightPlans({
        regionQtyByRegion,
        leavesByRegion,
        historyQtyByRegionPlatform: historyQtyMap,
        historyDailyByRegionPlatform: historyDailyMap,
        asOf,
      });
      const { byRegion } = buildRegionSupplyPools({
        warehouseSlices: slices,
        tables: regionTables,
        regionDemandWeights: weightPlans.regionWeights,
      });
      const planByRegion = new Map<
        string,
        { channelShareSource: 'forecast' | 'history' | 'empty'; weights: Record<string, number> }
      >();
      for (const [region, plan] of weightPlans.planByRegion) {
        planByRegion.set(region, {
          channelShareSource: plan.channelShareSource,
          weights: plan.weights,
        });
      }
      regionSupplyBySku.set(skuId, { byRegion, planByRegion, leavesByRegion });
    }
  }

  const asOfForLeaf = new Date(`${businessDate}T00:00:00.000Z`);

  for (const row of rows) {
    const key = alertSupplyKey(row.skuId, row.warehouseCode, row.fulfillmentRegion, row.platform);
    const networkGrain = !row.warehouseCode;
    const skuLotPools = lotsBySku.get(row.skuId) ?? EMPTY_POOLS;
    const hasSkuLots = lotSeenBySku.has(row.skuId);
    const whKey = row.warehouseCode ? `${row.skuId}::${row.warehouseCode}` : null;
    const snapshot = metricsByKey.get(
      row.warehouseCode ? alertSupplyKey(row.skuId, row.warehouseCode) : alertSupplyKey(row.skuId, null),
    );
    const regionKeyForAgg =
      networkGrain && row.fulfillmentRegion
        ? `${row.skuId}::${row.fulfillmentRegion.trim().toUpperCase()}`
        : null;
    const regionSnap = regionKeyForAgg ? regionSnapshotAgg.get(regionKeyForAgg) : undefined;
    const avgDaily =
      snapshot?.avgDaily != null
        ? Number(snapshot.avgDaily)
        : regionSnap && regionSnap.avgDaily > 0
          ? regionSnap.avgDaily
          : null;
    const leadDays =
      snapshot?.totalLeadDays != null
        ? Number(snapshot.totalLeadDays)
        : regionSnap?.totalLeadDays ?? null;
    const published = forecastBySku.get(row.skuId);
    const publishedForecastDaily = publishedForecastDailyRecord(published);
    const publishedDaily = publishedNetworkAvgDaily(published, businessDate);

    let hasOpenLots = whKey ? lotSeenWh.has(whKey) : hasSkuLots;
    let lotPools: PoolQtys = whKey ? (lotsByWhKey.get(whKey) ?? EMPTY_POOLS) : skuLotPools;
    let inTransitWindow: InTransitWindowQty | undefined = whKey
      ? transitByWhKey.get(whKey)
      : transitBySku.get(row.skuId);
    let unitQtyUnavailable = false;
    let unitForecastAvgDaily: number | null = null;
    let unitForecastPeriodAvg: number | null = null;
    let unitForecastShare: number | null = null;

    if (networkGrain && (row.fulfillmentRegion || row.platform)) {
      const region = (row.fulfillmentRegion ?? '').trim().toUpperCase();
      const platform = (row.platform ?? '').trim().toUpperCase();
      const skuRegion = regionSupplyBySku.get(row.skuId);
      const regionSlice = skuRegion?.byRegion.get(region);

      if (region && !platform) {
        // SKU × 区域模式：各平台共用区域仓库库存，直接取真实区域池，不按平台二次分摊
        hasOpenLots = true;
        lotPools = regionSlice?.pools ?? EMPTY_POOLS;
        inTransitWindow = regionSlice?.transit ?? emptyWindow;
        const mergedRegionLeaf = mergeRegionPlatformLeaves(skuRegion?.leavesByRegion.get(region));
        if (mergedRegionLeaf.map.size) {
          const forward = calcForwardAvgDaily(mergedRegionLeaf.map, asOfForLeaf, 90, 0);
          if (forward > 0) unitForecastAvgDaily = forward;
          unitForecastPeriodAvg = meanOfForecastPeriods(mergedRegionLeaf.map);
        }
        unitForecastShare = forecastQuantityShare(mergedRegionLeaf.map, published?.map);
      } else {
        const plan = skuRegion?.planByRegion.get(region);
        const allocated = resolveUnitAllocatedSupply({
          regionPools: regionSlice?.pools ?? EMPTY_POOLS,
          regionTransit: regionSlice?.transit ?? emptyWindow,
          channelWeights: plan?.weights ?? {},
          channelShareSource: plan?.channelShareSource ?? 'empty',
          platform,
        });
        if (!allocated) {
          unitQtyUnavailable = true;
          hasOpenLots = true;
          lotPools = EMPTY_POOLS;
          inTransitWindow = emptyWindow;
        } else {
          hasOpenLots = true;
          lotPools = allocated.pools;
          inTransitWindow = allocated.transit;
        }
        const leaf = skuRegion?.leavesByRegion.get(region)?.get(platform);
        if (leaf?.map?.size) {
          const forward = calcForwardAvgDaily(leaf.map, asOfForLeaf, 90, 0);
          if (forward > 0) unitForecastAvgDaily = forward;
          unitForecastPeriodAvg = meanOfForecastPeriods(leaf.map);
        }
        unitForecastShare = forecastQuantityShare(leaf?.map, published?.map);
      }
    }

    result.set(
      key,
      resolveAlertListSupply({
        alertStockoutDate: row.projectedStockoutDate,
        hasOpenLots,
        lotPools,
        networkLotPools: hasSkuLots ? skuLotPools : null,
        suggestionQty: suggestionByKey.get(
          row.warehouseCode ? alertSupplyKey(row.skuId, row.warehouseCode) : key,
        ) ?? null,
        metrics: snapshot?.metrics ?? null,
        turnover: turnoverBySku.get(row.skuId) ?? null,
        avgDaily: avgDaily != null && Number.isFinite(avgDaily) ? avgDaily : null,
        totalLeadDays: leadDays != null && Number.isFinite(leadDays) ? leadDays : null,
        publishedNetworkAvgDaily: publishedDaily,
        publishedForecastDaily,
        forecastProfileClass: published?.profileClass ?? null,
        forecastP90Daily: p90Record(published?.p90Map),
        inTransitWindow,
        networkInTransitWindow: transitBySku.get(row.skuId),
        skuMoq: moqBySku.get(row.skuId)?.skuMoq,
        spuMoq: moqBySku.get(row.skuId)?.spuMoq,
        unitQtyUnavailable,
        unitForecastAvgDaily,
        unitForecastPeriodAvg,
        unitForecastShare,
        awaitingInboundQty: awaitingInboundBySku.get(row.skuId) ?? 0,
      }),
    );
  }
  return result;
}
