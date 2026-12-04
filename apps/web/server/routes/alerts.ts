import { eq, desc, and, or, ilike, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { db, stockAlerts, skus } from '@scm/db';
import {
  inventoryRiskViewLabel,
  isAlertActionView,
  resolveAlertAction,
  type AlertLevel,
  type PriceReason,
} from '../lib/alert-action.js';
import {
  getInventoryRiskCountsForScope,
  invalidateAlertActionCache,
  listClassifiedAlerts,
  listSkuNetworkAlerts,
} from '../lib/alert-action-index.js';
import {
  orderCoverDays,
  recommendOrderForNetworkAlert,
  recommendShip,
} from '../lib/alert-horizon-demand.js';
import { loadWarehouseShippingLeadMap, shippingLeadFor } from '../lib/alert-ship-lead.js';
import { resolveNetworkForecastCoverage } from '../lib/alert-network-coverage.js';
import { alertActionOverrides, alertDecisionPolicy, loadPlanningRuleResolvers } from '../rules/runtime.js';
import { getShanghaiBusinessDate } from '../lib/inventory-daily-snapshot.js';
import { getCurrentUser } from '../lib/auth-context.js';
import { alertSupplyKey, loadAlertListSupply } from '../lib/alert-list-supply.js';
import {
  effectiveShipDaysWithOpenTransit,
  resolveUnitAvgDaily,
  resolveUnitSupplyCoverage,
} from '../lib/alert-unit-supply-coverage.js';
import {
  loadAlertSalesWindows,
  pickAlertSalesWindow,
  type AlertSalesWindow,
} from '../lib/alert-sales-windows.js';
import { requireMenu } from '../lib/rbac.js';
import { writeAuditLog } from '../lib/audit-log.js';
import { parseListPagination } from '../lib/list-pagination.js';
import { withDomesticTransferQty } from '../lib/transfer-pool.js';
import { parseProductScope, productScopeSql } from '../lib/planning-accessory-filter.js';
import {
  filterAlertsByRecommendation,
  parseRecommendYesNoQuery,
} from '../lib/alert-recommendation-filter.js';
import { loadAlertPlanningEnrichmentBySkuIds } from '../lib/alert-planning-enrichment.js';
import { loadPublishedForecastBreakdown } from '../lib/published-forecast-breakdown.js';
import {
  filterRowsByProjectGroupScope,
  isSkuIdInProjectGroupScope,
  resolveLogicalProjectGroupCategoryFilter,
  resolveRequestProjectGroupScope,
  skuCategoryKeysInCondition,
  skuInProjectGroupScope,
  skuProjectGroupCondition,
  type ProjectGroupScope,
} from '../lib/data-scope.js';
import { readProjectGroupsFromHono } from '../lib/project-group-query.js';
import { isSyntheticAlertId } from '../lib/alert-region-universe.js';
import type { ClassifiedAlert } from '../lib/alert-action-index.js';

export const alertRoutes = new Hono();

/** 列表销量优先 sales_history（区域×渠道 / SKU 合计，截止日业务日−2）。 */
function alertListSalesFields(
  salesMaps: Awaited<ReturnType<typeof loadAlertSalesWindows>> | null,
  unit: {
    skuId: string;
    fulfillmentRegion?: string | null;
    platform?: string | null;
  },
  fallback?: {
    turnoverSales7d?: number | null;
    turnoverSales14d?: number | null;
    turnoverSales30d?: number | null;
  } | null,
): {
  turnoverSales7d: number | null;
  turnoverSales14d: number | null;
  turnoverSales30d: number | null;
} {
  const region = unit.fulfillmentRegion ?? null;
  const platform = unit.platform ?? null;
  const sliced = Boolean(region || platform);
  const hit: AlertSalesWindow | null = salesMaps
    ? pickAlertSalesWindow(salesMaps, {
        skuId: unit.skuId,
        fulfillmentRegion: region,
        platform,
      })
    : null;
  if (hit) {
    return {
      turnoverSales7d: hit.sales7d,
      turnoverSales14d: hit.sales14d,
      turnoverSales30d: hit.sales30d,
    };
  }
  // 区域×渠道切片无命中时不回退 SKU 全网周转，避免各渠道显示同一合计。
  if (sliced) {
    return { turnoverSales7d: 0, turnoverSales14d: 0, turnoverSales30d: 0 };
  }
  return {
    turnoverSales7d: fallback?.turnoverSales7d ?? null,
    turnoverSales14d: fallback?.turnoverSales14d ?? null,
    turnoverSales30d: fallback?.turnoverSales30d ?? null,
  };
}

function filterClassifiedByProjectGroupScope(
  rows: ClassifiedAlert[],
  scope: ProjectGroupScope,
): ClassifiedAlert[] {
  if (scope.mode === 'all') return rows;
  return rows.filter((row) => skuInProjectGroupScope(row.projectGroup, scope));
}

function filterSkuRowsByProjectGroupScope<T extends { skuId: string }>(
  rows: T[],
  scope: ProjectGroupScope,
): Promise<T[]> {
  return filterRowsByProjectGroupScope(rows, scope);
}

/** 页面「项目组」多选：按逻辑组展开类目后过滤 SKU */
async function filterSkuRowsByCategoryKeys<T extends { skuId: string }>(
  rows: T[],
  categoryKeys: string[],
): Promise<T[]> {
  if (!categoryKeys.length) return rows;
  const skuIds = [...new Set(rows.map((row) => row.skuId))];
  if (!skuIds.length) return [];
  const allowed = new Set(
    (
      await db
        .select({ id: skus.id })
        .from(skus)
        .where(and(inArray(skus.id, skuIds), skuCategoryKeysInCondition(categoryKeys)))
    ).map((row) => row.id),
  );
  return rows.filter((row) => allowed.has(row.skuId));
}

function finiteDays(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return value;
}

alertRoutes.get('/alerts/summary', requireMenu('inventory.alert'), async (c) => {
  const productScope = parseProductScope(c.req.query('productScope'));
  const scope = await resolveRequestProjectGroupScope(c);
  return c.json(await getInventoryRiskCountsForScope(productScope, scope));
});

alertRoutes.get('/alerts/fulfillment-regions', requireMenu('inventory.alert'), async (c) => {
  const { listInventoryFulfillmentRegionFilters } = await import('../lib/region-mapping.js');
  const items = await listInventoryFulfillmentRegionFilters(db);
  return c.json({ items });
});

alertRoutes.get('/alerts', requireMenu('inventory.alert'), async (c) => {
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );
  const q = c.req.query('q')?.trim();
  const horizonDays = c.req.query('horizonDays')?.trim();
  const alertType = c.req.query('alertType')?.trim();
  const resolved = c.req.query('resolved')?.trim();
  const view = c.req.query('view')?.trim();
  const grain = c.req.query('grain')?.trim() === 'sku' ? 'sku' : 'warehouse';
  const levelQuery = c.req.query('level')?.trim();
  const priceReasonQuery = c.req.query('priceReason')?.trim();
  const level = levelQuery === 'l1' || levelQuery === 'l2' || levelQuery === 'l3' ? (levelQuery as AlertLevel) : undefined;
  const priceReason =
    priceReasonQuery === 'already_out' || priceReasonQuery === 'ship_late' || priceReasonQuery === 'not_ready'
      ? (priceReasonQuery as PriceReason)
      : undefined;
  const suggestOrder = parseRecommendYesNoQuery(c.req.query('suggestOrder'));
  const suggestShip = parseRecommendYesNoQuery(c.req.query('suggestShip'));
  const fulfillmentRegion = c.req.query('fulfillmentRegion')?.trim();
  const platform = c.req.query('platform')?.trim();

  const productScope = parseProductScope(c.req.query('productScope'));
  const projectGroupScope = await resolveRequestProjectGroupScope(c);
  const logicalCodes = readProjectGroupsFromHono(c);
  const { categoryKeys: projectGroupCategoryKeys, empty: projectGroupFilterEmpty } =
    await resolveLogicalProjectGroupCategoryFilter({
      scope: projectGroupScope,
      logicalCodes,
    });
  if (projectGroupFilterEmpty) {
    return c.json({ items: [], total: 0, page, pageSize, openCount: 0, grain });
  }
  const scopeCond = skuProjectGroupCondition(projectGroupScope);
  const categoryCond = projectGroupCategoryKeys.length
    ? skuCategoryKeysInCondition(projectGroupCategoryKeys)
    : undefined;
  const conditions = [
    productScopeSql(productScope),
    ...(scopeCond ? [scopeCond] : []),
    ...(categoryCond ? [categoryCond] : []),
  ];
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(or(ilike(skus.code, pattern), ilike(skus.name, pattern))!);
  }
  if (fulfillmentRegion) conditions.push(eq(stockAlerts.fulfillmentRegion, fulfillmentRegion));
  if (platform) conditions.push(eq(stockAlerts.platform, platform));
  if (alertType) conditions.push(eq(stockAlerts.alertType, alertType));
  if (resolved === 'open') conditions.push(eq(stockAlerts.isResolved, false));
  if (resolved === 'done') conditions.push(eq(stockAlerts.isResolved, true));
  if (horizonDays === 'immediate') {
    conditions.push(sql`${stockAlerts.horizonDays} IS NULL`);
  } else if (horizonDays && horizonDays !== 'all') {
    conditions.push(eq(stockAlerts.horizonDays, Number(horizonDays)));
  }

  const where = conditions.length ? and(...conditions) : undefined;

  const selectFields = {
    id: stockAlerts.id,
    skuId: stockAlerts.skuId,
    skuCode: skus.code,
    skuName: skus.name,
    warehouseCode: stockAlerts.warehouseCode,
    fulfillmentRegion: stockAlerts.fulfillmentRegion,
    platform: stockAlerts.platform,
    alertType: stockAlerts.alertType,
    currentQty: stockAlerts.currentQty,
    safetyQty: stockAlerts.safetyQty,
    horizonDays: stockAlerts.horizonDays,
    projectedQty: stockAlerts.projectedQty,
    projectedStockoutDate: stockAlerts.projectedStockoutDate,
    notifiedAt: stockAlerts.notifiedAt,
    isResolved: stockAlerts.isResolved,
    resolvedAt: stockAlerts.resolvedAt,
    resolvedBy: stockAlerts.resolvedBy,
    projectGroup: skus.projectGroup,
  };

  const ruleResolvers = await loadPlanningRuleResolvers();

  if (view === 'all' || isAlertActionView(view)) {
    if (grain === 'sku') {
      let listed = await filterSkuRowsByCategoryKeys(
        await filterSkuRowsByProjectGroupScope(
          await listSkuNetworkAlerts({
            productScope,
            action: view === 'all' ? 'all' : view,
            level,
            q,
          }),
          projectGroupScope,
        ),
        projectGroupCategoryKeys,
      );
      const today = getShanghaiBusinessDate();
      if (suggestOrder !== undefined || suggestShip !== undefined) {
        listed = await filterAlertsByRecommendation(
          listed.map((row) => ({
            ...row,
            action: row.networkAction,
            daysToStockout: null,
            networkAction: row.networkAction,
            networkPriceReason: row.networkPriceReason,
          })),
          { today, suggestOrder, suggestShip },
        );
      }
      const pageRows = listed.slice(offset, offset + pageSize);
      const missingSupplyRows = pageRows.filter((row) => !row.supply);
      const pageSkuIds = [...new Set(pageRows.map((row) => row.skuId))];
      const [fallbackSupplyByKey, shippingLead, salesMaps] = await Promise.all([
        missingSupplyRows.length
          ? loadAlertListSupply(
              missingSupplyRows.map((row) => ({
                skuId: row.skuId,
                warehouseCode: row.warehouseCode,
                projectedStockoutDate: null,
                fulfillmentRegion: row.fulfillmentRegion,
                platform: row.platform,
              })),
            )
          : Promise.resolve(null),
        missingSupplyRows.length
          ? loadWarehouseShippingLeadMap()
          : Promise.resolve(null),
        pageSkuIds.length ? loadAlertSalesWindows({ skuIds: pageSkuIds, businessDate: today }) : Promise.resolve(null),
      ]);
      const items = pageRows.map((row) => {
        const supply =
          row.supply ??
          fallbackSupplyByKey?.get(
            alertSupplyKey(row.skuId, row.warehouseCode, row.fulfillmentRegion, row.platform),
          );
        const salesFields = alertListSalesFields(
          salesMaps,
          {
            skuId: row.skuId,
            fulfillmentRegion: row.fulfillmentRegion,
            platform: row.platform,
          },
          supply,
        );
        const hasPrecomputed =
          row.supply !== undefined &&
          row.orderRecommendation !== undefined &&
          row.shipRecommendation !== undefined;
        const networkPolicy = alertDecisionPolicy(ruleResolvers, {
          projectGroup: row.projectGroup,
          warehouse: row.warehouseCode,
        });
        const network = hasPrecomputed
          ? {
              coverageDays: row.networkCoverageDays ?? null,
              onHandTransitCoverageDays: row.networkOnHandTransitDays ?? null,
              stockoutDate: row.networkStockoutDate ?? null,
              horizons: row.horizons ?? null,
            }
          : resolveNetworkForecastCoverage({
              today,
              localQty: supply?.networkLocalQty,
              overseasQty: supply?.networkOverseasQty,
              inTransitQty: supply?.networkInTransitQty,
              forecastDaily: supply?.networkForecastDaily,
              flatDaily: supply?.networkForecastDaily ? null : supply?.networkAvgDaily,
              profileClass: supply?.forecastProfileClass,
              forecastP90Daily: supply?.forecastP90Daily,
              inTransitWithin45: supply?.networkInTransitWithin45 ?? 0,
              inTransitWithin60: supply?.networkInTransitWithin60 ?? 0,
              coverDays: orderCoverDays(supply?.totalLeadDays, networkPolicy.safetyStockDays),
              singleCoverDays: networkPolicy.singleCoverDays,
            });
        const networkAction = row.networkAction === 'none' ? null : row.networkAction;
        const order =
          row.orderRecommendation ??
          recommendOrderForNetworkAlert({
            today,
            coverageDays: network.coverageDays,
            totalLeadDays: supply?.totalLeadDays ?? null,
            safetyStockDays: networkPolicy.safetyStockDays,
            horizons: network.horizons,
            networkAction,
            priceReason: row.networkPriceReason,
            maxCoverQty: network.horizons?.demand30,
            moq: supply?.moq,
          });
        const ship =
          row.shipRecommendation ??
          recommendShip({
            today,
            shipWindowCovered: network.horizons?.shipWindowCovered ?? false,
            urgent45: network.horizons?.urgent45 ?? 0,
            ship60: network.horizons?.ship60 ?? 0,
            action: networkAction,
            daysToStockout: finiteDays(network.onHandTransitCoverageDays),
            shippingLeadDays:
              row.shippingLeadDays ??
              (shippingLead ? shippingLeadFor(row.warehouseCode ?? '', shippingLead) : 45),
            maxCoverQty: network.horizons?.demand30,
            moq: supply?.moq,
          });
        const displayView =
          inventoryRiskViewLabel({
            action: row.networkAction,
            priceReason: row.networkPriceReason,
          }) ?? row.networkAction;
        return {
          id: row.id,
          skuId: row.skuId,
          skuCode: row.skuCode,
          skuName: row.skuName,
          warehouseCode: row.warehouseCode,
          alertType: row.networkAction,
          currentQty: 0,
          safetyQty: 0,
          horizonDays: null,
          projectedQty: null,
          projectedStockoutDate: network.stockoutDate,
          notifiedAt: null,
          isResolved: false,
          resolvedAt: null,
          resolvedBy: null,
          grain,
          localQty: supply?.networkLocalQty ?? 0,
          overseasQty: supply?.networkOverseasQty ?? 0,
          inTransitQty: supply?.networkInTransitQty ?? 0,
          futureNeedQty: supply?.networkFutureNeedQty ?? null,
          networkLocalQty: supply?.networkLocalQty ?? null,
          networkOverseasQty: supply?.networkOverseasQty ?? null,
          networkInTransitQty: supply?.networkInTransitQty ?? null,
          networkFutureNeedQty: supply?.networkFutureNeedQty ?? null,
          networkAvgDaily: supply?.networkAvgDaily ?? null,
          coverageBasis: supply?.coverageBasis ?? null,
          ...salesFields,
          networkBandDays: network.coverageDays,
          networkOnHandTransitDays: network.onHandTransitCoverageDays,
          networkStockoutDate: network.stockoutDate,
          demand150: network.horizons?.demand150 ?? null,
          demand120: network.horizons?.demand120 ?? null,
          demand90: network.horizons?.demand90 ?? null,
          gap90: network.horizons?.gap90 ?? null,
          gap120: network.horizons?.gap120 ?? null,
          gap150: network.horizons?.gap150 ?? null,
          orderByDate: order.orderByDate,
          orderQty: order.orderQty,
          orderNow: order.orderNow,
          orderOverseasReference: order.orderOverseasReference ?? false,
          ship60: network.horizons?.ship60 ?? null,
          urgent45: network.horizons?.urgent45 ?? null,
          shipByDate: ship.shipByDate,
          shipQty: ship.shipQty,
          shipNow: ship.shipNow,
          orderWindowCovered: network.horizons?.windowCovered ?? false,
          shipWindowCovered: network.horizons?.shipWindowCovered ?? false,
          onHandCoverageDays: network.coverageDays,
          inTransitCoverageDays: null,
          warehouseOnHandTransitDays: network.onHandTransitCoverageDays,
          inTransitUndatedQty: supply?.networkInTransitUndatedQty ?? 0,
          action: displayView,
          priceReason: row.networkPriceReason,
          level: row.level,
          ownerLabel: '',
          hasShippableLots: row.hasShippableLots,
          hasUnallocatedLocal: false,
          daysToStockout: finiteDays(network.onHandTransitCoverageDays),
          coverageDays: network.coverageDays,
          bandDays: network.coverageDays,
        };
      });
      return c.json({
        items: await withDomesticTransferQty(items),
        total: listed.length,
        page,
        pageSize,
        openCount: listed.length,
        grain,
      });
    }

    let listed = await filterSkuRowsByCategoryKeys(
      filterClassifiedByProjectGroupScope(
        await listClassifiedAlerts({
          productScope,
          action: view === 'all' ? 'all' : view,
          level,
          priceReason,
          q,
          fulfillmentRegion,
          platform,
        }),
        projectGroupScope,
      ),
      projectGroupCategoryKeys,
    );
    const today = getShanghaiBusinessDate();
    if (suggestOrder !== undefined || suggestShip !== undefined) {
      listed = await filterAlertsByRecommendation(listed, { today, suggestOrder, suggestShip });
    }
    const pageRows = listed.slice(offset, offset + pageSize);
    const realIds = pageRows.filter((row) => !isSyntheticAlertId(row.id)).map((row) => row.id);
    const selected = realIds.length
      ? await db
          .select(selectFields)
          .from(stockAlerts)
          .innerJoin(skus, eq(skus.id, stockAlerts.skuId))
          .where(inArray(stockAlerts.id, realIds))
      : [];
    const byId = new Map(selected.map((row) => [row.id, row]));
    const ordered = pageRows.map((row) => {
      const found = byId.get(row.id);
      if (found) return found;
      return {
        id: row.id,
        skuId: row.skuId,
        skuCode: row.skuCode,
        skuName: row.skuName,
        warehouseCode: row.warehouseCode,
        fulfillmentRegion: row.fulfillmentRegion,
        platform: null as string | null,
        alertType: row.action,
        currentQty: 0,
        safetyQty: 0,
        horizonDays: null as number | null,
        projectedQty: null as number | null,
        projectedStockoutDate: null as string | null,
        notifiedAt: null as Date | null,
        isResolved: false,
        resolvedAt: null as Date | null,
        resolvedBy: null as string | null,
        projectGroup: row.projectGroup,
      };
    });
    const classById = new Map(pageRows.map((row) => [row.id, row]));
    const pageSkuIds = [...new Set(ordered.map((row) => row.skuId))];
    const [supplyByKey, warehouseShippingLead, salesMaps] = await Promise.all([
      loadAlertListSupply(
        ordered.map((row) => ({
          skuId: row.skuId,
          warehouseCode: row.warehouseCode,
          projectedStockoutDate: row.projectedStockoutDate,
          fulfillmentRegion: row.fulfillmentRegion,
          platform: null,
        })),
      ),
      loadWarehouseShippingLeadMap(),
      pageSkuIds.length ? loadAlertSalesWindows({ skuIds: pageSkuIds, businessDate: today }) : Promise.resolve(null),
    ]);
    const items = ordered.map((row) => {
      const classifiedRow = classById.get(row.id);
      const region = row.fulfillmentRegion ?? classifiedRow?.fulfillmentRegion ?? null;
      const supply = supplyByKey.get(
        alertSupplyKey(row.skuId, row.warehouseCode, region, null),
      );
      const salesFields = alertListSalesFields(
        salesMaps,
        {
          skuId: row.skuId,
          fulfillmentRegion: region,
          platform: null,
        },
        supply,
      );
      const listPolicy = alertDecisionPolicy(ruleResolvers, {
        projectGroup: row.projectGroup ?? classifiedRow?.projectGroup,
        warehouse: row.warehouseCode,
      });
      const network = resolveNetworkForecastCoverage({
        today,
        localQty: supply?.networkLocalQty,
        overseasQty: supply?.networkOverseasQty,
        inTransitQty: supply?.networkInTransitQty,
        forecastDaily: supply?.networkForecastDaily,
        flatDaily: supply?.networkForecastDaily ? null : supply?.networkAvgDaily,
        profileClass: supply?.forecastProfileClass,
        forecastP90Daily: supply?.forecastP90Daily,
        inTransitWithin45: supply?.networkInTransitWithin45 ?? 0,
        inTransitWithin60: supply?.networkInTransitWithin60 ?? 0,
        coverDays: orderCoverDays(supply?.totalLeadDays, listPolicy.safetyStockDays),
        singleCoverDays: listPolicy.singleCoverDays,
      });
      const unitAvgDaily = resolveUnitAvgDaily({
        unitForecastAvgDaily: supply?.unitForecastAvgDaily,
        sales30d: salesFields.turnoverSales30d,
        warehouseAvgDaily: supply?.warehouseAvgDaily,
      });
      const unitCoverage = resolveUnitSupplyCoverage({
        localQty: supply?.localQty ?? null,
        overseasQty: supply?.overseasQty ?? null,
        inTransitQty: supply?.inTransitQty ?? null,
        avgDaily: unitAvgDaily,
        today,
      });
      const inTransitCoverageDays = unitCoverage.inTransitDays;
      const warehouseOnHandTransitDays = unitCoverage.onHandTransitDays;

      // 列表用本单元分摊海外+在途再判一次：有可售则不展示「已断货」
      let listAction = classifiedRow?.action ?? null;
      let listPriceReason = classifiedRow?.priceReason ?? null;
      let onHandAlreadyOut = Boolean(classifiedRow?.onHandAlreadyOut);
      const confirmedShipDays = classifiedRow?.daysToStockout ?? null;
      const unitOpen = effectiveShipDaysWithOpenTransit({
        confirmedShipDays:
          confirmedShipDays != null && confirmedShipDays <= 0
            ? confirmedShipDays
            : listPriceReason === 'already_out'
              ? 0
              : confirmedShipDays,
        overseasQty: supply?.overseasQty ?? 0,
        inTransitQty: supply?.inTransitQty ?? 0,
        avgDaily: unitAvgDaily,
      });
      if (
        unitOpen.onHandAlreadyOut &&
        unitOpen.shipDays != null &&
        unitOpen.shipDays > 0 &&
        listAction === 'price' &&
        listPriceReason === 'already_out'
      ) {
        onHandAlreadyOut = true;
        const remapped = resolveAlertAction({
          shipDays: unitOpen.shipDays,
          fullDays: unitCoverage.bandDays ?? unitOpen.shipDays,
          shippingLeadDays: shippingLeadFor(row.warehouseCode ?? '', warehouseShippingLead),
          hasShippableLots: classifiedRow?.hasShippableLots ?? false,
          noise: false,
          totalLeadDays: supply?.totalLeadDays ?? null,
          ...alertActionOverrides(listPolicy),
        });
        listAction = remapped.action;
        listPriceReason = remapped.priceReason;
      }
      const action =
        (listAction
          ? inventoryRiskViewLabel({
              action: listAction,
              priceReason: listPriceReason,
            })
          : null) ?? (view === 'all' ? null : view);
      const shipAction = listAction === 'none' || listAction == null ? null : listAction;
      const order = recommendOrderForNetworkAlert({
        today,
        coverageDays: network.coverageDays,
        totalLeadDays: supply?.totalLeadDays ?? null,
        safetyStockDays: listPolicy.safetyStockDays,
        horizons: network.horizons,
        networkAction: shipAction,
        priceReason: classifiedRow?.priceReason ?? null,
        maxCoverQty: network.horizons?.demand30,
        moq: supply?.moq,
      });
      const ship = recommendShip({
        today,
        shipWindowCovered: network.horizons?.shipWindowCovered ?? false,
        urgent45: network.horizons?.urgent45 ?? 0,
        ship60: network.horizons?.ship60 ?? 0,
        action: shipAction,
        daysToStockout: classifiedRow?.daysToStockout ?? null,
        shippingLeadDays: shippingLeadFor(row.warehouseCode ?? '', warehouseShippingLead),
        maxCoverQty: network.horizons?.demand30,
        moq: supply?.moq,
      });
      return {
        ...row,
        platform: row.warehouseCode ? row.platform : null,
        grain,
        localQty: supply?.localQty ?? null,
        awaitingInboundQty: supply?.awaitingInboundQty ?? 0,
        overseasQty: supply?.overseasQty ?? null,
        inTransitQty: supply?.inTransitQty ?? null,
        futureNeedQty:
          supply?.futureNeedQty ??
          (unitAvgDaily != null && unitAvgDaily > 0
            ? Math.round(unitAvgDaily * (supply?.totalLeadDays && supply.totalLeadDays > 0 ? supply.totalLeadDays : 90))
            : null),
        projectedStockoutDate:
          unitCoverage.stockoutDate ??
          supply?.projectedStockoutDate ??
          row.projectedStockoutDate,
        networkLocalQty: supply?.networkLocalQty ?? null,
        networkOverseasQty: supply?.networkOverseasQty ?? null,
        networkInTransitQty: supply?.networkInTransitQty ?? null,
        networkFutureNeedQty: supply?.networkFutureNeedQty ?? null,
        networkAvgDaily: supply?.networkAvgDaily ?? null,
        coverageBasis: supply?.coverageBasis ?? null,
        ...salesFields,
        networkBandDays: network.coverageDays,
        networkOnHandTransitDays: network.onHandTransitCoverageDays,
        networkStockoutDate: network.stockoutDate,
        demand150: network.horizons?.demand150 ?? null,
        demand120: network.horizons?.demand120 ?? null,
        demand90: network.horizons?.demand90 ?? null,
        gap90: network.horizons?.gap90 ?? null,
        gap120: network.horizons?.gap120 ?? null,
        gap150: network.horizons?.gap150 ?? null,
        orderByDate: order.orderByDate,
        orderQty: order.orderQty,
        orderNow: order.orderNow,
        orderOverseasReference: order.orderOverseasReference ?? false,
        ship60: network.horizons?.ship60 ?? null,
        urgent45: network.horizons?.urgent45 ?? null,
        shipByDate: ship.shipByDate,
        shipQty: ship.shipQty,
        shipNow: ship.shipNow,
        orderWindowCovered: network.horizons?.windowCovered ?? false,
        shipWindowCovered: network.horizons?.shipWindowCovered ?? false,
        onHandCoverageDays:
          unitCoverage.onHandDays != null && Number.isFinite(unitCoverage.onHandDays)
            ? unitCoverage.onHandDays
            : (classifiedRow?.onHandCoverageDays ?? null),
        inTransitCoverageDays:
          inTransitCoverageDays != null && Number.isFinite(inTransitCoverageDays)
            ? inTransitCoverageDays
            : null,
        warehouseOnHandTransitDays:
          warehouseOnHandTransitDays != null && Number.isFinite(warehouseOnHandTransitDays)
            ? warehouseOnHandTransitDays
            : null,
        inTransitUndatedQty: supply?.inTransitUndatedQty ?? null,
        action,
        priceReason: listPriceReason,
        onHandAlreadyOut,
        level: classifiedRow?.level ?? null,
        ownerLabel: classifiedRow?.ownerLabel ?? '',
        hasShippableLots: classifiedRow?.hasShippableLots ?? false,
        hasUnallocatedLocal: classifiedRow?.hasUnallocatedLocal ?? false,
        daysToStockout: classifiedRow?.daysToStockout ?? null,
        coverageDays: classifiedRow?.coverageDays ?? null,
        bandDays: unitCoverage.bandDays,
        unitForecastPeriodAvg: supply?.unitForecastPeriodAvg ?? null,
        unitForecastShare: supply?.unitForecastShare ?? null,
      };
    });
    return c.json({
      items: await withDomesticTransferQty(items),
      total: listed.length,
      page,
      pageSize,
      openCount: listed.length,
      grain,
    });
  }

function dedupeAlertsBySku<T extends { skuId: string; level: string | null }>(rows: T[]): T[] {
  const rank: Record<string, number> = { l3: 0, l2: 1, l1: 2 };
  const bySku = new Map<string, T>();
  for (const row of rows) {
    const prev = bySku.get(row.skuId);
    if (!prev) {
      bySku.set(row.skuId, row);
      continue;
    }
    const prevRank = rank[prev.level ?? ''] ?? 3;
    const nextRank = rank[row.level ?? ''] ?? 3;
    if (nextRank < prevRank) bySku.set(row.skuId, row);
  }
  return [...bySku.values()];
}

  const base = db
    .select(selectFields)
    .from(stockAlerts)
    .innerJoin(skus, eq(skus.id, stockAlerts.skuId))
    .$dynamic();

  const [rows, countRow, openCountRow] = await Promise.all([
    (where ? base.where(where) : base)
      .orderBy(desc(stockAlerts.notifiedAt))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(stockAlerts)
      .innerJoin(skus, eq(skus.id, stockAlerts.skuId))
      .where(where),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(stockAlerts)
      .innerJoin(skus, eq(skus.id, stockAlerts.skuId))
      .where(
        and(
          eq(stockAlerts.isResolved, false),
          productScopeSql(productScope),
          ...(scopeCond ? [scopeCond] : []),
          ...(categoryCond ? [categoryCond] : []),
        ),
      ),
  ]);

  const supplyByKey = await loadAlertListSupply(
    rows.map((row) => ({
      skuId: row.skuId,
      warehouseCode: row.warehouseCode,
      projectedStockoutDate: row.projectedStockoutDate,
      fulfillmentRegion: row.fulfillmentRegion,
      platform: row.platform,
    })),
  );
  const items = rows.map((row) => {
    const supply = supplyByKey.get(
      alertSupplyKey(row.skuId, row.warehouseCode, row.fulfillmentRegion, row.platform),
    );
    return {
      ...row,
      localQty: supply?.localQty ?? null,
      awaitingInboundQty: supply?.awaitingInboundQty ?? 0,
      overseasQty: supply?.overseasQty ?? null,
      inTransitQty: supply?.inTransitQty ?? null,
      futureNeedQty: supply?.futureNeedQty ?? null,
      projectedStockoutDate: supply?.projectedStockoutDate ?? row.projectedStockoutDate,
      networkLocalQty: supply?.networkLocalQty ?? null,
      networkOverseasQty: supply?.networkOverseasQty ?? null,
      networkInTransitQty: supply?.networkInTransitQty ?? null,
      networkFutureNeedQty: supply?.networkFutureNeedQty ?? null,
      networkStockoutDate: resolveNetworkForecastCoverage({
        today: getShanghaiBusinessDate(),
        localQty: supply?.networkLocalQty,
        overseasQty: supply?.networkOverseasQty,
        inTransitQty: supply?.networkInTransitQty,
        forecastDaily: supply?.networkForecastDaily,
        flatDaily: supply?.networkForecastDaily ? null : supply?.networkAvgDaily,
        profileClass: supply?.forecastProfileClass,
        forecastP90Daily: supply?.forecastP90Daily,
      }).stockoutDate,
    };
  });

  return c.json({
    items,
    total: countRow[0]?.count ?? 0,
    page,
    pageSize,
    openCount: openCountRow[0]?.count ?? 0,
  });
});

/** 库存概览「预测日均」明细：已发布销售预测的全周期，按销售区域 × 平台拆开。 */
alertRoutes.get('/alerts/skus/:skuId/published-forecast', requireMenu('inventory.alert'), async (c) => {
  const skuId = c.req.param('skuId')?.trim();
  if (!skuId) return c.json({ error: '缺少 SKU' }, 400);
  const scope = await resolveRequestProjectGroupScope(c);
  if (!(await isSkuIdInProjectGroupScope(skuId, scope))) {
    return c.json({ error: 'SKU 不存在' }, 404);
  }
  const breakdown = await loadPublishedForecastBreakdown(skuId);
  if (!breakdown) return c.json({ error: 'SKU 不存在' }, 404);
  return c.json(breakdown);
});

/** 按 SKU 异步补齐规划列，避免拖慢主列表 */
alertRoutes.get('/alerts/planning-metrics', requireMenu('inventory.alert'), async (c) => {
  const raw = c.req.query('skuIds')?.trim() ?? '';
  const skuIds = [
    ...new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].slice(0, 40);
  if (!skuIds.length) return c.json({ items: [] });
  const bySku = await loadAlertPlanningEnrichmentBySkuIds(skuIds);
  const items = skuIds.map((skuId) => {
    const row = bySku.get(skuId);
    return {
      skuId,
      forecastAvgDaily: row?.forecastAvgDaily ?? null,
      planningAvgDaily: row?.planningAvgDaily ?? null,
      planningDemandSource: row?.planningDemandSource ?? null,
      suggestedQty: row?.suggestedQty ?? null,
      suggestedDate: row?.suggestedDate ?? null,
      suggestedTransfer: null as null,
    };
  });
  return c.json({ items });
});

alertRoutes.patch('/alerts/:id/resolve', requireMenu('inventory.alert'), async (c) => {
  const alertId = c.req.param('id');
  if (isSyntheticAlertId(alertId)) {
    return c.json({ message: '该区域行暂无开放预警记录，无需标记已处理' }, 404);
  }
  const user = await getCurrentUser(c);
  const [row] = await db
    .update(stockAlerts)
    .set({ isResolved: true, resolvedAt: new Date(), resolvedBy: user.id })
    .where(eq(stockAlerts.id, alertId))
    .returning();

  if (!row) return c.json({ message: 'Alert not found' }, 404);

  invalidateAlertActionCache();

  await writeAuditLog(c, {
    action: 'stock_alert.resolve',
    resourceType: 'stock_alert',
    resourceId: row.id,
    user,
  });

  return c.json(row);
});
