import {
  LIST_COLUMN_WIDTH_MAX,
  loadStoredColumnWidths,
  saveStoredColumnWidths,
} from '@/lib/column-width-storage';

export const SAFETY_STOCK_COLUMN_WIDTHS_KEY = 'scm.safety-stock.column-widths-v3';

const DEFAULTS: Record<string, number> = {
  skuCode: 140,
  skuName: 180,
  warehouse: 88,
  safetyDays: 96,
  note: 280,
  actions: 88,
};

export function defaultSafetyStockColumnWidth(columnId: string): number {
  return DEFAULTS[columnId] ?? 96;
}

export function loadSafetyStockColumnWidths(): Record<string, number> {
  return loadStoredColumnWidths(SAFETY_STOCK_COLUMN_WIDTHS_KEY, LIST_COLUMN_WIDTH_MAX);
}

export function saveSafetyStockColumnWidths(widths: Record<string, number>): void {
  saveStoredColumnWidths(SAFETY_STOCK_COLUMN_WIDTHS_KEY, widths);
}
