import type { ParamSchema } from './core/param.js';
import type { RuleModuleMeta } from './core/define.js';
import { alertRule } from './alert/index.js';
import { replenishmentRule } from './replenishment/index.js';
import { shipmentRule } from './shipment/index.js';

export const RULE_MODULES: ReadonlyArray<RuleModuleMeta<ParamSchema>> = [
  replenishmentRule,
  shipmentRule,
  alertRule,
];

export function getRuleModule(code: string): RuleModuleMeta<ParamSchema> | undefined {
  return RULE_MODULES.find((m) => m.code === code);
}
