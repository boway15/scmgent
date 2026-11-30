/** 调拨建议草稿：与调拨明细快照无关，导出列对齐迅捷导入会用到的单据字段。 */

export const TRANSFER_EXPORT_HEADERS = ['SKU', '数量', '出库仓', '目的仓', '运输方式', '备注'] as const;

export type TransferSuggestionDraft = {
  skuCode: string;
  qty: number;
  sourceWarehouse: string;
  destWarehouse: string;
  shipMethod: string;
  fulfillmentRegion?: string | null;
  platform?: string | null;
  remark?: string | null;
};

export type TransferExportError = { skuCode: string; fields: string[] };

/** 调拨数量 = 建议发货数量。不需要出货时返回 null。 */
export function resolveTransferShipQty(shipQty: number | null | undefined): number | null {
  const qty = Math.round(Number(shipQty) || 0);
  return qty > 0 ? qty : null;
}

export function buildTransferRemark(input: {
  fulfillmentRegion?: string | null;
  platform?: string | null;
  extra?: string | null;
}): string {
  const bits: string[] = [];
  const region = input.fulfillmentRegion?.trim();
  if (region) bits.push(`区域:${region}`);
  const platform = input.platform?.trim();
  if (platform) bits.push(`平台:${platform}`);
  const extra = input.extra?.trim();
  if (extra) bits.push(extra);
  return bits.join('; ');
}

export function validateTransferExportRow(row: TransferSuggestionDraft): TransferExportError | null {
  const fields: string[] = [];
  if (!row.skuCode.trim()) fields.push('SKU');
  if (!Number.isFinite(row.qty) || row.qty <= 0) fields.push('数量');
  const source = row.sourceWarehouse.trim();
  const dest = row.destWarehouse.trim();
  if (!source) fields.push('出库仓');
  if (!dest) fields.push('目的仓');
  if (source && dest && source === dest) fields.push('出库仓与目的仓不能相同');
  if (!row.shipMethod.trim()) fields.push('运输方式');
  return fields.length ? { skuCode: row.skuCode || '—', fields } : null;
}

export function transferDraftToExportRow(row: TransferSuggestionDraft): (string | number)[] {
  const remark =
    row.remark?.trim() ||
    buildTransferRemark({
      fulfillmentRegion: row.fulfillmentRegion,
      platform: row.platform,
    });
  return [
    row.skuCode.trim(),
    Math.round(row.qty),
    row.sourceWarehouse.trim(),
    row.destWarehouse.trim(),
    row.shipMethod.trim() || '海运',
    remark,
  ];
}
