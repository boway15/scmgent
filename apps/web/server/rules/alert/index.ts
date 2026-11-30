import { defineRuleModule } from '../core/define.js';
import { ALERT_PARAMS } from './params.js';

export const alertRule = defineRuleModule({
  code: 'alert',
  name: '预警规则',
  description: '驾驶舱分档：紧缺、下单、健康、轻度超储、超储与近断货保护',
  version: 1,
  params: ALERT_PARAMS,
  scopes: ['global', 'project_group', 'warehouse'],
});

export * from './params.js';
