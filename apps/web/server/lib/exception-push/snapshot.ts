import { and, asc, desc, eq, ilike, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import {
  db,
  exceptionOrderSnapshots,
  exceptionPushSettings,
  exceptionSourceSyncStates,
  type SourceFieldMeta,
} from '@scm/db';
import { listAllRecords, listBitableFields } from '../../integrations/feishu-bitable.js';
import { buildProcessingRemarkIndex, buildStockIndex, enrichExceptionRow } from './enrich.js';
import {
  DERIVED_FILTER_FIELDS,
  EXCEPTION_PUSH_SOURCES,
  EXCEPTION_SOURCE_ORDER,
  exceptionSourceListOptions,
  PROCESSING_LEDGER_TABLE_ID,
  SENSITIVE_CARD_FIELDS,
  type ExceptionSourceKey,
} from './sources.js';

function textOrNull(v: unknown, maxLen = 150): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function numericStrOrNull(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).replace(/,/g, '').replace(/%$/, '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? String(n) : null;
}

function orderKeyFromRow(sourceKey: ExceptionSourceKey, row: Record<string, unknown>): string {
  const meta = EXCEPTION_PUSH_SOURCES[sourceKey];
  const primary = meta?.orderKeyField ?? '订单号';
  const a = String(row[primary] ?? '').trim();
  if (a) return a;
  const b = String(row['订单号'] ?? '').trim();
  if (b) return b;
  const c = String(row['包裹号'] ?? '').trim();
  if (c) return c;
  return String(row._record_id ?? '');
}

export function inferFieldSchema(
  rows: Record<string, unknown>[],
  bitableFieldNames: string[] = [],
): SourceFieldMeta[] {
  const valueCounts = new Map<string, Map<string, number>>();
  const numericHits = new Map<string, { total: number; num: number; bool: number }>();

  // 先登记飞书原表字段（即使当前快照行全为空，也要出现在可选字段中，如「异常原因」）
  for (const name of bitableFieldNames) {
    if (!name || name.startsWith('_') || SENSITIVE_CARD_FIELDS.has(name)) continue;
    if (!valueCounts.has(name)) valueCounts.set(name, new Map());
    if (!numericHits.has(name)) numericHits.set(name, { total: 0, num: 0, bool: 0 });
  }

  for (const row of rows) {
    for (const [k, raw] of Object.entries(row)) {
      if (k.startsWith('_') || SENSITIVE_CARD_FIELDS.has(k)) continue;
      const s = raw == null ? '' : String(raw).trim();
      if (!valueCounts.has(k)) valueCounts.set(k, new Map());
      if (!numericHits.has(k)) numericHits.set(k, { total: 0, num: 0, bool: 0 });
      if (!s) continue;

      const stats = numericHits.get(k)!;
      stats.total += 1;
      const lower = s.toLowerCase();
      if (lower === 'true' || lower === 'false' || s === '是' || s === '否') {
        stats.bool += 1;
      }
      const cleaned = s.replace(/,/g, '').replace(/%$/, '');
      if (cleaned !== '' && Number.isFinite(Number(cleaned))) {
        stats.num += 1;
      }

      if (s.length <= 60) {
        const m = valueCounts.get(k)!;
        m.set(s, (m.get(s) ?? 0) + 1);
      }
    }
  }

  const buildMeta = (name: string): SourceFieldMeta => {
    const counts = valueCounts.get(name) ?? new Map<string, number>();
    const stats = numericHits.get(name) ?? { total: 0, num: 0, bool: 0 };
    let kind: 'text' | 'number' | 'bool' = 'text';
    if (stats.total > 0 && stats.bool / stats.total >= 0.9) {
      kind = 'bool';
    } else if (stats.total > 0 && stats.num / stats.total >= 0.85 && counts.size > 2) {
      kind = 'number';
    }
    const sampleValues = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([val]) => val);
    return { name, kind, sampleValues };
  };

  // 列顺序优先对齐飞书表字段顺序；快照多出的键（历史残留）追加在后
  const orderedNames: string[] = [];
  for (const name of bitableFieldNames) {
    if (!valueCounts.has(name)) continue;
    orderedNames.push(name);
  }
  for (const name of valueCounts.keys()) {
    if (!orderedNames.includes(name)) orderedNames.push(name);
  }
  return orderedNames.map(buildMeta);
}

export async function syncExceptionOrderSnapshots(options?: {
  sourceKeys?: ExceptionSourceKey[];
}) {
  const [settings] = await db.select().from(exceptionPushSettings).limit(1);
  if (!settings) throw new Error('exception_push_settings missing');

  const keys: ExceptionSourceKey[] = options?.sourceKeys?.length
    ? options.sourceKeys.filter((k): k is ExceptionSourceKey => k in EXCEPTION_PUSH_SOURCES)
    : [...EXCEPTION_SOURCE_ORDER];

  const selfClearAccounts = Array.isArray(settings.selfClearAccounts)
    ? (settings.selfClearAccounts as string[])
    : [];

  let stockIndex: Map<string, Map<string, Map<string, number>>> | undefined;
  if (keys.includes('new_package')) {
    try {
      const inv = await listAllRecords(settings.baseAppToken, 'tbl4mLG9Xv6lN2UY', undefined, {
        displayFormulaRef: true,
        maxRows: 50_000,
      });
      stockIndex = buildStockIndex(inv);
    } catch (err) {
      console.warn('[exception-push-snapshot] inventory index skipped:', err);
    }
  }

  /** 跨表 Lookup「查询备注」回填：读处理情况台账（备注说明） */
  let processingRemarksByOrder: Map<string, string> | undefined;
  try {
    const ledger = await listAllRecords(settings.baseAppToken, PROCESSING_LEDGER_TABLE_ID, undefined, {
      displayFormulaRef: true,
      maxRows: 50_000,
    });
    processingRemarksByOrder = buildProcessingRemarkIndex(ledger);
    console.log(
      `[exception-push-snapshot] processing ledger remarks indexed: ${processingRemarksByOrder.size}`,
    );
  } catch (err) {
    console.warn('[exception-push-snapshot] processing ledger skipped:', err);
  }

  const results: Array<{
    sourceKey: ExceptionSourceKey;
    label: string;
    rowCount: number;
    pendingCount: number;
    status: 'success' | 'failed';
    error?: string;
  }> = [];

  for (const sourceKey of keys) {
    const meta = EXCEPTION_PUSH_SOURCES[sourceKey];
    const now = new Date();
    try {
      const records = await listAllRecords(
        settings.baseAppToken,
        meta.tableId,
        undefined,
        exceptionSourceListOptions(meta.viewId),
      );

      const enrichedRows = records.map((rec) => ({
        recordId: rec.record_id,
        row: enrichExceptionRow(rec.record_id, rec.fields, {
          appToken: settings.baseAppToken,
          tableId: meta.tableId,
          selfClearAccounts,
          stockBySkuRegion: sourceKey === 'new_package' ? stockIndex : undefined,
          processingRemarksByOrder,
        }),
      }));

      const recordIds: string[] = [];
      let pendingCount = 0;

      const batchSize = 150;
      for (let i = 0; i < enrichedRows.length; i += batchSize) {
        const chunk = enrichedRows.slice(i, i + batchSize);
        const values = chunk.map(({ recordId, row }) => {
          recordIds.push(recordId);
          const processingStatus = textOrNull(row._processing_status, 50) ?? '待处理';
          if (processingStatus !== '已完成') pendingCount += 1;

          // 剔除敏感字段后再落库，避免快照存买家隐私
          const safeRaw: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(row)) {
            if (SENSITIVE_CARD_FIELDS.has(k)) continue;
            safeRaw[k] = v;
          }

          return {
            sourceTableKey: sourceKey,
            sourceTableId: meta.tableId,
            recordId,
            orderKey: orderKeyFromRow(sourceKey, row),
            processingStatus,
            platform: textOrNull(row['平台'], 100),
            site: textOrNull(row['站点'] ?? row['站点区域'], 100),
            country: textOrNull(row['国家'], 100),
            warehouse: textOrNull(row['仓库'] ?? row['配送仓'], 150),
            team: textOrNull(row['二级团队'], 150),
            sku: textOrNull(row['SKU'], 150),
            reason: textOrNull(row['异常原因'] ?? row['失败原因'] ?? row['包裹状态'], 500),
            account: textOrNull(row['账号'], 150),
            orderCreatedAt: textOrNull(
              row['下单时间'] ?? row['创建时间'] ?? row['同步时间'] ?? row['推送时间'],
              80,
            ),
            grossMargin: numericStrOrNull(row['毛利']),
            qty: numericStrOrNull(row['数量']),
            rowUrl: textOrNull(row._row_url, 500),
            rawFields: safeRaw,
            syncedAt: now,
          };
        });

        await db
          .insert(exceptionOrderSnapshots)
          .values(values)
          .onConflictDoUpdate({
            target: [exceptionOrderSnapshots.sourceTableKey, exceptionOrderSnapshots.recordId],
            set: {
              orderKey: sql`excluded.order_key`,
              processingStatus: sql`excluded.processing_status`,
              platform: sql`excluded.platform`,
              site: sql`excluded.site`,
              country: sql`excluded.country`,
              warehouse: sql`excluded.warehouse`,
              team: sql`excluded.team`,
              sku: sql`excluded.sku`,
              reason: sql`excluded.reason`,
              account: sql`excluded.account`,
              orderCreatedAt: sql`excluded.order_created_at`,
              grossMargin: sql`excluded.gross_margin`,
              qty: sql`excluded.qty`,
              rowUrl: sql`excluded.row_url`,
              rawFields: sql`excluded.raw_fields`,
              syncedAt: sql`excluded.synced_at`,
            },
          });
      }

      // 清理飞书原表已移除的旧行
      if (recordIds.length > 0) {
        await db
          .delete(exceptionOrderSnapshots)
          .where(
            and(
              eq(exceptionOrderSnapshots.sourceTableKey, sourceKey),
              notInArray(exceptionOrderSnapshots.recordId, recordIds),
            ),
          );
      } else {
        await db
          .delete(exceptionOrderSnapshots)
          .where(eq(exceptionOrderSnapshots.sourceTableKey, sourceKey));
      }

      let bitableFieldNames: string[] = [];
      try {
        const bitableFields = await listBitableFields(settings.baseAppToken, meta.tableId);
        bitableFieldNames = bitableFields.map((f) => f.field_name).filter(Boolean);
      } catch (err) {
        console.warn(`[exception-push-snapshot] list fields ${meta.tableId} skipped:`, err);
      }
      const fieldSchema = inferFieldSchema(
        enrichedRows.map((x) => x.row),
        bitableFieldNames,
      );

      await db
        .insert(exceptionSourceSyncStates)
        .values({
          sourceTableKey: sourceKey,
          sourceTableId: meta.tableId,
          sourceLabel: meta.label,
          rowCount: enrichedRows.length,
          pendingCount,
          fieldSchema,
          lastSyncedAt: now,
          lastStatus: 'success',
          lastError: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: exceptionSourceSyncStates.sourceTableKey,
          set: {
            sourceTableId: meta.tableId,
            sourceLabel: meta.label,
            rowCount: enrichedRows.length,
            pendingCount,
            fieldSchema,
            lastSyncedAt: now,
            lastStatus: 'success',
            lastError: null,
            updatedAt: now,
          },
        });

      results.push({
        sourceKey,
        label: meta.label,
        rowCount: enrichedRows.length,
        pendingCount,
        status: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await db
        .insert(exceptionSourceSyncStates)
        .values({
          sourceTableKey: sourceKey,
          sourceTableId: meta.tableId,
          sourceLabel: meta.label,
          lastStatus: 'failed',
          lastError: msg,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: exceptionSourceSyncStates.sourceTableKey,
          set: {
            lastStatus: 'failed',
            lastError: msg,
            updatedAt: now,
          },
        });
      results.push({
        sourceKey,
        label: meta.label,
        rowCount: 0,
        pendingCount: 0,
        status: 'failed',
        error: msg,
      });
    }
  }

  return {
    syncedAt: new Date().toISOString(),
    results,
    totalRows: results.reduce((s, r) => s + r.rowCount, 0),
    totalPending: results.reduce((s, r) => s + r.pendingCount, 0),
  };
}

export async function listExceptionSourceMeta() {
  const states = await db.select().from(exceptionSourceSyncStates);
  const byKey = new Map(states.map((s) => [s.sourceTableKey, s]));

  return EXCEPTION_SOURCE_ORDER.map((key) => {
    const def = EXCEPTION_PUSH_SOURCES[key];
    const state = byKey.get(key);
    const derived = DERIVED_FILTER_FIELDS.filter(
      (f) => !f.sources || f.sources.includes(key),
    ).map((f) => ({
      name: f.name,
      label: f.label,
      kind: f.kind,
      sampleValues: f.sampleValues,
      isDerived: true,
    }));

    const nativeFields = (state?.fieldSchema ?? []).map((f) => ({
      ...f,
      label: f.label ?? f.name,
      isDerived: false,
    }));

    return {
      key,
      tableId: def.tableId,
      viewId: def.viewId,
      viewName: def.viewName,
      label: def.label,
      shortLabel: def.shortLabel,
      description: def.description,
      orderKeyField: def.orderKeyField,
      rowCount: state?.rowCount ?? 0,
      pendingCount: state?.pendingCount ?? 0,
      lastSyncedAt: state?.lastSyncedAt?.toISOString() ?? null,
      lastStatus: state?.lastStatus ?? 'idle',
      lastError: state?.lastError ?? null,
      fields: [...derived, ...nativeFields],
    };
  });
}

export async function queryExceptionOrderSnapshots(params: {
  sourceKeys?: string[];
  statusMode?: 'pending' | 'all' | string;
  platform?: string;
  site?: string;
  country?: string;
  warehouse?: string;
  team?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}) {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, params.pageSize ?? 30));
  const conds = [];

  if (params.sourceKeys?.length) {
    conds.push(inArray(exceptionOrderSnapshots.sourceTableKey, params.sourceKeys));
  }
  const statusMode = params.statusMode ?? 'pending';
  if (statusMode === 'pending') {
    conds.push(ne(exceptionOrderSnapshots.processingStatus, '已完成'));
  } else if (statusMode && statusMode !== 'all') {
    conds.push(eq(exceptionOrderSnapshots.processingStatus, statusMode));
  }
  if (params.platform?.trim()) {
    conds.push(eq(exceptionOrderSnapshots.platform, params.platform.trim()));
  }
  if (params.site?.trim()) {
    conds.push(eq(exceptionOrderSnapshots.site, params.site.trim()));
  }
  if (params.country?.trim()) {
    conds.push(eq(exceptionOrderSnapshots.country, params.country.trim()));
  }
  if (params.warehouse?.trim()) {
    conds.push(eq(exceptionOrderSnapshots.warehouse, params.warehouse.trim()));
  }
  if (params.team?.trim()) {
    conds.push(eq(exceptionOrderSnapshots.team, params.team.trim()));
  }
  if (params.q?.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conds.push(
      or(
        ilike(exceptionOrderSnapshots.orderKey, pattern),
        ilike(exceptionOrderSnapshots.sku, pattern),
        ilike(exceptionOrderSnapshots.reason, pattern),
        ilike(exceptionOrderSnapshots.team, pattern),
        ilike(exceptionOrderSnapshots.account, pattern),
        // 飞书原表备注类字段（备注说明已更名为查询备注；处理备注为新建文本字段）
        sql`${exceptionOrderSnapshots.rawFields}->>'查询备注' ILIKE ${pattern}`,
        sql`${exceptionOrderSnapshots.rawFields}->>'处理备注' ILIKE ${pattern}`,
        sql`${exceptionOrderSnapshots.rawFields}->>'最近备注' ILIKE ${pattern}`,
        sql`${exceptionOrderSnapshots.rawFields}->>'包裹备注' ILIKE ${pattern}`,
        sql`${exceptionOrderSnapshots.rawFields}->>'锁定备注' ILIKE ${pattern}`,
      ),
    );
  }

  const whereClause = conds.length ? and(...conds) : undefined;

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(exceptionOrderSnapshots)
    .where(whereClause);

  const items = await db
    .select()
    .from(exceptionOrderSnapshots)
    .where(whereClause)
    .orderBy(desc(exceptionOrderSnapshots.syncedAt), asc(exceptionOrderSnapshots.orderKey))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const [sourceMeta, facetRows] = await Promise.all([
    listExceptionSourceMeta(),
    db
      .select({
        platform: exceptionOrderSnapshots.platform,
        site: exceptionOrderSnapshots.site,
        country: exceptionOrderSnapshots.country,
        warehouse: exceptionOrderSnapshots.warehouse,
        team: exceptionOrderSnapshots.team,
        processingStatus: exceptionOrderSnapshots.processingStatus,
      })
      .from(exceptionOrderSnapshots)
      .where(
        params.sourceKeys?.length
          ? inArray(exceptionOrderSnapshots.sourceTableKey, params.sourceKeys)
          : undefined,
      ),
  ]);

  const toSortedUnique = (vals: Array<string | null | undefined>) =>
    [...new Set(vals.map((v) => v?.trim()).filter((v): v is string => Boolean(v)))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN'),
    );

  return {
    items,
    total: countRow?.count ?? 0,
    page,
    pageSize,
    sources: sourceMeta,
    facets: {
      platforms: toSortedUnique(facetRows.map((r) => r.platform)),
      sites: toSortedUnique(facetRows.map((r) => r.site)),
      countries: toSortedUnique(facetRows.map((r) => r.country)),
      warehouses: toSortedUnique(facetRows.map((r) => r.warehouse)),
      teams: toSortedUnique(facetRows.map((r) => r.team)),
      statuses: toSortedUnique(facetRows.map((r) => r.processingStatus)),
    },
  };
}
