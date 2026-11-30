import { defineRuleModule } from '../core/define.js';
import { SHIPMENT_PARAMS } from './params.js';

export const shipmentRule = defineRuleModule({
  code: 'shipment',
  name: '出货规则',
  description: '决定要不要发、多急。紧急余量与发货余量按全局、项目组、仓库覆盖',
  version: 1,
  params: SHIPMENT_PARAMS,
  scopes: ['global', 'project_group', 'warehouse'],
});

export * from './params.js';
