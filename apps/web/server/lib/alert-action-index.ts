import { sql } from 'drizzle-orm';
import { db, inventoryDailySnapshots, inventoryHealthSnapshots, salesHistory, skus } from '@scm/db';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { IN_PRODUCTION_WAREHOUSE, UNALLOCATED_TRANSIT_WAREHOUSE } from './inventory-constants.js';
import { productScopeOnSkuAlias, type ProductScope } from './planning-accessory-filter.js';
import {
  clearWarehouseShippingLeadCache,
  loadWarehouseShippingLeadMap,
  shippingLeadFor,
} from './alert-ship-lead.js';
import { buildPlanningExcludedSqlCondition } from './commercial-status.js';
import { getPlanningDashboard, invalidatePlanningDashboardCache } from './planning-dashboard.js';
import {
  getPlanningDemandSource,
  invalidatePlanningDemandSourceCache,
} from './planning-demand-source.js';
import {
  alertOwnerLabel,
  daysUntilDate,
  fullCoverageDays,
  isAlertNoise,
  matchesInventoryRiskView,
  resolveAlertAction,
  resolveAlertLevel,
  type AlertAction,
  type AlertActionView,
  type AlertLevel,
  type PriceReason,
} from './alert-action.js';
import type { SkuNetworkClassified } from './alert-sku-network-classify.js';
import { dedupeClassifiedAlertsByDecisionUnit } from './alert-decision-unit.js';
import { effectiveShipDaysWithOpenTransit } from './alert-unit-supply-coverage.js';
import {
  classifySupplementRegionRow,
  normalizeAlertRegionCode,
  resolveRegionsForSku,
} from './alert-region-universe.js';
import { alertSupplyKey, loadAlertListSupply } from './alert-list-supply.js';
import { loadAlertSalesWindows, pickAlertSalesWindow } from './alert-sales-windows.js';
import {
  loadRegionMappingTables,
  resolveFulfillmentRegion,
  resolveSalesRegion,
} from './region-mapping.js';
import { alertActionOverrides, alertDecisionPolicy, loadPlanningRuleResolvers, type AlertDecisionPolicy } from '../rules/runtime.js';
import { filterRowsByProjectGroupScope, type ProjectGroupScope } from './data-scope.js';

export type ClassifiedAlert = {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseCode: string | null;
  fulfillmentRegion: string | null;
  platform: string | null;
  projectGroup: string | null;
  action: AlertAction;
  priceReason: PriceReason | null;
  level: AlertLevel | null;
  ownerLabel: string;
  hasShippableLots: boolean;
  hasUnallocatedLocal: boolean;
  onHandCoverageDays: number | null;
  daysToStockout: number | null;
  coverageDays: number | null;
  bandDays: number | null;
  /** 确定在库已断，但因还有开放海外/在途未标「已断货」 */
  onHandAlreadyOut: boolean;
};

export type InventoryRiskCounts = Record<AlertActionView, number>;

const CACHE_FRESH_MS = 10 * 60_000;
const CACHE_STALE_MS = 60 * 60_000;

type CacheEntry = { at: number; rows: ClassifiedAlert[] };
const cache = new Map<ProductScope, CacheEntry>();
const classifiedInflight = new Map<ProductScope, Promise<ClassifiedAlert[]>>();

type NetworkCacheEntry = { at: number; rows: SkuNetworkClassified[] };
const networkCache = new Map<ProductScope, NetworkCacheEntry>();
const networkInflight = new Map<ProductScope, Promise<SkuNetworkClassified[]>>();

const regionUniverseCache = new Map<ProductScope, CacheEntry>();
const regionUniverseInflight = new Map<ProductScope, Promise<ClassifiedAlert[]>>();

let cacheGeneration = 0;

export function invalidateAlertActionCache(): void {
  cacheGeneration += 1;
  cache.clear();
  networkCache.clear();
  regionUniverseCache.clear();
  classifiedInflight.clear();
  networkInflight.clear();
  regionUniverseInflight.clear();
  clearWarehouseShippingLeadCache();
  invalidatePlanningDashboardCache();
  invalidatePlanningDemandSourceCache();
}

/** 后台静默预热规划驾驶舱三大接口缓存（默认预热主视图 goods），避免用户打开页面遭遇冷启动重算。 */
export async function warmPlanningDashboardCaches(
  scopes: ProductScope[] = ['goods'],
): Promise<void> {
  await Promise.allSettled([
    getPlanningDemandSource(),
    ...scopes.flatMap((scope) => [
      getPlanningDashboard(undefined, scope),
      getInventoryRiskCounts(scope),
      loadFullRegionClassifiedAlerts(scope),
    ]),
  ]);
}

type RawRow = {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseCode: string | null;
  fulfillmentRegion: string | null;
  platform: string | null;
  projectGroup: string | null;
  avgDaily: number | string | null;
  stockout: string | null;
  demandShare: string | null;
  coverage: string | null;
  localQty: number | string | null;
  overseasQty: number | string | null;
  inTransitQty: number | string | null;
  profileClass: string | null;
  hasOpen: boolean | null;
  shippable: boolean | null;
  unallocatedLocalQty: number | string | null;
  totalLeadDays: number | string | null;
};

function asBool(value: unknown): boolean {
  return value === true || value === 't' || value === 'true';
}

function finite(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function classifyAlertRows(
  rows: RawRow[],
  today: string,
  shippingLead?: Map<string, number | null>,
  policyFor?: (row: RawRow) => AlertDecisionPolicy,
): ClassifiedAlert[] {
  return rows.map((row) => {
    const avgDaily = finite(row.avgDaily);
    const demandShare = finite(row.demandShare);
    const confirmedCoverage = finite(row.coverage);
    const hasOpenLots = asBool(row.hasOpen);
    const shippable = asBool(row.shippable);
    const unallocatedLocalQty = finite(row.unallocatedLocalQty) ?? 0;
    const hasUnallocatedLocal = unallocatedLocalQty > 0 && (demandShare ?? 0) > 0;
    const confirmedShipDays = daysUntilDate(today, row.stockout);
    const localQty = finite(row.localQty) ?? 0;
    const overseasQty = finite(row.overseasQty) ?? 0;
    const inTransitQty = finite(row.inTransitQty) ?? 0;
    const totalLeadDays = finite(row.totalLeadDays);
    const { shipDays, onHandAlreadyOut } = effectiveShipDaysWithOpenTransit({
      confirmedShipDays,
      overseasQty,
      inTransitQty,
      avgDaily,
    });
    const fullDays = fullCoverageDays({
      shipDays,
      confirmedCoverageDays: onHandAlreadyOut ? shipDays : confirmedCoverage,
      localQty,
      avgDaily,
    });
    const warehouseCode = row.warehouseCode ?? '';
    const decision = policyFor?.(row);
    const resolved = resolveAlertAction({
      shipDays,
      fullDays,
      shippingLeadDays: shippingLeadFor(warehouseCode, shippingLead),
      hasShippableLots: shippable,
      noise: isAlertNoise({ avgDaily, demandShare, hasOpenLots }),
      totalLeadDays,
      ...(decision ? alertActionOverrides(decision) : {}),
    });
    const level = resolveAlertLevel({
      action: resolved.action,
      shipDays,
      profileClass: row.profileClass,
      fullDays,
      totalLeadDays,
      urgentSlackDays: decision?.shipSlackUrgentDays,
    });
    const usesShipDays = resolved.action === 'price' || resolved.action === 'ship_urgent' || resolved.action === 'ship';
    return {
      id: row.id,
      skuId: row.skuId,
      skuCode: row.skuCode,
      skuName: row.skuName ?? '',
      warehouseCode: row.warehouseCode,
      fulfillmentRegion: row.fulfillmentRegion,
      platform: row.platform,
      projectGroup: row.projectGroup,
      action: resolved.action,
      priceReason: resolved.priceReason,
      level,
      ownerLabel: alertOwnerLabel(resolved.action, level),
      hasShippableLots: shippable,
      hasUnallocatedLocal,
      // 海外可售仍展示「确定在库」覆盖，便于对照「在库已断」副文案
      onHandCoverageDays: confirmedShipDays ?? confirmedCoverage,
      daysToStockout: confirmedShipDays,
      coverageDays: fullDays,
      bandDays: usesShipDays ? shipDays : fullDays,
      onHandAlreadyOut,
    };
  });
}

export function countRiskSkus(rows: ClassifiedAlert[]): InventoryRiskCounts {
  const sets: Record<AlertActionView, Set<string>> = {
    stockout_now: new Set(),
    stockout_imminent: new Set(),
    price: new Set(),
    ship_urgent: new Set(),
    ship: new Set(),
    order_tight: new Set(),
    order: new Set(),
    healthy: new Set(),
    mild_overstock: new Set(),
    overstock: new Set(),
    confirmed_slow: new Set(),
  };
  for (const row of rows) {
    if (row.action === 'none') continue;
    if (row.action === 'price') {
      sets.price.add(row.skuId);
      if (row.priceReason === 'already_out') sets.stockout_now.add(row.skuId);
      else sets.stockout_imminent.add(row.skuId);
      continue;
    }
    sets[row.action].add(row.skuId);
  }
  return {
    stockout_now: sets.stockout_now.size,
    stockout_imminent: sets.stockout_imminent.size,
    price: sets.price.size,
    ship_urgent: sets.ship_urgent.size,
    ship: sets.ship.size,
    order_tight: sets.order_tight.size,
    order: sets.order.size,
    healthy: sets.healthy.size,
    mild_overstock: sets.mild_overstock.size,
    overstock: sets.overstock.size,
    confirmed_slow: sets.confirmed_slow.size,
  };
}

/** 概览卡片：按 SKU 全网分档计数（与 SKU 全网列表一致）。 */
export async function countNetworkRiskSkus(rows: ClassifiedAlert[]): Promise<InventoryRiskCounts> {
  const { classifyAlertsBySkuNetwork, countSkuNetworkRisk } = await import('./alert-sku-network-classify.js');
  const skuRows = await classifyAlertsBySkuNetwork(rows);
  return countSkuNetworkRisk(skuRows);
}

function refreshClassifiedAlerts(productScope: ProductScope): Promise<ClassifiedAlert[]> {
  const pending = classifiedInflight.get(productScope);
  if (pending) return pending;

  const generation = cacheGeneration;
  const promise = queryClassifiedAlerts(productScope)
    .then((rows) => {
      if (generation === cacheGeneration) cache.set(productScope, { at: Date.now(), rows });
      return rows;
    })
    .finally(() => {
      if (classifiedInflight.get(productScope) === promise) classifiedInflight.delete(productScope);
    });
  classifiedInflight.set(productScope, promise);
  return promise;
}

async function loadClassifiedAlerts(productScope: ProductScope): Promise<ClassifiedAlert[]> {
  const hit = cache.get(productScope);
  if (hit) {
    const age = Date.now() - hit.at;
    if (age < CACHE_FRESH_MS) return hit.rows;
    if (age < CACHE_STALE_MS) {
      void refreshClassifiedAlerts(productScope).catch((err) => {
        console.warn('[alert-action-index] background classified alerts refresh failed:', err);
      });
      return hit.rows;
    }
  }
  return refreshClassifiedAlerts(productScope);
}

async function queryClassifiedAlerts(productScope: ProductScope): Promise<ClassifiedAlert[]> {
  const today = getShanghaiBusinessDate();
  // 只取开放预警 SKU 的最新健康快照、供给批次和已发布预测档。
  // 列表按风险等级排序，排序键在分类之后才有，所以先建成按 productScope 缓存的快照，再在内存里分页。
  const queryResult = await db.execute(sql`
    WITH open_alert_skus AS (
      SELECT DISTINCT a.sku_id
      FROM stock_alerts a
      JOIN skus s ON s.id = a.sku_id
      WHERE a.is_resolved = false
      ${productScopeOnSkuAlias(productScope, 's')}
    ),
    -- 0164 起每 SKU×仓仅一行；不再 DISTINCT ON / 按 jsonb 大排序（曾是最大 temp 来源）
    latest_health AS (
      SELECT
        h.sku_id,
        h.warehouse_code,
        m.fulfillment_region,
        h.avg_daily,
        h.coverage_days,
        h.total_lead_days,
        CASE
          WHEN jsonb_typeof(h.metrics) = 'string' THEN (h.metrics #>> '{}')::jsonb
          WHEN jsonb_typeof(h.metrics) = 'object' THEN h.metrics
          ELSE NULL
        END AS j,
        nullif(
          CASE
            WHEN jsonb_typeof(h.metrics) = 'string' THEN ((h.metrics #>> '{}')::jsonb)->>'timelineStockoutDate'
            WHEN jsonb_typeof(h.metrics) = 'object' THEN h.metrics->>'timelineStockoutDate'
            ELSE NULL
          END,
          ''
        ) AS stockout_date
      FROM inventory_health_snapshots h
      INNER JOIN open_alert_skus o ON o.sku_id = h.sku_id
      LEFT JOIN warehouse_fulfillment_region_maps m
        ON m.warehouse_code = h.warehouse_code
    ),
    region_health AS (
      SELECT
        sku_id,
        fulfillment_region,
        coalesce(sum(avg_daily), 0) AS avg_daily,
        min(coverage_days) AS coverage_days,
        max(total_lead_days) AS total_lead_days,
        (array_agg(j ORDER BY stockout_date ASC NULLS LAST))[1] AS j
      FROM latest_health
      GROUP BY sku_id, fulfillment_region
    ),
    sku_health AS (
      SELECT
        sku_id,
        coalesce(sum(avg_daily), 0) AS avg_daily,
        min(coverage_days) AS coverage_days,
        max(total_lead_days) AS total_lead_days,
        (array_agg(j ORDER BY stockout_date ASC NULLS LAST))[1] AS j
      FROM latest_health
      GROUP BY sku_id
    ),
    lots AS (
      SELECT
        l.sku_id,
        l.warehouse_code,
        true AS has_open,
        bool_or(
          l.pool = 'local'
          AND l.warehouse_code <> ${IN_PRODUCTION_WAREHOUSE}
          AND coalesce(l.production_status::text, '') <> 'qc_pending'
          AND (
            l.production_status::text = 'completed'
            OR (l.ship_ready_at IS NOT NULL AND l.ship_ready_at <= ${today}::date)
          )
        ) AS shippable,
        coalesce(sum(CASE WHEN l.pool = 'local' THEN l.qty ELSE 0 END), 0)::int AS local_qty,
        coalesce(sum(CASE WHEN l.pool = 'overseas' THEN l.qty ELSE 0 END), 0)::int AS overseas_qty,
        coalesce(sum(CASE WHEN l.pool = 'in_transit' THEN l.qty ELSE 0 END), 0)::int AS in_transit_qty
      FROM inventory_supply_lots l
      INNER JOIN open_alert_skus o ON o.sku_id = l.sku_id
      WHERE l.status = 'open'
      GROUP BY l.sku_id, l.warehouse_code
    ),
    lots_by_sku AS (
      SELECT
        sku_id,
        true AS has_open,
        bool_or(shippable) AS shippable,
        coalesce(sum(local_qty), 0)::int AS local_qty,
        coalesce(sum(overseas_qty), 0)::int AS overseas_qty,
        coalesce(sum(in_transit_qty), 0)::int AS in_transit_qty
      FROM lots
      GROUP BY sku_id
    ),
    unallocated AS (
      SELECT l.sku_id, coalesce(sum(l.qty), 0)::int AS unallocated_local
      FROM inventory_supply_lots l
      INNER JOIN open_alert_skus o ON o.sku_id = l.sku_id
      WHERE l.status = 'open'
        AND l.pool = 'local'
        AND l.warehouse_code = ${IN_PRODUCTION_WAREHOUSE}
      GROUP BY l.sku_id
    ),
    published_profile AS (
      SELECT DISTINCT ON (m.sku_id)
        m.sku_id,
        m.forecast_profile_class AS profile_class
      FROM sales_forecast_monthly m
      INNER JOIN open_alert_skus o ON o.sku_id = m.sku_id
      INNER JOIN sales_forecast_versions v
        ON v.id = m.version_id
       AND v.status = 'published'
      WHERE m.forecast_profile_class IS NOT NULL
        AND m.version_id IN (
          SELECT id FROM sales_forecast_versions WHERE status = 'published'
        )
      ORDER BY m.sku_id, v.published_at DESC NULLS LAST
    )
    SELECT
      a.id::text AS id,
      a.sku_id::text AS "skuId",
      s.code AS "skuCode",
      s.name AS "skuName",
      s.project_group AS "projectGroup",
      a.warehouse_code AS "warehouseCode",
      a.fulfillment_region AS "fulfillmentRegion",
      a.platform AS platform,
      COALESCE(h_wh.avg_daily, h_rc.avg_daily, h_sku.avg_daily) AS "avgDaily",
      COALESCE(h_wh.j, h_rc.j, h_sku.j)->>'timelineStockoutDate' AS stockout,
      COALESCE(h_wh.j, h_rc.j, h_sku.j)->>'demandShare' AS "demandShare",
      COALESCE(h_wh.total_lead_days, h_rc.total_lead_days, h_sku.total_lead_days) AS "totalLeadDays",
      COALESCE(
        COALESCE(h_wh.j, h_rc.j, h_sku.j)->>'confirmedCoverageDays',
        COALESCE(h_wh.coverage_days, h_rc.coverage_days, h_sku.coverage_days)::text
      ) AS coverage,
      COALESCE(l_wh.local_qty, l_sku.local_qty) AS "localQty",
      COALESCE(l_wh.overseas_qty, l_sku.overseas_qty) AS "overseasQty",
      COALESCE(l_wh.in_transit_qty, l_sku.in_transit_qty) AS "inTransitQty",
      fc.profile_class AS "profileClass",
      COALESCE(l_wh.has_open, l_sku.has_open) AS "hasOpen",
      COALESCE(l_wh.shippable, l_sku.shippable) AS shippable,
      u.unallocated_local AS "unallocatedLocalQty"
    FROM stock_alerts a
    JOIN skus s ON s.id = a.sku_id
    LEFT JOIN latest_health h_wh
      ON a.warehouse_code IS NOT NULL
     AND h_wh.sku_id = a.sku_id
     AND h_wh.warehouse_code = a.warehouse_code
    LEFT JOIN region_health h_rc
      ON a.warehouse_code IS NULL
      AND a.fulfillment_region IS NOT NULL
      AND h_rc.sku_id = a.sku_id
      AND h_rc.fulfillment_region = a.fulfillment_region
    LEFT JOIN sku_health h_sku
      ON a.warehouse_code IS NULL
      AND a.fulfillment_region IS NULL
      AND h_sku.sku_id = a.sku_id
    LEFT JOIN lots l_wh
      ON a.warehouse_code IS NOT NULL
      AND l_wh.sku_id = a.sku_id
      AND l_wh.warehouse_code = a.warehouse_code
    LEFT JOIN lots_by_sku l_sku
      ON a.warehouse_code IS NULL
      AND l_sku.sku_id = a.sku_id
    LEFT JOIN unallocated u ON u.sku_id = a.sku_id
    LEFT JOIN published_profile fc ON fc.sku_id = a.sku_id
    WHERE a.is_resolved = false
    ${productScopeOnSkuAlias(productScope, 's')}
  `);

  const [shippingLead, resolvers] = await Promise.all([
    loadWarehouseShippingLeadMap(),
    loadPlanningRuleResolvers(),
  ]);
  return classifyAlertRows(
    Array.from(queryResult as unknown as RawRow[]),
    today,
    shippingLead,
    (row) =>
      alertDecisionPolicy(resolvers, {
        projectGroup: row.projectGroup,
        warehouse: row.warehouseCode,
      }),
  );
}
/** 与规划驾驶舱可规划 SKU 同口径：近 30 天周转或近 90 天有销，且非疑似停售。 */
const ELIGIBLE_TURNOVER_LOOKBACK_DAYS = 30;
const ELIGIBLE_SALES_LOOKBACK_DAYS = 90;

const planningExcludedSql = buildPlanningExcludedSqlCondition({
  lifecycleColumnSql: 's.lifecycle',
  commercialStatusNormColumnSql: 's.commercial_status_norm',
});

type EligibleSkuSeed = {
  skuId: string;
  skuCode: string;
  skuName: string;
  projectGroup: string | null;
  warehouseCode: string | null;
};

function seedClassifiedAlert(seed: EligibleSkuSeed): ClassifiedAlert {
  return {
    id: `sku:${seed.skuId}`,
    skuId: seed.skuId,
    skuCode: seed.skuCode,
    skuName: seed.skuName ?? '',
    warehouseCode: seed.warehouseCode,
    fulfillmentRegion: null,
    platform: null,
    projectGroup: seed.projectGroup,
    action: 'none',
    priceReason: null,
    level: null,
    ownerLabel: '',
    hasShippableLots: false,
    hasUnallocatedLocal: false,
    onHandCoverageDays: null,
    daysToStockout: null,
    coverageDays: null,
    bandDays: null,
    onHandAlreadyOut: false,
  };
}

async function loadPlanningEligibleSeeds(productScope: ProductScope): Promise<EligibleSkuSeed[]> {
  const skuScopeSql = productScopeOnSkuAlias(productScope, 's');
  const result = await db.execute(sql`
    WITH recent_turnover AS (
      SELECT DISTINCT sku_id
      FROM ${inventoryDailySnapshots}
      WHERE snapshot_date >= (CURRENT_DATE - ${sql.raw(String(ELIGIBLE_TURNOVER_LOOKBACK_DAYS))} * INTERVAL '1 day')
    ),
    recent_sales AS (
      SELECT DISTINCT sku_id
      FROM ${salesHistory}
      WHERE sale_date >= (CURRENT_DATE - ${sql.raw(String(ELIGIBLE_SALES_LOOKBACK_DAYS))} * INTERVAL '1 day')
        AND qty_sold > 0
    ),
    eligible_union AS (
      SELECT sku_id FROM recent_turnover
      UNION
      SELECT sku_id FROM recent_sales
    )
    SELECT
      s.id::text AS "skuId",
      s.code AS "skuCode",
      s.name AS "skuName",
      s.project_group AS "projectGroup",
      h.warehouse_code AS "warehouseCode"
    FROM ${skus} s
    INNER JOIN eligible_union eu ON eu.sku_id = s.id
    LEFT JOIN LATERAL (
      SELECT warehouse_code
      FROM ${inventoryHealthSnapshots}
      WHERE sku_id = s.id
      ORDER BY computed_at DESC
      LIMIT 1
    ) h ON true
    WHERE s.is_active = true
      ${skuScopeSql}
      AND NOT ${sql.raw(planningExcludedSql)}
  `);
  return Array.from(result as unknown as EligibleSkuSeed[]);
}

export async function mergePlanningEligibleAlertRows(
  rows: ClassifiedAlert[],
  productScope: ProductScope,
): Promise<ClassifiedAlert[]> {
  const seeds = await loadPlanningEligibleSeeds(productScope);
  if (!seeds.length) return rows;
  const seen = new Set(rows.map((row) => row.skuId));
  const extra = seeds.filter((seed) => !seen.has(seed.skuId)).map(seedClassifiedAlert);
  return extra.length ? rows.concat(extra) : rows;
}

export async function loadNetworkAlertUniverse(productScope: ProductScope): Promise<ClassifiedAlert[]> {
  const rows = await loadClassifiedAlerts(productScope);
  return mergePlanningEligibleAlertRows(rows, productScope);
}

function refreshSkuNetworkClassified(productScope: ProductScope): Promise<SkuNetworkClassified[]> {
  const pending = networkInflight.get(productScope);
  if (pending) return pending;

  const generation = cacheGeneration;
  const promise = (async () => {
    const { classifyAlertsBySkuNetwork } = await import('./alert-sku-network-classify.js');
    const universe = await loadNetworkAlertUniverse(productScope);
    return classifyAlertsBySkuNetwork(universe);
  })()
    .then((rows) => {
      if (generation === cacheGeneration) networkCache.set(productScope, { at: Date.now(), rows });
      return rows;
    })
    .finally(() => {
      if (networkInflight.get(productScope) === promise) networkInflight.delete(productScope);
    });
  networkInflight.set(productScope, promise);
  return promise;
}

async function loadSkuNetworkClassified(productScope: ProductScope): Promise<SkuNetworkClassified[]> {
  const hit = networkCache.get(productScope);
  if (hit) {
    const age = Date.now() - hit.at;
    if (age < CACHE_FRESH_MS) return hit.rows;
    if (age < CACHE_STALE_MS) {
      void refreshSkuNetworkClassified(productScope).catch((err) => {
        console.warn('[alert-action-index] background network risk refresh failed:', err);
      });
      return hit.rows;
    }
  }
  return refreshSkuNetworkClassified(productScope);
}

export async function getInventoryRiskCounts(productScope: ProductScope): Promise<InventoryRiskCounts> {
  const { countSkuNetworkRisk } = await import('./alert-sku-network-classify.js');
  return countSkuNetworkRisk(await loadSkuNetworkClassified(productScope));
}

/** 库存风险计数。mode=all 走全量缓存；restricted 在全网分档结果上按类目权限过滤。 */
export async function getInventoryRiskCountsForScope(
  productScope: ProductScope,
  scope: ProjectGroupScope,
): Promise<InventoryRiskCounts> {
  if (scope.mode === 'all') return getInventoryRiskCounts(productScope);
  const { countSkuNetworkRisk } = await import('./alert-sku-network-classify.js');
  if (scope.categoryKeys.length === 0) return countSkuNetworkRisk([]);
  const listed = await filterRowsByProjectGroupScope(
    await listSkuNetworkAlerts({ productScope, action: 'all' }),
    scope,
  );
  return countSkuNetworkRisk(listed);
}

const LEVEL_RANK: Record<string, number> = { l3: 0, l2: 1, l1: 2 };
const REGION_DISCOVERY_CHUNK = 2000;

async function discoverSkuRegionsForUniverse(skuIds: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (!skuIds.length) return result;

  const tables = await loadRegionMappingTables(db);
  const factRegionsBySku = new Map<string, Set<string>>();
  const addFact = (skuId: string, region: string | null | undefined) => {
    const code = normalizeAlertRegionCode(region);
    if (!code) return;
    let set = factRegionsBySku.get(skuId);
    if (!set) {
      set = new Set();
      factRegionsBySku.set(skuId, set);
    }
    set.add(code);
  };

  for (let offset = 0; offset < skuIds.length; offset += REGION_DISCOVERY_CHUNK) {
    const chunk = skuIds.slice(offset, offset + REGION_DISCOVERY_CHUNK);
    const idList = sql.join(
      chunk.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const [alertRegs, fcRegs, salesRegs, lotWhs] = await Promise.all([
      db.execute(sql`
        SELECT DISTINCT sku_id::text AS sku_id, fulfillment_region AS region
        FROM stock_alerts
        WHERE is_resolved = false
          AND fulfillment_region IS NOT NULL
          AND trim(fulfillment_region) <> ''
          AND sku_id IN (${idList})
      `),
      db.execute(sql`
        SELECT DISTINCT m.sku_id::text AS sku_id, m.sales_region AS region
        FROM sales_forecast_monthly m
        JOIN sales_forecast_versions v ON v.id = m.version_id AND v.status = 'published'
        WHERE m.sku_id IN (${idList})
          AND m.sales_region IS NOT NULL
          AND upper(trim(m.sales_region)) NOT IN ('', 'ALL')
          AND coalesce(m.manual_daily_avg, m.forecast_daily_avg, 0) > 0
      `),
      db.execute(sql`
        SELECT DISTINCT sku_id::text AS sku_id, sales_region, station
        FROM sales_history
        WHERE sku_id IN (${idList})
          AND sale_date >= CURRENT_DATE - INTERVAL '90 days'
          AND qty_sold > 0
      `),
      db.execute(sql`
        SELECT DISTINCT sku_id::text AS sku_id, warehouse_code
        FROM inventory_supply_lots
        WHERE sku_id IN (${idList})
          AND status = 'open'
          AND qty > 0
          AND warehouse_code NOT IN (${IN_PRODUCTION_WAREHOUSE}, ${UNALLOCATED_TRANSIT_WAREHOUSE}, 'ALL')
      `),
    ]);

    for (const row of Array.from(alertRegs as unknown as Array<{ sku_id: string; region: string }>)) {
      addFact(row.sku_id, row.region);
    }
    for (const row of Array.from(fcRegs as unknown as Array<{ sku_id: string; region: string }>)) {
      addFact(row.sku_id, row.region);
    }
    for (const row of Array.from(
      salesRegs as unknown as Array<{
        sku_id: string;
        sales_region: string | null;
        station: string | null;
      }>,
    )) {
      addFact(row.sku_id, resolveSalesRegion(row.station, tables, row.sales_region));
    }
    for (const row of Array.from(
      lotWhs as unknown as Array<{ sku_id: string; warehouse_code: string }>,
    )) {
      addFact(row.sku_id, resolveFulfillmentRegion(row.warehouse_code, tables));
    }
  }

  // 对 4 个事实来源均无区域的 SKU（例如仅工厂在产新品 / 清零断货品），补查周转占比与主数据 sales_country
  const fallbackIds = skuIds.filter((id) => !(factRegionsBySku.get(id)?.size));
  const metaBySku = new Map<string, { salesCountry: string | null; encodingMeta: unknown }>();
  for (let offset = 0; offset < fallbackIds.length; offset += REGION_DISCOVERY_CHUNK) {
    const chunk = fallbackIds.slice(offset, offset + REGION_DISCOVERY_CHUNK);
    const idList = sql.join(
      chunk.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const metaRows = await db.execute(sql`
      SELECT id::text AS id, sales_country, encoding_meta
      FROM skus
      WHERE id IN (${idList})
    `);
    for (const row of Array.from(
      metaRows as unknown as Array<{
        id: string;
        sales_country: string | null;
        encoding_meta: unknown;
      }>,
    )) {
      metaBySku.set(row.id, {
        salesCountry: row.sales_country,
        encodingMeta: row.encoding_meta,
      });
    }
  }

  for (const skuId of skuIds) {
    const meta = metaBySku.get(skuId);
    result.set(
      skuId,
      resolveRegionsForSku({
        factRegions: factRegionsBySku.get(skuId),
        encodingMeta: meta?.encodingMeta,
        salesCountry: meta?.salesCountry,
      }),
    );
  }
  return result;
}

/**
 * 构建与「SKU 全网」同宇宙的完整「SKU × 区域」决策列表：
 * - 保留已有有效开放预警行（保留真实 stock_alerts.id）
 * - 补齐健康/滞销/新品在途/CA 等未写预警的区域，以及被 isAlertNoise 误杀为 none 的开放预警
 * - 保证去重 SKU 集合与「SKU 全网」完全一致
 */
async function buildFullRegionClassifiedAlerts(
  productScope: ProductScope,
): Promise<ClassifiedAlert[]> {
  const [rawAlerts, skuNetworkRows] = await Promise.all([
    loadClassifiedAlerts(productScope),
    loadSkuNetworkClassified(productScope),
  ]);
  if (!skuNetworkRows.length) return [];

  // 先按决策单元去重已有真实预警：区分「有效非-none 预警」与「被噪点误杀为 none 的原预警 ID」
  const validAlerts = dedupeClassifiedAlertsByDecisionUnit(
    rawAlerts.filter((row) => row.action !== 'none'),
  ).map((row) => (row.warehouseCode ? row : { ...row, platform: null }));

  const validByUnitKey = new Map<string, ClassifiedAlert>();
  const legacyWarehouseRows: ClassifiedAlert[] = [];
  for (const row of validAlerts) {
    if (row.warehouseCode) {
      legacyWarehouseRows.push(row);
      continue;
    }
    const region = normalizeAlertRegionCode(row.fulfillmentRegion);
    if (!region) continue;
    validByUnitKey.set(`${row.skuId}::${region}`, { ...row, fulfillmentRegion: region });
  }

  const droppedAlertIdByUnitKey = new Map<string, string>();
  for (const row of rawAlerts) {
    if (row.warehouseCode || row.action !== 'none') continue;
    const region = normalizeAlertRegionCode(row.fulfillmentRegion);
    if (!region) continue;
    const key = `${row.skuId}::${region}`;
    if (!validByUnitKey.has(key) && !droppedAlertIdByUnitKey.has(key)) {
      droppedAlertIdByUnitKey.set(key, row.id);
    }
  }

  const skuIds = skuNetworkRows.map((row) => row.skuId);
  const regionsBySku = await discoverSkuRegionsForUniverse(skuIds);

  const output: ClassifiedAlert[] = [...legacyWarehouseRows];
  const supplementTasks: Array<{
    sku: SkuNetworkClassified;
    region: string;
    regionCountForSku: number;
    existingAlertId: string | null;
  }> = [];

  for (const sku of skuNetworkRows) {
    const regions = regionsBySku.get(sku.skuId) ?? ['UNMAPPED'];
    for (const region of regions) {
      const unitKey = `${sku.skuId}::${region}`;
      const existingValid = validByUnitKey.get(unitKey);
      if (existingValid) {
        output.push(existingValid);
        continue;
      }
      supplementTasks.push({
        sku,
        region,
        regionCountForSku: regions.length,
        existingAlertId: droppedAlertIdByUnitKey.get(unitKey) ?? null,
      });
    }
  }

  if (supplementTasks.length > 0) {
    const today = getShanghaiBusinessDate();
    const supplementSkuIds = [...new Set(supplementTasks.map((t) => t.sku.skuId))];
    const [supplyByKey, salesMaps, shippingLead, resolvers] = await Promise.all([
      loadAlertListSupply(
        supplementTasks.map((t) => ({
          skuId: t.sku.skuId,
          warehouseCode: null,
          projectedStockoutDate: null,
          fulfillmentRegion: t.region,
          platform: null,
        })),
      ),
      loadAlertSalesWindows({ skuIds: supplementSkuIds, businessDate: today }),
      loadWarehouseShippingLeadMap(),
      loadPlanningRuleResolvers(),
    ]);

    for (const task of supplementTasks) {
      const supply = supplyByKey.get(alertSupplyKey(task.sku.skuId, null, task.region, null));
      const salesWin = pickAlertSalesWindow(salesMaps, {
        skuId: task.sku.skuId,
        fulfillmentRegion: task.region,
        platform: null,
      });
      const policy = alertDecisionPolicy(resolvers, {
        projectGroup: task.sku.projectGroup,
        warehouse: task.sku.warehouseCode,
      });
      output.push(
        classifySupplementRegionRow({
          sku: task.sku,
          region: task.region,
          regionCountForSku: task.regionCountForSku,
          existingAlertId: task.existingAlertId,
          supply,
          sales30d: salesWin?.sales30d ?? null,
          shippingLeadDays:
            task.sku.shippingLeadDays ?? shippingLeadFor(task.sku.warehouseCode ?? '', shippingLead),
          today,
          policy,
        }),
      );
    }
  }

  return dedupeClassifiedAlertsByDecisionUnit(output)
    .map((row) => (row.warehouseCode ? row : { ...row, platform: null }))
    .sort((a, b) => {
      const levelDelta = (LEVEL_RANK[a.level ?? ''] ?? 3) - (LEVEL_RANK[b.level ?? ''] ?? 3);
      if (levelDelta !== 0) return levelDelta;
      return (a.bandDays ?? 9999) - (b.bandDays ?? 9999);
    });
}

function refreshFullRegionClassifiedAlerts(productScope: ProductScope): Promise<ClassifiedAlert[]> {
  const pending = regionUniverseInflight.get(productScope);
  if (pending) return pending;

  const generation = cacheGeneration;
  const promise = buildFullRegionClassifiedAlerts(productScope)
    .then((rows) => {
      if (generation === cacheGeneration) {
        regionUniverseCache.set(productScope, { at: Date.now(), rows });
      }
      return rows;
    })
    .finally(() => {
      if (regionUniverseInflight.get(productScope) === promise) {
        regionUniverseInflight.delete(productScope);
      }
    });
  regionUniverseInflight.set(productScope, promise);
  return promise;
}

async function loadFullRegionClassifiedAlerts(
  productScope: ProductScope,
): Promise<ClassifiedAlert[]> {
  const hit = regionUniverseCache.get(productScope);
  if (hit) {
    const age = Date.now() - hit.at;
    if (age < CACHE_FRESH_MS) return hit.rows;
    if (age < CACHE_STALE_MS) {
      void refreshFullRegionClassifiedAlerts(productScope).catch((err) => {
        console.warn('[alert-action-index] background full region alerts refresh failed:', err);
      });
      return hit.rows;
    }
  }
  return refreshFullRegionClassifiedAlerts(productScope);
}

export async function listClassifiedAlerts(input: {
  productScope: ProductScope;
  action?: AlertActionView | 'all';
  level?: AlertLevel;
  priceReason?: PriceReason;
  q?: string;
  fulfillmentRegion?: string;
  platform?: string;
}): Promise<ClassifiedAlert[]> {
  const needle = input.q?.trim().toLowerCase();
  const regionFilter = input.fulfillmentRegion?.trim().toUpperCase();
  const rows = (await loadFullRegionClassifiedAlerts(input.productScope)).filter((row) => {
    if (regionFilter && (row.fulfillmentRegion ?? '').toUpperCase() !== regionFilter) return false;
    if (row.action === 'none') return false;
    if (input.action && input.action !== 'all') {
      if (
        !matchesInventoryRiskView({
          action: row.action,
          priceReason: row.priceReason,
          view: input.action,
        })
      ) {
        return false;
      }
    }
    if (input.level && row.level !== input.level) return false;
    if (input.priceReason && row.priceReason !== input.priceReason) return false;
    return true;
  });
  return needle
    ? rows.filter(
        (row) =>
          row.skuCode.toLowerCase().includes(needle) || row.skuName.toLowerCase().includes(needle),
      )
    : rows;
}

export async function listSkuNetworkAlerts(input: {
  productScope: ProductScope;
  action?: AlertActionView | 'all';
  level?: AlertLevel;
  q?: string;
}) {
  const { filterSkuNetworkByView } = await import('./alert-sku-network-classify.js');
  let rows = filterSkuNetworkByView(
    await loadSkuNetworkClassified(input.productScope),
    input.action && input.action !== 'all' ? input.action : 'all',
  );
  if (input.level) rows = rows.filter((row) => row.level === input.level);
  const needle = input.q?.trim().toLowerCase();
  if (needle) {
    rows = rows.filter(
      (row) =>
        row.skuCode.toLowerCase().includes(needle) || row.skuName.toLowerCase().includes(needle),
    );
  }
  return rows;
}
