/**
 * 库存概览决策单元：区域×渠道预警（warehouse 为空）或遗留仓粒度。
 * 同一单元下可能有 stockout / coverage_short / horizon@7/15/30 等多条快照，列表只展示一条。
 */

export type ClassifiedAlertLike = {
  id: string;
  skuId: string;
  skuCode?: string;
  skuName?: string;
  warehouseCode: string | null;
  fulfillmentRegion: string | null;
  platform: string | null;
  action?: string;
  priceReason?: string | null;
  level: string | null;
  bandDays: number | null;
};

const LEVEL_RANK: Record<string, number> = { l3: 0, l2: 1, l1: 2 };

export function alertDecisionUnitKey(row: {
  skuId: string;
  warehouseCode: string | null;
  fulfillmentRegion: string | null;
  platform: string | null;
}): string {
  if (row.warehouseCode) {
    return [row.skuId, row.warehouseCode, '', ''].join('::');
  }
  return [row.skuId, '', (row.fulfillmentRegion ?? '').trim().toUpperCase()].join('::');
}

function urgencyRank(row: ClassifiedAlertLike): [number, number] {
  return [LEVEL_RANK[row.level ?? ''] ?? 3, row.bandDays ?? 9999];
}

function isMoreUrgent(candidate: ClassifiedAlertLike, current: ClassifiedAlertLike): boolean {
  const [cLevel, cDays] = urgencyRank(candidate);
  const [pLevel, pDays] = urgencyRank(current);
  if (cLevel !== pLevel) return cLevel < pLevel;
  return cDays < pDays;
}

/** 每个决策单元保留最紧急的一条（高等级、更短可售天数优先）。 */
export function dedupeClassifiedAlertsByDecisionUnit<T extends ClassifiedAlertLike>(rows: T[]): T[] {
  const byUnit = new Map<string, T>();
  for (const row of rows) {
    const key = alertDecisionUnitKey(row);
    const prev = byUnit.get(key);
    if (!prev || isMoreUrgent(row, prev)) byUnit.set(key, row);
  }
  return [...byUnit.values()];
}
