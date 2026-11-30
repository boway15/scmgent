import {
  transferDraftToExportRow,
  TRANSFER_EXPORT_HEADERS,
  validateTransferExportRow,
  type TransferExportError,
  type TransferSuggestionDraft,
} from './transfer-suggestion.js';

export async function buildTransferExportWorkbook(rows: TransferSuggestionDraft[]): Promise<{
  buffer: Buffer;
  errors: TransferExportError[];
}> {
  const errors: TransferExportError[] = [];
  const dataRows: (string | number)[][] = [];
  for (const row of rows) {
    const err = validateTransferExportRow(row);
    if (err) {
      errors.push(err);
      continue;
    }
    dataRows.push(transferDraftToExportRow(row));
  }
  if (errors.length) return { buffer: Buffer.alloc(0), errors };

  const XLSX = await import('xlsx');
  const sheet = XLSX.utils.aoa_to_sheet([[...TRANSFER_EXPORT_HEADERS], ...dataRows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, '迅捷调拨导入');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return { buffer, errors: [] };
}
