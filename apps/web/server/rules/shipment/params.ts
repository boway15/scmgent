import { defaultsOf, type ParamSchema, type ParamValues } from '../core/param.js';

export const SHIPMENT_PARAMS = {
  shipSlackUrgentDays: {
    kind: 'int',
    label: '紧急发货余量',
    unit: '天',
    default: 7,
    min: 0,
    max: 60,
    help: '可售天数比海运交期多出的天数不超过该值时，判紧急发货',
  },
  shipSlackMaxDays: {
    kind: 'int',
    label: '发货余量',
    unit: '天',
    default: 15,
    min: 0,
    max: 90,
    help: '余量在紧急阈值与该值之间时判普通发货；超过则不因船期建议发货',
  },
} satisfies ParamSchema;

export type ShipmentParams = ParamValues<typeof SHIPMENT_PARAMS>;

export const SHIPMENT_DEFAULTS: ShipmentParams = defaultsOf(SHIPMENT_PARAMS);
