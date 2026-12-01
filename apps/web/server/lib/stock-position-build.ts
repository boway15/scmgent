import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  procurementListRows,
  skus,
  stockPositionDaily,
  stockPositionRuns,
  warehouses,
} from '@scm/db';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { listPublishedInventoryQueryRows } from './inventory-query-snapshot.js';
import { listPublishedTransferDetailRows } from './transfer-detail-snapshot.js';
import { loadWarehouseFactRows } from './inventory-warehouse-facts-build.js';
import {
  assembleStockPositionRows,
  authorityRowsFromFollowUp,
  authorityRowsFromQueryPayloads,
  authorityRowsFromTransferInputs,
  parseStockQty,
  referenceRowsFromTotals,
  referenceRowsFromWarehouseFacts,
  resolveStockPositionRunStatus,
  resolveTransferDetailColumns,
  resolveTransferDestLocation,
  sumQueryOverseasAuthorityQty,
  type StockPositionIssue,
  type StockPositionRow,
  type StockSourceMeta,
} from './stock-position.js';
import { createWarehouseLabelResolver } from './procurement-feishu-supply.js';

/** procurement_list_rows.row_data 可能是对象或双重 JSON 字符串 */
export function normalizeProcurementRowData(raw: unknown): Record<string, string> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, string>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

export type BuildStockPositionResult = {
  snapshotDate: string;
  status: 'published' | 'partial' | 'failed';
  rowCount: number;
  issueCount: number;
  runId: string | null;
  stale: string[];
};

export function buildStockPositionFromSources(input: {
  snapshotDate: string;
  queryRows: Array<{ skuCode: string; payload: Record<string, string> }> | null;
  /** 库存查询快照实际日期；缺省视为 snapshotDate；早于当日表示回退昨快照 */
  queryAsOfDate?: string;
  transfer: {
    columns: string[];
    rows: Array<{ skuCode: string; payload: Record<string, string> }>;
    /** 调拨快照实际日期；缺省视为 snapshotDate；早于当日表示回退昨快照 */
    asOfDate?: string;
  } | null;
  followUpRows: Array<{ rowData: Record<string, string>; sourceRef: string }>;
  resolveWarehouse: (label: string | undefined) => string | null;
  reference?: StockPositionRow[];
}): { rows: StockPositionRow[]; issues: StockPositionIssue[]; sources: StockSourceMeta[]; status: 'published' | 'partial' | 'failed'; stale: string[] } {
  const queryAsOf = input.queryAsOfDate ?? input.snapshotDate;
  const queryFallback =
    Boolean(input.queryRows?.length) && queryAsOf !== input.snapshotDate;
  const transferAsOf = input.transfer?.asOfDate ?? input.snapshotDate;
  const transferFallback =
    Boolean(input.transfer?.rows.length) && transferAsOf !== input.snapshotDate;
  const sources: StockSourceMeta[] = [
    {
      name: 'inventory_query',
      present: Boolean(input.queryRows?.length),
      rowCount: input.queryRows?.length ?? 0,
      snapshotDate: queryAsOf,
    },
    {
      name: 'transfer_detail',
      present: Boolean(input.transfer?.rows.length),
      rowCount: input.transfer?.rows.length ?? 0,
      snapshotDate: transferAsOf,
    },
    {
      name: 'purchase_follow_up',
      present: input.followUpRows.length > 0,
      rowCount: input.followUpRows.length,
      snapshotDate: input.snapshotDate,
    },
  ];
  const issues: StockPositionIssue[] = [];

  let queryAuthority: StockPositionRow[] = [];
  if (input.queryRows) {
    const parsed = authorityRowsFromQueryPayloads(input.queryRows);
    queryAuthority = parsed.rows;
    issues.push(...parsed.issues);
  }

  const queryOverseasQty = sumQueryOverseasAuthorityQty(queryAuthority);
  let { status, stale } = resolveStockPositionRunStatus(sources, {
    queryOverseasQty: input.queryRows?.length ? queryOverseasQty : undefined,
  });

  // 回退昨快照：仍写入海外/在途权威行，但记 partial，便于页面提示
  if (queryFallback && !stale.includes('inventory_query')) {
    stale = [...stale, 'inventory_query'];
    if (status === 'published') status = 'partial';
  }
  if (transferFallback && !stale.includes('transfer_detail')) {
    stale = [...stale, 'transfer_detail'];
    if (status === 'published') status = 'partial';
  }

  for (const name of stale) {
    issues.push({
      issueType: 'stale_source',
      skuCode: '*',
      locationCode: 'ALL',
      qty: 0,
      example:
        name === 'inventory_query_overseas_empty'
          ? '库存查询有行但未解析出海外/平台权威量（宽表海外仓库存_* 或长表仓库/可用库存），事实表记为 partial'
          : queryFallback && name === 'inventory_query'
            ? `库存查询当日缺失，回退使用 ${queryAsOf} 快照，事实表记为 ${status}`
            : transferFallback && name === 'transfer_detail'
              ? `调拨明细当日缺失，回退使用 ${transferAsOf} 快照，事实表记为 ${status}`
              : `权威源 ${name} 当日缺失，事实表记为 ${status}`,
    });
  }

  let transferAuthority: StockPositionRow[] = [];
  if (input.transfer) {
    const colMap = resolveTransferDetailColumns(
      input.transfer.columns.length
        ? input.transfer.columns
        : Object.keys(input.transfer.rows[0]?.payload ?? { SKU: '', 调拨数量: '' }),
    );
    const inputs = input.transfer.rows.map((row, index) => {
      const destRaw = colMap.destWarehouse
        ? row.payload[colMap.destWarehouse]
        : undefined;
      const etaRaw = colMap.eta ? row.payload[colMap.eta] : undefined;
      const eta = etaRaw?.trim() && /^\d{4}-\d{2}-\d{2}/.test(etaRaw) ? etaRaw.slice(0, 10) : null;
      const transportRaw = colMap.transportStatus
        ? row.payload[colMap.transportStatus]
        : undefined;
      const docRaw = colMap.docNo ? row.payload[colMap.docNo] : undefined;
      const docNo = (docRaw ?? '').trim();
      const resolved = input.resolveWarehouse(destRaw);
      return {
        skuCode: row.skuCode,
        qty: parseStockQty(row.payload[colMap.qty]),
        destWarehouseCode: resolveTransferDestLocation(destRaw, resolved),
        availableAt: eta,
        sourceRef: (docNo || `row:${index}`).slice(0, 200),
        transportStatus: transportRaw,
      };
    });
    const parsed = authorityRowsFromTransferInputs(inputs);
    transferAuthority = parsed.rows;
    issues.push(...parsed.issues);
  }

  let factoryAuthority: StockPositionRow[] = [];
  if (input.followUpRows.length) {
    const parsed = authorityRowsFromFollowUp(input.followUpRows);
    factoryAuthority = parsed.rows;
    issues.push(...parsed.issues);
  }

  // 仅当源完全无数据时跳过该阶段；回退昨快照的调拨仍写入在途（勿因 stale 清空）
  const assembled = assembleStockPositionRows({
    queryAuthority: input.queryRows?.length ? queryAuthority : [],
    transferAuthority: input.transfer?.rows.length ? transferAuthority : [],
    factoryAuthority: input.followUpRows.length ? factoryAuthority : [],
    reference: input.reference,
    issues,
  });

  return { ...assembled, sources, status, stale };
}

async function loadFollowUpMirrorRows(): Promise<
  Array<{ rowData: Record<string, string>; sourceRef: string }>
> {
  const rows = await db
    .select({
      rowIndex: procurementListRows.rowIndex,
      bitableRecordId: procurementListRows.bitableRecordId,
      rowData: procurementListRows.rowData,
    })
    .from(procurementListRows)
    .where(eq(procurementListRows.listType, 'purchase_follow_up'));

  return rows.map((row) => ({
    rowData: normalizeProcurementRowData(row.rowData),
    sourceRef:
      row.bitableRecordId?.trim() ||
      `row:${row.rowIndex}`,
  }));
}

async function loadReferenceFromTurnover(snapshotDate: string): Promise<StockPositionRow[]> {
  // 对照：各物理仓最新 import 台账合计（海外可售 / 在途 / 在产）
  const result = await db.execute(sql`
    SELECT DISTINCT ON (sku_id, warehouse)
      s.code AS "skuCode",
      warehouse AS "warehouse",
      COALESCE(qty_available, 0)::int AS "qtyAvailable",
      COALESCE(qty_in_transit, 0)::int AS "qtyInTransit",
      COALESCE(qty_in_production, 0)::int AS "qtyInProduction"
    FROM inventory_records r
    INNER JOIN skus s ON s.id = r.sku_id
    WHERE r.source = 'import'
      AND r.recorded_date <= ${snapshotDate}
    ORDER BY sku_id, warehouse, recorded_date DESC, created_at DESC
  `);

  const refs: Parameters<typeof referenceRowsFromTotals>[0] = [];
  for (const row of Array.from(
    result as unknown as Array<{
      skuCode: string;
      warehouse: string;
      qtyAvailable: number;
      qtyInTransit: number;
      qtyInProduction: number;
    }>,
  )) {
    if (row.warehouse === 'IN-PRODUCTION' && row.qtyInProduction > 0) {
      refs.push({
        skuCode: row.skuCode,
        stage: 'factory_wip',
        locationCode: 'UNASSIGNED',
        qty: row.qtyInProduction,
        source: 'turnover',
        sourceRef: 'in_production',
      });
    } else if (row.warehouse === 'OVERSEAS') {
      if (row.qtyAvailable > 0) {
        refs.push({
          skuCode: row.skuCode,
          stage: 'overseas',
          locationCode: 'UNASSIGNED',
          qty: row.qtyAvailable,
          source: 'turnover',
          sourceRef: 'overseas_available',
        });
      }
      if (row.qtyInTransit > 0) {
        refs.push({
          skuCode: row.skuCode,
          stage: 'transit',
          locationCode: 'UNASSIGNED',
          qty: row.qtyInTransit,
          source: 'turnover',
          sourceRef: 'overseas_transit',
        });
      }
    } else {
      if (row.qtyAvailable > 0) {
        refs.push({
          skuCode: row.skuCode,
          stage: 'overseas',
          locationCode: row.warehouse,
          qty: row.qtyAvailable,
          source: 'turnover',
          sourceRef: 'available',
        });
      }
      if (row.qtyInTransit > 0) {
        refs.push({
          skuCode: row.skuCode,
          stage: 'transit',
          locationCode: row.warehouse,
          qty: row.qtyInTransit,
          source: 'turnover',
          sourceRef: 'transit',
        });
      }
    }
  }
  return referenceRowsFromTotals(refs);
}

export async function buildStockPosition(snapshotDateArg?: string): Promise<BuildStockPositionResult> {
  const snapshotDate = snapshotDateArg ?? getShanghaiBusinessDate();

  const [queryPublished, transfer, followUpRows, whRows] = await Promise.all([
    listPublishedInventoryQueryRows(snapshotDate).catch(() => null),
    listPublishedTransferDetailRows(snapshotDate),
    loadFollowUpMirrorRows(),
    db
      .select({ code: warehouses.code, name: warehouses.name })
      .from(warehouses)
      .where(eq(warehouses.isActive, true)),
  ]);

  const resolveWarehouse = createWarehouseLabelResolver({
    warehouseCodes: whRows.map((w) => w.code),
    warehouseNames: Object.fromEntries(
      whRows.filter((w) => w.name).map((w) => [w.code, w.name!]),
    ),
  });

  const [turnoverRef, factLoaded] = await Promise.all([
    loadReferenceFromTurnover(snapshotDate).catch(() => [] as StockPositionRow[]),
    loadWarehouseFactRows({ snapshotDate }).catch(() => null),
  ]);
  const factRef = factLoaded
    ? referenceRowsFromWarehouseFacts(factLoaded.facts)
    : [];
  const reference = [...turnoverRef, ...factRef];

  const built = buildStockPositionFromSources({
    snapshotDate,
    queryRows: queryPublished?.rows.length ? queryPublished.rows : null,
    queryAsOfDate: queryPublished?.snapshotDate,
    transfer: transfer
      ? {
          columns: transfer.columns,
          rows: transfer.rows,
          asOfDate: transfer.snapshotDate,
        }
      : null,
    followUpRows,
    resolveWarehouse,
    reference,
  });

  if (built.status === 'failed') {
    throw new Error(`库存事实表缺少全部权威源（${built.stale.join(',')}）`);
  }

  const skuCodes = [...new Set(built.rows.map((r) => r.skuCode))];
  const skuIdByCode = new Map<string, string>();
  for (let i = 0; i < skuCodes.length; i += 500) {
    const chunk = skuCodes.slice(i, i + 500);
    if (!chunk.length) continue;
    const found = await db
      .select({ id: skus.id, code: skus.code })
      .from(skus)
      .where(inArray(skus.code, chunk));
    for (const row of found) skuIdByCode.set(row.code, row.id);
  }

  const runId = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${'stock-position:' + snapshotDate}))`,
    );

    await tx
      .update(stockPositionRuns)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(stockPositionRuns.snapshotDate, snapshotDate),
          eq(stockPositionRuns.status, 'published'),
        ),
      );
    // partial 也只保留最新一轮
    await tx
      .update(stockPositionRuns)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(stockPositionRuns.snapshotDate, snapshotDate),
          eq(stockPositionRuns.status, 'partial'),
        ),
      );

    const [run] = await tx
      .insert(stockPositionRuns)
      .values({
        snapshotDate,
        status: built.status,
        sources: {
          list: built.sources,
          stale: built.stale,
          issueCount: built.issues.length,
        },
        rowCount: built.rows.length,
      })
      .returning({ id: stockPositionRuns.id });

    if (!run) throw new Error('创建 stock_position_runs 失败');

    await tx
      .delete(stockPositionDaily)
      .where(eq(stockPositionDaily.snapshotDate, snapshotDate));

    const chunkSize = 500;
    for (let offset = 0; offset < built.rows.length; offset += chunkSize) {
      const chunk = built.rows.slice(offset, offset + chunkSize);
      await tx.insert(stockPositionDaily).values(
        chunk.map((row) => ({
          runId: run.id,
          snapshotDate,
          skuId: skuIdByCode.get(row.skuCode) ?? null,
          skuCode: row.skuCode,
          stage: row.stage,
          locationCode: row.locationCode,
          locationBasis: row.locationBasis,
          qty: row.qty,
          availableAt: row.availableAt,
          dateBasis: row.dateBasis,
          role: row.role,
          source: row.source,
          sourceRef: row.sourceRef,
          isResidual: row.isResidual,
        })),
      );
    }

    return run.id;
  });

  return {
    snapshotDate,
    status: built.status,
    rowCount: built.rows.length,
    issueCount: built.issues.length,
    runId,
    stale: built.stale,
  };
}

const AUTHORITY_SKU_CHUNK = 1000;

export async function loadLatestAuthorityStockPositions(
  snapshotDate?: string,
  skuIds?: readonly string[],
): Promise<{
  snapshotDate: string | null;
  status: string | null;
  rows: Array<{
    skuId: string | null;
    skuCode: string;
    stage: string;
    locationCode: string;
    locationBasis: string;
    qty: number;
    availableAt: string | null;
    dateBasis: string;
    source: string;
    sourceRef: string;
  }>;
}> {
  /** 指定日：只取该日；未指定：先取今日业务日，没有则回退最近一次 published/partial。 */
  let run: {
    id: string;
    status: string;
    snapshotDate: string;
  } | undefined;

  if (snapshotDate) {
    const [exact] = await db
      .select({
        id: stockPositionRuns.id,
        status: stockPositionRuns.status,
        snapshotDate: stockPositionRuns.snapshotDate,
      })
      .from(stockPositionRuns)
      .where(
        and(
          eq(stockPositionRuns.snapshotDate, snapshotDate),
          sql`${stockPositionRuns.status} IN ('published', 'partial')`,
        ),
      )
      .limit(1);
    run = exact;
  } else {
    const today = getShanghaiBusinessDate();
    const [todayRun] = await db
      .select({
        id: stockPositionRuns.id,
        status: stockPositionRuns.status,
        snapshotDate: stockPositionRuns.snapshotDate,
      })
      .from(stockPositionRuns)
      .where(
        and(
          eq(stockPositionRuns.snapshotDate, today),
          sql`${stockPositionRuns.status} IN ('published', 'partial')`,
        ),
      )
      .limit(1);
    if (todayRun) {
      run = todayRun;
    } else {
      const [latest] = await db
        .select({
          id: stockPositionRuns.id,
          status: stockPositionRuns.status,
          snapshotDate: stockPositionRuns.snapshotDate,
        })
        .from(stockPositionRuns)
        .where(sql`${stockPositionRuns.status} IN ('published', 'partial')`)
        .orderBy(desc(stockPositionRuns.snapshotDate))
        .limit(1);
      run = latest;
    }
  }

  if (!run) {
    return { snapshotDate: null, status: null, rows: [] };
  }

  if (skuIds && skuIds.length === 0) {
    return { snapshotDate: run.snapshotDate, status: run.status, rows: [] };
  }

  const selectRows = (ids?: readonly string[]) =>
    db
      .select({
        skuId: stockPositionDaily.skuId,
        skuCode: stockPositionDaily.skuCode,
        stage: stockPositionDaily.stage,
        locationCode: stockPositionDaily.locationCode,
        locationBasis: stockPositionDaily.locationBasis,
        qty: stockPositionDaily.qty,
        availableAt: stockPositionDaily.availableAt,
        dateBasis: stockPositionDaily.dateBasis,
        source: stockPositionDaily.source,
        sourceRef: stockPositionDaily.sourceRef,
      })
      .from(stockPositionDaily)
      .where(
        and(
          eq(stockPositionDaily.snapshotDate, run.snapshotDate),
          eq(stockPositionDaily.role, 'authority'),
          ids ? inArray(stockPositionDaily.skuId, [...ids]) : undefined,
        ),
      );

  if (!skuIds) {
    return {
      snapshotDate: run.snapshotDate,
      status: run.status,
      rows: await selectRows(),
    };
  }

  const rows: Awaited<ReturnType<typeof selectRows>> = [];
  for (let offset = 0; offset < skuIds.length; offset += AUTHORITY_SKU_CHUNK) {
    rows.push(...(await selectRows(skuIds.slice(offset, offset + AUTHORITY_SKU_CHUNK))));
  }

  return {
    snapshotDate: run.snapshotDate,
    status: run.status,
    rows,
  };
}
