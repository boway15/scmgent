const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES_LARGE = 15 * 1024 * 1024;
/** xiaoshou 日销量 CSV 约 60MB */
const MAX_FILE_BYTES_SALES = 70 * 1024 * 1024;
const MAX_ROWS = 5000;

/** 高于通用 5000 行。FOB / 库存宽表约 1–3 万行；sales 计日销量宽表的 SKU 行，导入按 25 行分片，文件仍限制 70MB。 */
const MAX_ROWS_BY_IMPORT_TYPE: Record<string, number> = {
  inventory: 25_000,
  inventory_query: 50_000,
  transfer_detail: 50_000,
  procurement_ops: 50_000,
  sales: 200_000,
  sales_daily: 50_000,
  'cs-reply': 20_000,
  'procurement-bulk_stock_request': 20_000,
  'procurement-purchase_follow_up': 20_000,
};

const LARGE_IMPORT_TYPES = new Set(Object.keys(MAX_ROWS_BY_IMPORT_TYPE));

const ALLOWED_EXTENSIONS = ['.csv', '.xlsx', '.xls'];

export function getMaxRows(importType?: string): number {
  if (importType && importType in MAX_ROWS_BY_IMPORT_TYPE) {
    return MAX_ROWS_BY_IMPORT_TYPE[importType];
  }
  return MAX_ROWS;
}

export function assertUploadFile(file: File, importType?: string): void {
  const name = file.name.toLowerCase();
  if (!ALLOWED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    throw new Error(`Unsupported file type. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}`);
  }
  let maxBytes = MAX_FILE_BYTES;
  if (importType === 'sales') {
    maxBytes = MAX_FILE_BYTES_SALES;
  } else if (importType === 'cs-reply') {
    maxBytes = MAX_FILE_BYTES_LARGE;
  } else if (importType && LARGE_IMPORT_TYPES.has(importType)) {
    maxBytes = MAX_FILE_BYTES_LARGE;
  }
  if (file.size > maxBytes) {
    throw new Error(`File too large. Maximum size is ${maxBytes / 1024 / 1024}MB`);
  }
}

export function assertRowCount(rows: unknown[] | number, importType?: string): void {
  const count = typeof rows === 'number' ? rows : rows.length;
  const max = getMaxRows(importType);
  if (count > max) {
    throw new Error(`Too many rows. Maximum is ${max}`);
  }
}

export { MAX_FILE_BYTES, MAX_FILE_BYTES_LARGE, MAX_ROWS, MAX_ROWS_BY_IMPORT_TYPE };
