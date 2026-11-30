import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  skus,
  transferDetailDailySnapshots,
  transferDetailSnapshotRuns,
} from '@scm/db';
import type { ProjectGroupScope } from './data-scope.js';
import { skuCategoryInProjectGroupScope, skuCategoryMatchesCategoryKeys } from './data-scope.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { isTransferShelved, resolveTransferDetailColumns } from './stock-position.js';
import { normalizeInventoryQueryPayload } from './inventory-query-snapshot.js';

const DOC_NO_FIELD_ALIASES = ['调拨明细单号', '单据编号', '调拨单号', '明细单号'] as const;

/** 兼容 jsonb 双重编码（与库存查询快照同一套归一化）。 */
export function normalizeTransferDetailPayload(raw: unknown): Record<string, string> {
  return normalizeInventoryQueryPayload(raw);
}

/** SKU 或调拨单据号（payload）模糊匹配 */
export function transferDetailRowMatchesQuery(
  row: { skuCode: string; payload: Record<string, string> },
  qRaw: string,
  columns: string[] = [],
): boolean {
  const q = qRaw.trim().toLowerCase();
  if (!q) return true;
  if (row.skuCode.toLowerCase().includes(q)) return true;

  const payload = normalizeTransferDetailPayload(row.payload);
  let preferredDocCol: string | null = null;
  const fieldNames = columns.length ? columns : Object.keys(payload);
  try {
    preferredDocCol = resolveTransferDetailColumns(fieldNames).docNo;
  } catch {
    preferredDocCol = null;
  }

  const keys = [
    ...(preferredDocCol ? [preferredDocCol] : []),
    ...DOC_NO_FIELD_ALIASES.filter((alias) => alias !== preferredDocCol),
  ];
  for (const key of keys) {
    const val = (payload[key] ?? '').trim().toLowerCase();
    if (val && val.includes(q)) return true;
  }
  return false;
}

export type TransferDetailSnapshotItem = {
  skuCode: string;
  skuId: string | null;
  payload: Record<string, string>;
};

export async function publishTransferDetailSnapshot(input: {
  items: TransferDetailSnapshotItem[];
  imported: number;
  snapshotDate?: string;
  syncedAt?: Date;
  source?: string;
  columns?: string[];
}): Promise<{ runId: string; snapshotDate: string; rowCount: number }> {
  const items = input.items.filter((item) => item.skuCode.trim());
  if (input.imported <= 0 || items.length <= 0) {
    throw new Error('调拨明细同步没有可归档数据，本次不发布每日快照。');
  }

  const syncedAt = input.syncedAt ?? new Date();
  const snapshotDate = input.snapshotDate ?? getShanghaiBusinessDate(syncedAt);
  const columns =
    input.columns?.length
      ? input.columns
      : Array.from(
          items.reduce((set, item) => {
            for (const key of Object.keys(item.payload)) set.add(key);
            return set;
          }, new Set<string>()),
        );

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${'transfer-detail-snapshot:' + snapshotDate}))`,
    );

    await tx
      .update(transferDetailSnapshotRuns)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(transferDetailSnapshotRuns.snapshotDate, snapshotDate),
          eq(transferDetailSnapshotRuns.status, 'published'),
        ),
      );

    const [run] = await tx
      .insert(transferDetailSnapshotRuns)
      .values({
        snapshotDate,
        syncedAt,
        source: input.source ?? 'feishu-bitable',
        status: 'published',
        rowCount: items.length,
        columns,
      })
      .returning({ id: transferDetailSnapshotRuns.id });

    if (!run) throw new Error('创建调拨明细每日快照批次失败。');

    await tx
      .delete(transferDetailDailySnapshots)
      .where(eq(transferDetailDailySnapshots.snapshotDate, snapshotDate));

    const chunkSize = 500;
    for (let offset = 0; offset < items.length; offset += chunkSize) {
      const chunk = items.slice(offset, offset + chunkSize);
      await tx.insert(transferDetailDailySnapshots).values(
        chunk.map((item) => ({
          runId: run.id,
          snapshotDate,
          skuId: item.skuId,
          skuCode: item.skuCode,
          payload: normalizeTransferDetailPayload(item.payload),
        })),
      );
    }

    return { runId: run.id, snapshotDate, rowCount: items.length };
  });
}

export async function listPublishedTransferDetailRows(snapshotDate: string): Promise<{
  columns: string[];
  /** 实际使用的快照日；可能早于请求日（当日未拉取时回退最近已发布） */
  snapshotDate: string;
  rows: Array<{ skuCode: string; skuId: string | null; payload: Record<string, string> }>;
} | null> {
  const [exact] = await db
    .select({
      id: transferDetailSnapshotRuns.id,
      columns: transferDetailSnapshotRuns.columns,
      snapshotDate: transferDetailSnapshotRuns.snapshotDate,
    })
    .from(transferDetailSnapshotRuns)
    .where(
      and(
        eq(transferDetailSnapshotRuns.snapshotDate, snapshotDate),
        eq(transferDetailSnapshotRuns.status, 'published'),
      ),
    )
    .orderBy(desc(transferDetailSnapshotRuns.syncedAt))
    .limit(1);

  let run = exact;
  if (!run) {
    const [fallback] = await db
      .select({
        id: transferDetailSnapshotRuns.id,
        columns: transferDetailSnapshotRuns.columns,
        snapshotDate: transferDetailSnapshotRuns.snapshotDate,
      })
      .from(transferDetailSnapshotRuns)
      .where(
        and(
          eq(transferDetailSnapshotRuns.status, 'published'),
          sql`${transferDetailSnapshotRuns.snapshotDate} <= ${snapshotDate}`,
        ),
      )
      .orderBy(desc(transferDetailSnapshotRuns.snapshotDate), desc(transferDetailSnapshotRuns.syncedAt))
      .limit(1);
    run = fallback;
  }

  if (!run) return null;

  const rows = await db
    .select({
      skuCode: transferDetailDailySnapshots.skuCode,
      skuId: transferDetailDailySnapshots.skuId,
      payload: transferDetailDailySnapshots.payload,
    })
    .from(transferDetailDailySnapshots)
    .where(eq(transferDetailDailySnapshots.runId, run.id))
    .orderBy(asc(transferDetailDailySnapshots.skuCode));

  return {
    columns: (run.columns as string[] | null) ?? [],
    snapshotDate: run.snapshotDate,
    rows: rows.map((row) => ({
      skuCode: row.skuCode,
      skuId: row.skuId,
      payload: normalizeTransferDetailPayload(row.payload),
    })),
  };
}

export async function listTransferDetailSnapshotDates(limit = 60): Promise<
  Array<{ snapshotDate: string; status: string; rowCount: number }>
> {
  return db
    .select({
      snapshotDate: transferDetailSnapshotRuns.snapshotDate,
      status: transferDetailSnapshotRuns.status,
      rowCount: transferDetailSnapshotRuns.rowCount,
    })
    .from(transferDetailSnapshotRuns)
    .where(eq(transferDetailSnapshotRuns.status, 'published'))
    .orderBy(desc(transferDetailSnapshotRuns.snapshotDate))
    .limit(limit);
}

function transportStatusFromPayload(
  payload: Record<string, string>,
  columns: string[],
): string {
  try {
    const colMap = resolveTransferDetailColumns(
      columns.length ? columns : Object.keys(payload),
    );
    if (colMap.transportStatus) {
      return (payload[colMap.transportStatus] ?? '').trim();
    }
  } catch {
    /* columns may be incomplete in UI listing */
  }
  return (payload['运输状态'] ?? payload['调拨状态'] ?? payload['状态'] ?? '').trim();
}

export async function listTransferDetailSnapshotPage(params: {
  snapshotDate?: string;
  q?: string;
  /** open = 未上架（默认）；shelved = 仅已上架；all = 全部 */
  shelfFilter?: 'open' | 'shelved' | 'all';
  page?: number;
  pageSize?: number;
  projectGroupScope?: ProjectGroupScope;
  categoryKeys?: string[];
}): Promise<{
  snapshotDate: string | null;
  columns: string[];
  items: Array<{
    skuCode: string;
    skuId: string | null;
    payload: Record<string, string>;
    transportStatus: string;
    shelved: boolean;
  }>;
  total: number;
  page: number;
  pageSize: number;
  summary: { openQtyRows: number; shelvedQtyRows: number };
}> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, params.pageSize ?? 50));
  const shelfFilter = params.shelfFilter ?? 'open';

  let snapshotDate = params.snapshotDate?.trim() || null;
  if (!snapshotDate) {
    const [latest] = await listTransferDetailSnapshotDates(1);
    snapshotDate = latest?.snapshotDate ?? null;
  }
  if (!snapshotDate) {
    return {
      snapshotDate: null,
      columns: [],
      items: [],
      total: 0,
      page,
      pageSize,
      summary: { openQtyRows: 0, shelvedQtyRows: 0 },
    };
  }

  const published = await listPublishedTransferDetailRows(snapshotDate);
  if (!published) {
    return {
      snapshotDate,
      columns: [],
      items: [],
      total: 0,
      page,
      pageSize,
      summary: { openQtyRows: 0, shelvedQtyRows: 0 },
    };
  }

  const q = params.q?.trim().toLowerCase() ?? '';
  const scope = params.projectGroupScope ?? { mode: 'all' as const };
  const categoryKeys = params.categoryKeys?.length ? params.categoryKeys : undefined;
  const skuIds = [
    ...new Set(published.rows.map((r) => r.skuId).filter((id): id is string => Boolean(id))),
  ];
  const categoryBySkuId = new Map<string, string | null>();
  const needsCategoryLookup =
    scope.mode === 'restricted' || Boolean(categoryKeys?.length);
  if (needsCategoryLookup && skuIds.length > 0) {
    const skuRows = await db
      .select({ id: skus.id, category: skus.category })
      .from(skus)
      .where(inArray(skus.id, skuIds));
    for (const row of skuRows) categoryBySkuId.set(row.id, row.category);
  }

  let openQtyRows = 0;
  let shelvedQtyRows = 0;
  const enriched = published.rows
    .filter((row) => transferDetailRowMatchesQuery(row, q, published.columns))
    .filter((row) => {
      if (scope.mode !== 'all') {
        if (!row.skuId) return false;
        if (!skuCategoryInProjectGroupScope(categoryBySkuId.get(row.skuId), scope)) return false;
      }
      if (categoryKeys?.length) {
        if (!row.skuId) return false;
        if (!skuCategoryMatchesCategoryKeys(categoryBySkuId.get(row.skuId), categoryKeys)) {
          return false;
        }
      }
      return true;
    })
    .map((row) => {
      const transportStatus = transportStatusFromPayload(row.payload, published.columns);
      const shelved = isTransferShelved(transportStatus);
      if (shelved) shelvedQtyRows += 1;
      else openQtyRows += 1;
      return {
        skuCode: row.skuCode,
        skuId: row.skuId,
        payload: row.payload,
        transportStatus,
        shelved,
      };
    })
    .filter((row) => {
      if (shelfFilter === 'all') return true;
      if (shelfFilter === 'shelved') return row.shelved;
      return !row.shelved;
    });

  const offset = (page - 1) * pageSize;
  return {
    snapshotDate,
    columns: published.columns,
    items: enriched.slice(offset, offset + pageSize),
    total: enriched.length,
    page,
    pageSize,
    summary: { openQtyRows, shelvedQtyRows },
  };
}
