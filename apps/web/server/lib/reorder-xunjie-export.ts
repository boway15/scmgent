import {
  fallbackStockingRemark,
  parseXunjieDraft,
  resolveExpectedDeliveryDate,
  validateXunjieRow,
  xunjieDraftToExportRow,
  XUNJIE_EXPORT_HEADERS,
  type XunjieDraft,
  type XunjieExportError,
} from './reorder-xunjie.js';

export type XunjieExportSourceRow = {
  skuCode: string;
  suggestedQty: number;
  warehouseCode?: string | null;
  metrics?: unknown;
  leadTimeDays?: number | null;
  addedDate?: string | null;
  reason?: string | null;
  fulfillmentRegion?: string | null;
  platform?: string | null;
};

export async function buildXunjieExportWorkbook(rows: XunjieExportSourceRow[]): Promise<{
  buffer: Buffer;
  errors: XunjieExportError[];
}> {
  const errors: XunjieExportError[] = [];
  const dataRows: (string | number)[][] = [];

  for (const row of rows) {
    const draft = parseXunjieDraft(row.metrics);
    if (!draft.remark.trim()) {
      draft.remark = fallbackStockingRemark({
        reason: row.reason,
        fulfillmentRegion: row.fulfillmentRegion,
        platform: row.platform,
      });
    }
    if (!draft.destWarehouse.trim() && row.warehouseCode?.trim()) {
      draft.destWarehouse = row.warehouseCode.trim();
    }
    const exportDraft: XunjieDraft = {
      ...draft,
      expectedDeliveryDate: resolveExpectedDeliveryDate(
        draft,
        row.leadTimeDays,
        row.addedDate,
      ),
    };
    const err = validateXunjieRow(row.skuCode, row.suggestedQty, exportDraft);
    if (err) {
      errors.push(err);
      continue;
    }
    dataRows.push(xunjieDraftToExportRow(row.skuCode, row.suggestedQty, exportDraft));
  }

  if (errors.length) {
    return { buffer: Buffer.alloc(0), errors };
  }

  const XLSX = await import('xlsx');
  const sheet = XLSX.utils.aoa_to_sheet([
    [...XUNJIE_EXPORT_HEADERS],
    ...dataRows,
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, '迅捷备货导入');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return { buffer, errors: [] };
}
