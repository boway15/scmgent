import type { RuleScopeContext } from './core/resolve.js';
import { createParamsResolver, loadActiveParamSets } from './core/store.js';
import { ALERT_PARAMS, type AlertParams } from './alert/params.js';
import { REPLENISHMENT_PARAMS, type ReplenishmentParams } from './replenishment/params.js';
import { SHIPMENT_PARAMS, type ShipmentParams } from './shipment/params.js';

type Resolved<T> = { values: T };

export type PlanningRuleResolvers = {
  replenishment: (ctx: RuleScopeContext) => Resolved<ReplenishmentParams>;
  shipment: (ctx: RuleScopeContext) => Resolved<ShipmentParams>;
  alert: (ctx: RuleScopeContext) => Resolved<AlertParams>;
};

export async function loadPlanningRuleResolvers(): Promise<PlanningRuleResolvers> {
  const [replenishmentSets, shipmentSets, alertSets] = await Promise.all([
    loadActiveParamSets('replenishment'),
    loadActiveParamSets('shipment'),
    loadActiveParamSets('alert'),
  ]);
  return {
    replenishment: createParamsResolver(REPLENISHMENT_PARAMS, replenishmentSets),
    shipment: createParamsResolver(SHIPMENT_PARAMS, shipmentSets),
    alert: createParamsResolver(ALERT_PARAMS, alertSets),
  };
}

export type AlertDecisionPolicy = {
  safetyStockDays: number;
  singleCoverDays: number;
  shipSlackUrgentDays: number;
  shipSlackMaxDays: number;
  overstockMaxDays: number;
  nearStockoutGuardDays: number;
  orderTightMaxDays: number;
  orderMaxDays: number;
  healthyMaxDays: number;
  mildOverstockMaxDays: number;
};

export function alertDecisionPolicy(
  resolvers: PlanningRuleResolvers,
  ctx: RuleScopeContext,
): AlertDecisionPolicy {
  const replenishment = resolvers.replenishment(ctx).values;
  const shipment = resolvers.shipment(ctx).values;
  const alert = resolvers.alert(ctx).values;
  return {
    safetyStockDays: replenishment.defaultSafetyStockDays,
    singleCoverDays: replenishment.singleCoverDays,
    shipSlackUrgentDays: shipment.shipSlackUrgentDays,
    shipSlackMaxDays: shipment.shipSlackMaxDays,
    overstockMaxDays: alert.overstockMaxDays,
    nearStockoutGuardDays: alert.nearStockoutGuardDays,
    orderTightMaxDays: alert.orderTightMaxDays,
    orderMaxDays: alert.orderMaxDays,
    healthyMaxDays: alert.healthyMaxDays,
    mildOverstockMaxDays: alert.mildOverstockMaxDays,
  };
}

export function alertActionOverrides(policy: AlertDecisionPolicy) {
  return {
    safetyStockDays: policy.safetyStockDays,
    policy: {
      shipSlackUrgentDays: policy.shipSlackUrgentDays,
      shipSlackMaxDays: policy.shipSlackMaxDays,
      overstockMaxDays: policy.overstockMaxDays,
      nearStockoutGuardDays: policy.nearStockoutGuardDays,
      bandFloors: {
        orderTightMax: policy.orderTightMaxDays,
        orderMax: policy.orderMaxDays,
        healthyMax: policy.healthyMaxDays,
        mildOverstockMax: policy.mildOverstockMaxDays,
      },
    },
  };
}
