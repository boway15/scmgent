import {
  LIST_COLUMN_WIDTH_MAX,
  loadStoredColumnWidths,
  saveStoredColumnWidths,
} from '@/lib/column-width-storage';

export const REORDER_SUGGESTIONS_COLUMN_WIDTHS_KEY =
  'scm.reorder-suggestions.column-widths-v6';

const DEFAULTS: Record<string, number> = {
  skuCode: 140,
  addedDate: 108,
  suggestedQty: 120,
  ebayQty: 72,
  wayfairQty: 80,
  walmartQty: 84,
  overstockQty: 88,
  shopifyQty: 80,
  manomanoQty: 92,
  destWarehouse: 220,
  shipMethod: 88,
  expectedDeliveryDate: 136,
  sampleSealed: 80,
  isFree: 80,
  remark: 160,
  actions: 72,
};

export function defaultReorderSuggestionsColumnWidth(columnId: string): number {
  return DEFAULTS[columnId] ?? 96;
}

export function loadReorderSuggestionsColumnWidths(): Record<string, number> {
  return loadStoredColumnWidths(REORDER_SUGGESTIONS_COLUMN_WIDTHS_KEY, LIST_COLUMN_WIDTH_MAX);
}

export function saveReorderSuggestionsColumnWidths(widths: Record<string, number>): void {
  saveStoredColumnWidths(REORDER_SUGGESTIONS_COLUMN_WIDTHS_KEY, widths);
}
