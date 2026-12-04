/**
 * 库存概览本单元可售：分摊件数 ÷ 单元日均（预测叶子优先）。
 * 无有效日均时返回 null，禁止填 9999。
 */
import { stockoutDateFromBandDays } from './alert-action.js';
import { capCoverageDays } from './alert-horizon-demand.js';

/** avg 无效时返回 null（不用 MAX_COVERAGE_DAYS）。 */
export function coverageDaysFromQtyStrict(
  qty: number | null | undefined,
  avgDaily: number | null | undefined,
): number | null {
  if (qty == null || !Number.isFinite(qty)) return null;
  if (avgDaily == null || !Number.isFinite(avgDaily) || avgDaily <= 0) return null;
  if (qty <= 0) return 0;
  return capCoverageDays(qty / avgDaily);
}

/**
 * 单元日均：已发布区域×平台预测前向日均 → 近30天销量/30 → 健康日均。
 */
export function resolveUnitAvgDaily(input: {
  unitForecastAvgDaily?: number | null;
  sales30d?: number | null;
  warehouseAvgDaily?: number | null;
}): number | null {
  const forecast = input.unitForecastAvgDaily;
  if (forecast != null && Number.isFinite(forecast) && forecast > 0) return forecast;
  const sales30 = input.sales30d;
  if (sales30 != null && Number.isFinite(sales30) && sales30 > 0) return sales30 / 30;
  const wh = input.warehouseAvgDaily;
  if (wh != null && Number.isFinite(wh) && wh > 0) return wh;
  return null;
}

export type UnitSupplyCoverage = {
  bandDays: number | null;
  stockoutDate: string | null;
  onHandDays: number | null;
  inTransitDays: number | null;
  onHandTransitDays: number | null;
};

/**
 * 确定在库已断（shipDays≤0）但开放海外/在途仍有货时：
 * 用开放池可售天数参与分档，避免误标「已断货」。
 * avg 缺失时若件数>0 返回 1（仅用于跳出 already_out，不做精确天数）。
 */
export function effectiveShipDaysWithOpenTransit(input: {
  confirmedShipDays: number | null;
  overseasQty: number;
  inTransitQty: number;
  avgDaily: number | null;
}): { shipDays: number | null; onHandAlreadyOut: boolean } {
  const confirmed = input.confirmedShipDays;
  const openQty = Math.max(0, input.overseasQty) + Math.max(0, input.inTransitQty);
  const onHandAlreadyOut = confirmed != null && confirmed <= 0;
  if (!onHandAlreadyOut || openQty <= 0) {
    return { shipDays: confirmed, onHandAlreadyOut: false };
  }
  const openDays = coverageDaysFromQtyStrict(openQty, input.avgDaily);
  return {
    shipDays: openDays != null && openDays > 0 ? openDays : 1,
    onHandAlreadyOut: true,
  };
}

export function resolveUnitSupplyCoverage(input: {
  localQty: number | null;
  overseasQty: number | null;
  inTransitQty: number | null;
  avgDaily: number | null;
  today: string;
}): UnitSupplyCoverage {
  const { localQty, overseasQty, inTransitQty, avgDaily, today } = input;
  if (localQty == null || overseasQty == null || inTransitQty == null) {
    return {
      bandDays: null,
      stockoutDate: null,
      onHandDays: null,
      inTransitDays: null,
      onHandTransitDays: null,
    };
  }
  const total = localQty + overseasQty + inTransitQty;
  const bandDays = coverageDaysFromQtyStrict(total, avgDaily);
  const onHandDays = coverageDaysFromQtyStrict(overseasQty, avgDaily);
  const inTransitDays = coverageDaysFromQtyStrict(inTransitQty, avgDaily);
  const onHandTransitDays = coverageDaysFromQtyStrict(overseasQty + inTransitQty, avgDaily);
  return {
    bandDays,
    stockoutDate: stockoutDateFromBandDays(today, bandDays),
    onHandDays,
    inTransitDays,
    onHandTransitDays,
  };
}
