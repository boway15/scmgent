import { defaultsOf, type ParamSchema, type ParamValues } from '../core/param.js';

export const ALERT_PARAMS = {
  orderTightMaxDays: {
    kind: 'int',
    label: '紧缺下单上限',
    unit: '天',
    default: 90,
    min: 30,
    max: 365,
    help: '全网可售天数不超过该值时判紧缺下单。长交期会再按提前期上移',
  },
  orderMaxDays: {
    kind: 'int',
    label: '下单上限',
    unit: '天',
    default: 120,
    min: 30,
    max: 365,
    help: '超过紧缺上限、不超过该值时判下单',
  },
  healthyMaxDays: {
    kind: 'int',
    label: '健康上限',
    unit: '天',
    default: 150,
    min: 30,
    max: 540,
    help: '超过下单上限、不超过该值时判健康',
  },
  mildOverstockMaxDays: {
    kind: 'int',
    label: '轻度超储上限',
    unit: '天',
    default: 180,
    min: 60,
    max: 720,
    help: '超过健康上限、不超过该值时判轻度超储',
  },
  overstockMaxDays: {
    kind: 'int',
    label: '超储上限',
    unit: '天',
    default: 300,
    min: 90,
    max: 900,
    help: '超过轻度超储、不超过该值时判超储；再高且不在近断货保护内判滞销',
  },
  nearStockoutGuardDays: {
    kind: 'int',
    label: '近断货保护',
    unit: '天',
    default: 120,
    min: 0,
    max: 365,
    help: '确定可售天数不超过该值时，不因全网天数高而判超储或滞销',
  },
} satisfies ParamSchema;

export type AlertParams = ParamValues<typeof ALERT_PARAMS>;

export const ALERT_DEFAULTS: AlertParams = defaultsOf(ALERT_PARAMS);
