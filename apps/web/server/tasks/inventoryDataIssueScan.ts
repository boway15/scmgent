import { eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  inventoryRecords,
  inventorySupplyLots,
  skus,
  stockPositionDaily,
} from '@scm/db';
import {
  detectInventoryDataIssues,
  type DataIssueCandidate,
  type DataIssueLot,
  type DataIssueSku,
  type DataIssueWarehouseFact,
} from '../lib/inventory-data-issues.js';
import { exceedsPositionMismatchThreshold } from '../lib/inventory-warehouse-facts.js';
import { loadWarehouseFactRows } from '../lib/inventory-warehouse-facts-build.js';
import { applyDataIssueUpsert } from '../lib/inventory-data-issue-store.js';
import {
  runUnmappedRegionScan,
  UNMAPPED_STATION_FP_PREFIX,
  UNMAPPED_WAREHOUSE_FP_PREFIX,
} from '../lib/region-unmapped-scan.js';
import { buildAllocationBySku } from '../lib/inventory-supply-lot-sync.js';
import { getShanghaiBusinessDate } from '../lib/inventory-daily-snapshot.js';
import type { WarehouseFactBucket } from '../lib/inventory-warehouse-facts.js';

function asIsoDate(value: string | Date | null | undefined): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

/** 2026-11-30 起不再由每日流水线或任务接口调用。表 inventory_data_issues 保留。 */
export async function runInventoryDataIssueScan() {
  const lotRows = await db
    .select({
      skuId: inventorySupplyLots.skuId,
      warehouseCode: inventorySupplyLots.warehouseCode,
      pool: inventorySupplyLots.pool,
      qty: inventorySupplyLots.qty,
      status: inventorySupplyLots.status,
      dateUnknown: inventorySupplyLots.dateUnknown,
      availableAt: inventorySupplyLots.availableAt,
      source: inventorySupplyLots.source,
      sourceId: inventorySupplyLots.sourceId,
    })
    .from(inventorySupplyLots)
    .where(eq(inventorySupplyLots.status, 'open'));

  const lots: DataIssueLot[] = lotRows.map((row) => ({
    skuId: row.skuId,
    warehouseCode: row.warehouseCode,
    pool: row.pool,
    qty: row.qty,
    status: row.status,
    dateUnknown: row.dateUnknown,
    availableAt: asIsoDate(row.availableAt),
    source: row.source,
    sourceId: row.sourceId,
  }));

  const overseasRows = await db.execute(sql`
    SELECT DISTINCT ON (sku_id)
      sku_id AS "skuId",
      qty_available::int AS "qtyAvailable"
    FROM ${inventoryRecords}
    WHERE warehouse = 'OVERSEAS'
    ORDER BY sku_id, recorded_date DESC, created_at DESC
  `);
  const overseas = Array.from(
    overseasRows as unknown as Array<{ skuId: string; qtyAvailable: number }>,
  );

  const factsDate = getShanghaiBusinessDate();
  // Phase 3：不再读 warehouse_stock_facts 表，直接从当日查询/全链快照拆列
  const loadedFacts = await loadWarehouseFactRows({ snapshotDate: factsDate }).catch(() => null);
  const warehouseFacts: DataIssueWarehouseFact[] = (loadedFacts?.facts ?? [])
    .filter((row): row is typeof row & { skuId: string } => Boolean(row.skuId))
    .map((row) => ({
      skuId: row.skuId!,
      skuCode: row.skuCode,
      warehouseCode: row.warehouseCode,
      warehouseRaw: row.warehouseRaw,
      mapped: row.mapped,
      bucket: row.bucket as WarehouseFactBucket,
      qty: row.qty,
      source: row.source as 'inventory_query' | 'full_chain',
      selected: row.selected,
    }));

  const skuIds = [
    ...new Set([
      ...lots.map((row) => row.skuId),
      ...overseas.map((row) => row.skuId),
      ...warehouseFacts.map((row) => row.skuId),
    ]),
  ];
  const skuRows =
    skuIds.length === 0
      ? []
      : await db
          .select({
            skuId: skus.id,
            skuCode: skus.code,
            encodingMeta: skus.encodingMeta,
          })
          .from(skus)
          .where(inArray(skus.id, skuIds));

  const allocationBySku = buildAllocationBySku(skuRows);
  const skuById = new Map(skuRows.map((row) => [row.skuId, row]));
  const detectSkus: DataIssueSku[] = overseas.map((row) => {
    const sku = skuById.get(row.skuId);
    const share = allocationBySku.get(row.skuId)?.share ?? {
      method: 'unallocated' as const,
      shareSum: 0,
      shareSumWarning: false,
      weights: [],
    };
    return {
      skuId: row.skuId,
      skuCode: sku?.skuCode ?? '',
      overseasAvailable: row.qtyAvailable,
      share,
    };
  });

  const stockPositionIssues = await loadStockPositionDataIssues(factsDate);

  // position_share_gap 只作对照、不驱动规划，不再进入待处理队列；已有 open 行由 upsert 自动结案
  const detected = detectInventoryDataIssues({
    lots,
    skus: detectSkus,
    warehouseFacts,
    stockPositionIssues,
  });
  const upsert = await applyDataIssueUpsert(detected, {
    preserveFingerprintPrefixes: [UNMAPPED_STATION_FP_PREFIX, UNMAPPED_WAREHOUSE_FP_PREFIX],
  });
  let stationIssues = 0;
  let warehouseIssues = 0;
  try {
    const region = await runUnmappedRegionScan();
    stationIssues = region.stationIssues;
    warehouseIssues = region.warehouseIssues;
  } catch (err) {
    console.error('[region-unmapped-scan]', err);
  }
  return {
    scannedLots: lots.length,
    scannedSkus: detectSkus.length,
    scannedFacts: warehouseFacts.length,
    detected: detected.length,
    ...upsert,
    stationIssues,
    warehouseIssues,
  };
}

async function loadStockPositionDataIssues(snapshotDate: string): Promise<DataIssueCandidate[]> {
  const rows = await db
    .select({
      skuId: stockPositionDaily.skuId,
      skuCode: stockPositionDaily.skuCode,
      stage: stockPositionDaily.stage,
      locationCode: stockPositionDaily.locationCode,
      qty: stockPositionDaily.qty,
      role: stockPositionDaily.role,
      source: stockPositionDaily.source,
      locationBasis: stockPositionDaily.locationBasis,
    })
    .from(stockPositionDaily)
    .where(eq(stockPositionDaily.snapshotDate, snapshotDate));

  if (!rows.length) return [];

  const issues: DataIssueCandidate[] = [];
  const authByKey = new Map<string, number>();
  const refByKey = new Map<string, number>();

  for (const row of rows) {
    if (!row.skuId || row.qty <= 0) continue;
    if (row.role === 'authority') {
      if (row.stage === 'transit' && row.locationCode === 'UNASSIGNED') {
        issues.push({
          fingerprint: `unassigned_transit:${row.skuId}:UNASSIGNED:${row.source}`,
          skuId: row.skuId,
          warehouseCode: 'UNASSIGNED',
          issueType: 'unassigned_transit',
          impactModule: 'timeline',
          example: `调拨在途 ${row.qty} 未定目的仓`,
          qty: row.qty,
        });
      }
      if (row.stage === 'excluded' && row.locationCode === 'UNKNOWN') {
        issues.push({
          fingerprint: `unknown_warehouse_zone:${row.skuId}:${row.source}`,
          skuId: row.skuId,
          warehouseCode: 'UNKNOWN',
          issueType: 'unknown_warehouse_zone',
          impactModule: 'planning',
          example: `库存查询仓区未知，数量 ${row.qty}`,
          qty: row.qty,
        });
      }
      if (row.stage === 'factory_pending') {
        issues.push({
          fingerprint: `unknown_follow_up_status:${row.skuId}:${row.source}`,
          skuId: row.skuId,
          warehouseCode: 'UNASSIGNED',
          issueType: 'unknown_follow_up_status',
          impactModule: 'timeline',
          example: `跟单状态未入白名单，数量 ${row.qty} 进 factory_pending`,
          qty: row.qty,
        });
      }
      const key = `${row.skuId}\0${row.stage}`;
      authByKey.set(key, (authByKey.get(key) ?? 0) + row.qty);
    } else if (row.role === 'reference') {
      const key = `${row.skuId}\0${row.stage}`;
      refByKey.set(key, (refByKey.get(key) ?? 0) + row.qty);
    }
  }

  for (const [key, authQty] of authByKey) {
    const refQty = refByKey.get(key) ?? 0;
    if (refQty <= 0) continue;
    if (!exceedsPositionMismatchThreshold(authQty, refQty)) continue;
    const [skuId, stage] = key.split('\0');
    issues.push({
      fingerprint: `stage_source_mismatch:${skuId}:${stage}`,
      skuId,
      warehouseCode: 'ALL',
      issueType: 'stage_source_mismatch',
      impactModule: 'planning',
      example: `阶段 ${stage} 权威 ${authQty} vs 对照 ${refQty}`,
      qty: Math.abs(authQty - refQty),
    });
  }

  return issues;
}
