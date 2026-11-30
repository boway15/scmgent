import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, inventoryDataIssues, skus } from '@scm/db';
import { skuProjectGroupCondition, type ProjectGroupScope } from './data-scope.js';
import { chunkRowsForInsert } from './inventory-health-store.js';
import {
  planDataIssueUpsert,
  withoutPreservedFingerprints,
  type DataIssueCandidate,
  type ExistingDataIssue,
} from './inventory-data-issues.js';

export async function loadExistingDataIssues(
  detectedFingerprints: string[],
): Promise<ExistingDataIssue[]> {
  const openRows = await db
    .select({
      id: inventoryDataIssues.id,
      fingerprint: inventoryDataIssues.fingerprint,
      status: inventoryDataIssues.status,
    })
    .from(inventoryDataIssues)
    .where(inArray(inventoryDataIssues.status, ['open', 'in_progress']));

  if (!detectedFingerprints.length) return openRows;

  const dismissedRows = await db
    .select({
      id: inventoryDataIssues.id,
      fingerprint: inventoryDataIssues.fingerprint,
      status: inventoryDataIssues.status,
    })
    .from(inventoryDataIssues)
    .where(
      and(
        eq(inventoryDataIssues.status, 'dismissed'),
        inArray(inventoryDataIssues.fingerprint, detectedFingerprints),
      ),
    );

  return [...openRows, ...dismissedRows];
}

export async function applyDataIssueUpsert(
  detected: DataIssueCandidate[],
  options?: { preserveFingerprintPrefixes?: string[] },
): Promise<{
  inserted: number;
  refreshed: number;
  autoResolved: number;
}> {
  const existing = await loadExistingDataIssues(detected.map((row) => row.fingerprint));
  const plan = planDataIssueUpsert({ existing, detected });
  const autoResolve = withoutPreservedFingerprints(
    plan.autoResolve,
    existing,
    options?.preserveFingerprintPrefixes ?? [],
  );
  const now = new Date();

  if (plan.insert.length) {
    const values = plan.insert.map((row) => ({
      fingerprint: row.fingerprint,
      skuId: row.skuId,
      warehouseCode: row.warehouseCode,
      issueType: row.issueType,
      impactModule: row.impactModule,
      example: row.example,
      qty: row.qty,
      lastSeenAt: now,
      updatedAt: now,
    }));
    for (const chunk of chunkRowsForInsert(values, 200)) {
      await db.insert(inventoryDataIssues).values(chunk);
    }
  }

  for (const row of plan.refresh) {
    await db
      .update(inventoryDataIssues)
      .set({
        example: row.candidate.example,
        qty: row.candidate.qty,
        impactModule: row.candidate.impactModule,
        lastSeenAt: now,
        updatedAt: now,
      })
      .where(eq(inventoryDataIssues.id, row.id));
  }

  if (autoResolve.length) {
    await db
      .update(inventoryDataIssues)
      .set({
        status: 'resolved',
        resolutionNote: 'scan_cleared',
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        inArray(
          inventoryDataIssues.id,
          autoResolve.map((row) => row.id),
        ),
      );
  }

  return {
    inserted: plan.insert.length,
    refreshed: plan.refresh.length,
    autoResolved: autoResolve.length,
  };
}

export async function countOpenDataIssues(scope?: ProjectGroupScope): Promise<number> {
  const open = inArray(inventoryDataIssues.status, ['open', 'in_progress']);
  const scopeCond = scope ? skuProjectGroupCondition(scope) : undefined;
  if (!scopeCond) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(inventoryDataIssues)
      .where(open);
    return Number(row?.count ?? 0);
  }
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(inventoryDataIssues)
    .innerJoin(skus, eq(skus.id, inventoryDataIssues.skuId))
    .where(and(open, scopeCond));
  return Number(row?.count ?? 0);
}

export async function countOpenDataIssuesByType(): Promise<Record<string, number>> {
  const rows = await db
    .select({
      issueType: inventoryDataIssues.issueType,
      count: sql<number>`count(*)::int`,
    })
    .from(inventoryDataIssues)
    .where(inArray(inventoryDataIssues.status, ['open', 'in_progress']))
    .groupBy(inventoryDataIssues.issueType);
  const result: Record<string, number> = {
    missing_available_at: 0,
    unallocated_warehouse: 0,
    unassigned_stock: 0,
    unassigned_transit: 0,
    share_sum_mismatch: 0,
    unmapped_warehouse: 0,
    unmapped_station: 0,
    position_source_mismatch: 0,
    stage_source_mismatch: 0,
    position_share_gap: 0,
    stale_source: 0,
    unknown_follow_up_status: 0,
    unknown_warehouse_zone: 0,
  };
  for (const row of rows) {
    result[row.issueType] = Number(row.count ?? 0);
  }
  return result;
}
