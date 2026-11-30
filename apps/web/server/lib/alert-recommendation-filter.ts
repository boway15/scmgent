import type { AlertAction } from './alert-action.js';
import { orderCoverDays, recommendOrderForNetworkAlert, recommendShip } from './alert-horizon-demand.js';
import type { PriceReason } from './alert-action.js';
import { alertSupplyKey, loadAlertListSupply } from './alert-list-supply.js';
import { resolveNetworkForecastCoverage } from './alert-network-coverage.js';
import { loadWarehouseShippingLeadMap, shippingLeadFor } from './alert-ship-lead.js';
import { SINGLE_REPLENISHMENT_COVER_DAYS } from './inventory-timeline.js';
import { alertDecisionPolicy, loadPlanningRuleResolvers } from '../rules/runtime.js';

export type RecommendYesNoFilter = boolean | undefined;

export function parseRecommendYesNoQuery(raw: string | undefined): RecommendYesNoFilter {
  const value = raw?.trim().toLowerCase();
  if (value === 'yes' || value === 'y' || value === '1' || value === 'true') return true;
  if (value === 'no' || value === 'n' || value === '0' || value === 'false') return false;
  return undefined;
}

export function orderRecommendYes(input: {
  orderWindowCovered?: boolean;
  orderQty?: number | null;
  orderOverseasReference?: boolean;
}): boolean {
  if ((input.orderQty ?? 0) <= 0) return false;
  if (input.orderOverseasReference) return true;
  return !(input.orderWindowCovered ?? false);
}

export function shipRecommendYes(input: {
  shipWindowCovered?: boolean;
  shipQty?: number | null;
}): boolean {
  return !(input.shipWindowCovered ?? false) && (input.shipQty ?? 0) > 0;
}

export type AlertRecommendFilterRow = {
  id: string;
  skuId: string;
  warehouseCode: string | null;
  projectGroup?: string | null;
  action: AlertAction;
  daysToStockout: number | null;
  /** SKU 全网分档；有值时建议发货分档与 ship 数量按此计算。 */
  networkAction?: AlertAction;
  networkPriceReason?: PriceReason | null;
  shippingLeadDays?: number;
  /** 已预计算好的建议下单/发货是否标志，存在时直接走内存过滤，免去二次查库 */
  orderRecommendYes?: boolean;
  shipRecommendYes?: boolean;
};

/** 在分页前按建议下单 / 建议发货是否=yes 过滤，口径与列表列一致。 */
export async function filterAlertsByRecommendation<T extends AlertRecommendFilterRow>(
  rows: T[],
  input: {
    today: string;
    suggestOrder?: RecommendYesNoFilter;
    suggestShip?: RecommendYesNoFilter;
  },
): Promise<T[]> {
  if (input.suggestOrder === undefined && input.suggestShip === undefined) return rows;
  if (!rows.length) return rows;

  const allPrecomputed = rows.every(
    (row) => row.orderRecommendYes !== undefined && row.shipRecommendYes !== undefined,
  );
  if (allPrecomputed) {
    return rows.filter((row) => {
      if (input.suggestOrder !== undefined && row.orderRecommendYes !== input.suggestOrder) {
        return false;
      }
      if (input.suggestShip !== undefined && row.shipRecommendYes !== input.suggestShip) {
        return false;
      }
      return true;
    });
  }

  const [supplyByKey, shippingLead, resolvers] = await Promise.all([
    loadAlertListSupply(
      rows.map((row) => ({
        skuId: row.skuId,
        warehouseCode: row.warehouseCode,
        projectedStockoutDate: null,
      })),
    ),
    loadWarehouseShippingLeadMap(),
    loadPlanningRuleResolvers(),
  ]);

  return rows.filter((row) => {
    const supply = supplyByKey.get(alertSupplyKey(row.skuId, row.warehouseCode));
    if (!supply) return false;
    const policy = alertDecisionPolicy(resolvers, {
      projectGroup: row.projectGroup,
      warehouse: row.warehouseCode,
    });

    const network = resolveNetworkForecastCoverage({
      today: input.today,
      localQty: supply.networkLocalQty,
      overseasQty: supply.networkOverseasQty,
      inTransitQty: supply.networkInTransitQty,
      forecastDaily: supply.networkForecastDaily,
      flatDaily: supply.networkForecastDaily ? null : supply.networkAvgDaily,
      profileClass: supply.forecastProfileClass,
      forecastP90Daily: supply.forecastP90Daily,
      inTransitWithin45: supply.networkInTransitWithin45 ?? 0,
      inTransitWithin60: supply.networkInTransitWithin60 ?? 0,
      coverDays: orderCoverDays(supply.totalLeadDays, policy.safetyStockDays),
      singleCoverDays: policy.singleCoverDays ?? SINGLE_REPLENISHMENT_COVER_DAYS,
    });

    const orderWindowCovered = network.horizons?.windowCovered ?? false;
    const shipWindowCovered = network.horizons?.shipWindowCovered ?? false;
    const shipAction = row.networkAction ?? row.action;
    const order = recommendOrderForNetworkAlert({
      today: input.today,
      coverageDays: network.coverageDays,
      totalLeadDays: supply.totalLeadDays ?? null,
      safetyStockDays: policy.safetyStockDays,
      horizons: network.horizons,
      networkAction: shipAction === 'none' ? null : shipAction,
      priceReason: row.networkPriceReason ?? null,
      maxCoverQty: network.horizons?.demand30,
      moq: supply.moq,
    });
    const ship = recommendShip({
      today: input.today,
      shipWindowCovered,
      urgent45: network.horizons?.urgent45 ?? 0,
      ship60: network.horizons?.ship60 ?? 0,
      action: shipAction === 'none' ? null : shipAction,
      daysToStockout: row.daysToStockout,
      shippingLeadDays:
        row.shippingLeadDays ?? shippingLeadFor(row.warehouseCode ?? '', shippingLead),
      maxCoverQty: network.horizons?.demand30,
      moq: supply.moq,
    });

    const orderYes = orderRecommendYes({
      orderWindowCovered,
      orderQty: order.orderQty,
      orderOverseasReference: order.orderOverseasReference,
    });
    const shipYes = shipRecommendYes({ shipWindowCovered, shipQty: ship.shipQty });

    if (input.suggestOrder !== undefined && orderYes !== input.suggestOrder) return false;
    if (input.suggestShip !== undefined && shipYes !== input.suggestShip) return false;
    return true;
  });
}
