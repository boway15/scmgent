/**
 * 周转导入只为有量的仓写行，而读取端取 (SKU, 仓) 最新一行。
 * 本批出现的 SKU 若某仓上次有量、这次没写，需要补一行 0，否则旧数量会一直生效。
 */

export type LatestStockRow = {
  skuId: string;
  warehouse: string;
  recordedDate: string;
  qtyAvailable: number;
  qtyInTransit: number;
  qtyInProduction: number;
  qtyReserved: number;
};

export type WrittenStockBatch = Map<string, { recordedDate: string; warehouses: Set<string> }>;

export function planStaleZeroRows(params: {
  latest: LatestStockRow[];
  written: WrittenStockBatch;
}): Array<{ skuId: string; warehouse: string; recordedDate: string }> {
  const zeros: Array<{ skuId: string; warehouse: string; recordedDate: string }> = [];
  for (const row of params.latest) {
    const batch = params.written.get(row.skuId);
    if (!batch || batch.warehouses.has(row.warehouse)) continue;
    if (row.recordedDate > batch.recordedDate) continue;
    const hasQty =
      row.qtyAvailable !== 0 ||
      row.qtyInTransit !== 0 ||
      row.qtyInProduction !== 0 ||
      row.qtyReserved !== 0;
    if (!hasQty) continue;
    zeros.push({ skuId: row.skuId, warehouse: row.warehouse, recordedDate: batch.recordedDate });
  }
  return zeros;
}
