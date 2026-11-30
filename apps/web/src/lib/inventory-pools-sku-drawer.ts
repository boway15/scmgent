import type { SupplyLotRow } from '@/lib/api';
import { POOL_DISPLAY_LABEL } from '@/lib/inventory-pool-labels';

export type PoolLotGroup = {
  id: (typeof POOL_ORDER)[number];
  label: (typeof POOL_DISPLAY_LABEL)[keyof typeof POOL_DISPLAY_LABEL];
  lots: SupplyLotRow[];
};

const POOL_ORDER = ['local', 'in_transit', 'overseas'] as const;

export function groupLotsByPool(items: SupplyLotRow[]): PoolLotGroup[] {
  return POOL_ORDER.map((id) => ({
    id,
    label: POOL_DISPLAY_LABEL[id],
    lots: items
      .filter((l) => l.pool === id)
      .sort((a, b) =>
        (a.availableAt ?? '9999').localeCompare(b.availableAt ?? '9999'),
      ),
  }));
}

export function poolGroupQtySum(lots: SupplyLotRow[]): number {
  return lots.reduce((sum, lot) => sum + lot.qty, 0);
}

/** 池内最早非空可售日（按 YYYY-MM-DD 字符串比较）。 */
export function poolGroupEarliestAvailableAt(lots: SupplyLotRow[]): string | null {
  const dates = lots
    .map((l) => l.availableAt)
    .filter((d): d is string => Boolean(d?.trim()));
  if (!dates.length) return null;
  return [...dates].sort((a, b) => a.localeCompare(b))[0] ?? null;
}