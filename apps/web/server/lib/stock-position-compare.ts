import { and, eq, sql } from 'drizzle-orm';
import { db, skus, stockPositionCompareDaily } from '@scm/db';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { loadLatestAuthorityStockPositions } from './stock-position-build.js';
import { stockPositionsToWarehouseBuckets } from './stock-position.js';
import { loadLatestRawSnapshotsBySkuIds } from './inventory-snapshot.js';
import { effectiveQtyWithProductionFallback } from './inventory-position.js';
import { exceedsPositionMismatchThreshold } from './inventory-warehouse-facts.js';

export type StockPositionCompareDiffReason =
  | 'stale_row_fixed'
  | 'share_vs_actual'
  | 'transit_source'
  | 'factory_qty_rule'
  | 'other';

export type StockPositionCompareResult = {
  snapshotDate: string;
  rowCount: number;
  withinTolerance: number;
  lightChanged: number;
};

function classifyDiff(params: {
  oldEff: number;
  newEff: number;
  oldTransit: number;
  newTransit: number;
  oldProd: number;
  newProd: number;
}): StockPositionCompareDiffReason {
  if (params.oldEff === params.newEff) return 'other';
  if (params.oldProd !== params.newProd && params.oldTransit === params.newTransit) {
    return 'factory_qty_rule';
  }
  if (params.oldTransit !== params.newTransit) return 'transit_source';
  if (params.oldEff > params.newEff) return 'stale_row_fixed';
  return 'share_vs_actual';
}

/** Phase 2：新旧口径影子对比（网络有效供给） */
export async function runStockPositionCompare(
  snapshotDateArg?: string,
): Promise<StockPositionCompareResult> {
  const snapshotDate = snapshotDateArg ?? getShanghaiBusinessDate();
  const authority = await loadLatestAuthorityStockPositions(snapshotDate);
  if (!authority.snapshotDate || !authority.rows.length) {
    return { snapshotDate, rowCount: 0, withinTolerance: 0, lightChanged: 0 };
  }

  const buckets = stockPositionsToWarehouseBuckets(
    authority.rows.map((row) => ({
      stage: row.stage as any,
      locationCode: row.locationCode,
      qty: row.qty,
      role: 'authority' as const,
    })),
  );

  const skuIds = [
    ...new Set(authority.rows.map((r) => r.skuId).filter((id): id is string => Boolean(id))),
  ];
  const skuCodeById = new Map(
    (
      await db
        .select({ id: skus.id, code: skus.code })
        .from(skus)
        .where(sql`${skus.id} IN (${sql.join(skuIds.map((id) => sql`${id}::uuid`), sql`, `)})`)
    ).map((row) => [row.id, row.code]),
  );

  const oldSnapshots = await loadLatestRawSnapshotsBySkuIds(skuIds);

  const compareRows: Array<{
    snapshotDate: string;
    skuId: string;
    skuCode: string;
    warehouseCode: string;
    oldEffectiveQty: number;
    newEffectiveQty: number;
    oldSuggestedQty: number;
    newSuggestedQty: number;
    oldHealth: string | null;
    newHealth: string | null;
    diffReason: StockPositionCompareDiffReason;
    metrics: Record<string, unknown>;
  }> = [];

  let withinTolerance = 0;
  let lightChanged = 0;

  for (const skuId of skuIds) {
    const skuCode = skuCodeById.get(skuId) ?? '';
    let oldAvailable = 0;
    let oldTransit = 0;
    let oldProd = 0;
    for (const [key, snap] of oldSnapshots) {
      if (!key.startsWith(`${skuId}::`)) continue;
      const wh = key.slice(skuId.length + 2);
      if (wh === 'IN-PRODUCTION') oldProd += snap.qtyInProduction;
      else {
        oldAvailable += snap.qtyAvailable;
        oldTransit += snap.qtyInTransit;
      }
    }
    const oldEff = effectiveQtyWithProductionFallback(
      [{ effectiveQty: oldAvailable + oldTransit, qtyInProduction: 0 }],
      oldProd,
    );

    let newAvailable = 0;
    let newTransit = 0;
    let newProd = 0;
    for (const [wh, snap] of buckets) {
      // 只汇总本 SKU：buckets 是全量，需按 sku 重建
      void wh;
      void snap;
    }
    // 按 sku 重建 buckets
    const skuBuckets = stockPositionsToWarehouseBuckets(
      authority.rows
        .filter((r) => r.skuId === skuId)
        .map((row) => ({
          stage: row.stage as any,
          locationCode: row.locationCode,
          qty: row.qty,
          role: 'authority' as const,
        })),
    );
    for (const [wh, snap] of skuBuckets) {
      if (wh === 'IN-PRODUCTION') newProd += snap.qtyInProduction;
      else {
        newAvailable += snap.qtyAvailable;
        newTransit += snap.qtyInTransit;
      }
    }
    const newEff = effectiveQtyWithProductionFallback(
      [{ effectiveQty: newAvailable + newTransit, qtyInProduction: 0 }],
      newProd,
    );

    const within = !exceedsPositionMismatchThreshold(oldEff, newEff);
    if (within) withinTolerance += 1;

    const reason = classifyDiff({
      oldEff,
      newEff,
      oldTransit,
      newTransit,
      oldProd,
      newProd,
    });

    compareRows.push({
      snapshotDate,
      skuId,
      skuCode,
      warehouseCode: 'ALL',
      oldEffectiveQty: oldEff,
      newEffectiveQty: newEff,
      oldSuggestedQty: 0,
      newSuggestedQty: 0,
      oldHealth: null,
      newHealth: null,
      diffReason: oldEff === newEff ? 'other' : reason,
      metrics: {
        oldAvailable,
        oldTransit,
        oldProd,
        newAvailable,
        newTransit,
        newProd,
      },
    });
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(stockPositionCompareDaily)
      .where(eq(stockPositionCompareDaily.snapshotDate, snapshotDate));
    const chunkSize = 500;
    for (let i = 0; i < compareRows.length; i += chunkSize) {
      const chunk = compareRows.slice(i, i + chunkSize);
      if (!chunk.length) continue;
      await tx.insert(stockPositionCompareDaily).values(chunk);
    }
  });

  void and;
  void lightChanged;

  return {
    snapshotDate,
    rowCount: compareRows.length,
    withinTolerance,
    lightChanged: compareRows.filter((r) => r.oldHealth && r.newHealth && r.oldHealth !== r.newHealth)
      .length,
  };
}
