import {
  parseXunjieDraft,
  validateXunjieRow,
  xunjieDraftToExportRow,
  XUNJIE_EXPORT_HEADERS,
  type XunjieExportError,
} from './reorder-xunjie.js';

export type XunjieExportSourceRow = {
  skuCode: string;
  warehouseCode?: string | null;
  metrics?: unknown;
};

export async function buildXunjieExportWorkbook(rows: XunjieExportSourceRow[]): Promise<{
  buffer: Buffer;
  errors: XunjieExportError[];
}> {
  const errors: XunjieExportError[] = [];
  const dataRows: (string | number)[][] = [];

  for (const row of rows) {
    const draft = parseXunjieDraft(row.metrics);
    if (!draft.destWarehouse.trim() && row.warehouseCode?.trim()) {
      draft.destWarehouse = row.warehouseCode.trim();
    }
    const err = validateXunjieRow(row.skuCode, draft);
    if (err) {
      errors.push(err);
      continue;
    }
    dataRows.push(xunjieDraftToExportRow(row.skuCode, draft));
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
  XLSX.utils.book_append_sheet(wb, sheet, '迅捷补货导入');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return { buffer, errors: [] };
}
