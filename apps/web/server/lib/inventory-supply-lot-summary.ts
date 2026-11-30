import { and, desc, eq, gt, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { db, inventorySupplyLots, skus } from '@scm/db';
import { buildCsv } from './csv-export.js';
import type { ProjectGroupScope } from './data-scope.js';
import { skuCategoryKeysInCondition, skuProjectGroupCondition } from './data-scope.js';
import { POOL_DISPLAY_LABEL } from './inventory-constants.js';
import {
  parseProductScope,
  productScopeSql,
  type ProductScope,
} from './planning-accessory-filter.js';

export type SupplyLotSummaryGroupBy = 'sku' | 'sku_warehouse';

export type SupplyLotSummaryFilters = {
  q?: string;
  warehouse?: string;
  hasOverseas?: boolean;
  hasInTransit?: boolean;
  hasLocal?: boolean;
  hasUndatedTransit?: boolean;
  multiTransitBatch?: boolean;
  productScope?: ProductScope;
  projectGroupScope?: ProjectGroupScope;
  categoryKeys?: string[];
};

export type SupplyLotSummaryLotInput = {
  skuId: string;
  warehouseCode: string;
  pool: 'overseas' | 'in_transit' | 'local';
  qty: number;
  availableAt: string | null;
  dateUnknown: boolean;
  etaEstimated: boolean;
};

export type SupplyLotSummaryRow = {
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseCode: string;
  overseasQty: number;
  inTransitQty: number;
  localQty: number;
  undatedTransitQty: number;
  inTransitBatchCount: number;
  localBatchCount: number;
  overseasBatchCount: number;
  nextTransitAt: string | null;
  nextTransitQty: number;
  nextTransitEstimated: boolean;
  nextLocalAt: string | null;
  nextLocalQty: number;
  batchCount: number;
  updatedAt: string;
};

const SUMMARY_EXPORT_HEADERS_SKU_WAREHOUSE = [
  'SKU',
  'SKU名称',
  '目的仓',
  POOL_DISPLAY_LABEL.local,
  POOL_DISPLAY_LABEL.overseas,
  POOL_DISPLAY_LABEL.in_transit,
  '无期在途',
  '最近到货日',
  '最近到货数量',
  '最近到货是否估期',
] as const;

const SUMMARY_EXPORT_HEADERS_SKU = [
  'SKU',
  'SKU名称',
  '合计',
  POOL_DISPLAY_LABEL.local,
  POOL_DISPLAY_LABEL.overseas,
  POOL_DISPLAY_LABEL.in_transit,
  '无期在途',
  '最近到货日',
  '最近到货数量',
  '最近到货是否估期',
] as const;

function summaryKey(skuId: string, warehouseCode: string) {
  return `${skuId}::${warehouseCode}`;
}

function isUndatedTransit(lot: SupplyLotSummaryLotInput) {
  return lot.pool === 'in_transit' && (lot.dateUnknown || lot.availableAt == null);
}

function pickNextArrival(lots: SupplyLotSummaryLotInput[]) {
  const dated = lots.filter((lot) => lot.availableAt && !lot.dateUnknown);
  if (!dated.length) {
    return { nextAt: null as string | null, nextQty: 0, nextEstimated: false };
  }
  const nextAt = dated.reduce(
    (min, lot) => (lot.availableAt! < min ? lot.availableAt! : min),
    dated[0].availableAt!,
  );
  const onDate = dated.filter((lot) => lot.availableAt === nextAt);
  const nextQty = onDate.reduce((sum, lot) => sum + lot.qty, 0);
  const nextEstimated = onDate.some((lot) => lot.etaEstimated);
  return { nextAt, nextQty, nextEstimated };
}

function pickEarliestNonNullDate(dates: Array<string | null>): string | null {
  const dated = dates.filter((d): d is string => d != null);
  if (!dated.length) return null;
  return dated.reduce((min, d) => (d < min ? d : min), dated[0]);
}

/** 将同一 SKU 多仓汇总行合并为全仓一行（warehouseCode=ALL）。 */
export function mergeWarehouseSummariesToSku(rows: SupplyLotSummaryRow[]): SupplyLotSummaryRow {
  if (!rows.length) {
    throw new Error('mergeWarehouseSummariesToSku requires at least one row');
  }
  const first = rows[0];
  const sum = (pick: (row: SupplyLotSummaryRow) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);

  const nextTransitAt = pickEarliestNonNullDate(rows.map((row) => row.nextTransitAt));
  const transitOnEarliest = nextTransitAt
    ? rows.filter((row) => row.nextTransitAt === nextTransitAt)
    : [];
  const nextTransitQty = transitOnEarliest.reduce((total, row) => total + row.nextTransitQty, 0);
  const nextTransitEstimated = transitOnEarliest.some((row) => row.nextTransitEstimated);

  const nextLocalAt = pickEarliestNonNullDate(rows.map((row) => row.nextLocalAt));
  const localOnEarliest = nextLocalAt ? rows.filter((row) => row.nextLocalAt === nextLocalAt) : [];
  const nextLocalQty = localOnEarliest.reduce((total, row) => total + row.nextLocalQty, 0);

  const updatedAt = rows.reduce(
    (max, row) => (row.updatedAt > max ? row.updatedAt : max),
    rows[0].updatedAt,
  );

  return {
    skuId: first.skuId,
    skuCode: first.skuCode,
    skuName: first.skuName,
    warehouseCode: 'ALL',
    overseasQty: sum((row) => row.overseasQty),
    inTransitQty: sum((row) => row.inTransitQty),
    localQty: sum((row) => row.localQty),
    undatedTransitQty: sum((row) => row.undatedTransitQty),
    inTransitBatchCount: sum((row) => row.inTransitBatchCount),
    localBatchCount: sum((row) => row.localBatchCount),
    overseasBatchCount: sum((row) => row.overseasBatchCount),
    nextTransitAt,
    nextTransitQty,
    nextTransitEstimated,
    nextLocalAt,
    nextLocalQty,
    batchCount: sum((row) => row.batchCount),
    updatedAt,
  };
}

/** 从同一 SKU×目的仓的开放批次计算汇总字段（含在途最近到货）。 */
export function enrichSupplyLotSummary(
  base: Omit<
    SupplyLotSummaryRow,
    | 'undatedTransitQty'
    | 'inTransitBatchCount'
    | 'localBatchCount'
    | 'overseasBatchCount'
    | 'nextTransitAt'
    | 'nextTransitQty'
    | 'nextTransitEstimated'
    | 'nextLocalAt'
    | 'nextLocalQty'
    | 'batchCount'
  >,
  lots: SupplyLotSummaryLotInput[],
): SupplyLotSummaryRow {
  const inTransitLots = lots.filter((lot) => lot.pool === 'in_transit');
  const localLots = lots.filter((lot) => lot.pool === 'local');
  const overseasLots = lots.filter((lot) => lot.pool === 'overseas');
  const nextTransit = pickNextArrival(inTransitLots);
  const nextLocal = pickNextArrival(localLots);

  return {
    ...base,
    undatedTransitQty: inTransitLots
      .filter(isUndatedTransit)
      .reduce((sum, lot) => sum + lot.qty, 0),
    inTransitBatchCount: inTransitLots.length,
    localBatchCount: localLots.length,
    overseasBatchCount: overseasLots.length,
    nextTransitAt: nextTransit.nextAt,
    nextTransitQty: nextTransit.nextQty,
    nextTransitEstimated: nextTransit.nextEstimated,
    nextLocalAt: nextLocal.nextAt,
    nextLocalQty: nextLocal.nextQty,
    batchCount: lots.length,
  };
}

export function parseSupplyLotSummaryGroupBy(
  value: string | undefined,
): SupplyLotSummaryGroupBy {
  return value === 'sku' ? 'sku' : 'sku_warehouse';
}

export function parseSupplyLotSummaryFilters(query: Record<string, string | undefined>): SupplyLotSummaryFilters {
  const flag = (value: string | undefined) => (value === 'true' ? true : undefined);
  return {
    q: query.q?.trim() || undefined,
    warehouse: query.warehouse?.trim() || undefined,
    hasOverseas: flag(query.hasOverseas),
    hasInTransit: flag(query.hasInTransit),
    hasLocal: flag(query.hasLocal),
    hasUndatedTransit: flag(query.hasUndatedTransit),
    multiTransitBatch: flag(query.multiTransitBatch),
    productScope: parseProductScope(query.productScope),
  };
}

function buildSummarySearchConditions(
  params: Pick<
    SupplyLotSummaryFilters,
    'q' | 'warehouse' | 'productScope' | 'projectGroupScope' | 'categoryKeys'
  >,
) {
  const conditions: SQL[] = [
    eq(inventorySupplyLots.status, 'open'),
    productScopeSql(params.productScope ?? 'goods'),
  ];
  const scopeCond = skuProjectGroupCondition(params.projectGroupScope ?? { mode: 'all' });
  if (scopeCond) conditions.push(scopeCond);
  if (params.categoryKeys?.length) {
    conditions.push(skuCategoryKeysInCondition(params.categoryKeys));
  }
  const q = params.q?.trim();
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(
      or(
        ilike(skus.code, pattern),
        ilike(skus.name, pattern),
        ilike(inventorySupplyLots.warehouseCode, pattern),
        ilike(inventorySupplyLots.factoryCode, pattern),
      )!,
    );
  }
  if (params.warehouse) {
    conditions.push(eq(inventorySupplyLots.warehouseCode, params.warehouse));
  }
  return and(...conditions);
}

function buildSummaryHavingClause(params: SupplyLotSummaryFilters): SQL | undefined {
  const parts: SQL[] = [];
  if (params.hasOverseas) {
    parts.push(
      sql`coalesce(sum(case when ${inventorySupplyLots.pool} = 'overseas' then ${inventorySupplyLots.qty} else 0 end), 0) > 0`,
    );
  }
  if (params.hasInTransit) {
    parts.push(
      sql`coalesce(sum(case when ${inventorySupplyLots.pool} = 'in_transit' then ${inventorySupplyLots.qty} else 0 end), 0) > 0`,
    );
  }
  if (params.hasLocal) {
    parts.push(
      sql`coalesce(sum(case when ${inventorySupplyLots.pool} = 'local' then ${inventorySupplyLots.qty} else 0 end), 0) > 0`,
    );
  }
  if (params.hasUndatedTransit) {
    parts.push(
      sql`coalesce(sum(case when ${inventorySupplyLots.pool} = 'in_transit' and (${inventorySupplyLots.dateUnknown} = true or ${inventorySupplyLots.availableAt} is null) then ${inventorySupplyLots.qty} else 0 end), 0) > 0`,
    );
  }
  if (params.multiTransitBatch) {
    parts.push(
      sql`count(case when ${inventorySupplyLots.pool} = 'in_transit' then 1 end) > 1`,
    );
  }
  if (!parts.length) return undefined;
  return sql.join(parts, sql` and `);
}

async function loadGroupedSummaries(params: {
  filters: SupplyLotSummaryFilters;
  limit?: number;
  offset?: number;
  groupBy?: SupplyLotSummaryGroupBy;
}) {
  const groupBy = params.groupBy ?? 'sku_warehouse';
  const where = buildSummarySearchConditions(params.filters);
  const having = buildSummaryHavingClause(params.filters);

  let query = db
    .select({
      skuId: inventorySupplyLots.skuId,
      skuCode: skus.code,
      skuName: skus.name,
      warehouseCode:
        groupBy === 'sku'
          ? sql<string>`'ALL'`
          : inventorySupplyLots.warehouseCode,
      overseasQty: sql<number>`coalesce(sum(case when ${inventorySupplyLots.pool} = 'overseas' then ${inventorySupplyLots.qty} else 0 end), 0)::int`,
      inTransitQty: sql<number>`coalesce(sum(case when ${inventorySupplyLots.pool} = 'in_transit' then ${inventorySupplyLots.qty} else 0 end), 0)::int`,
      localQty: sql<number>`coalesce(sum(case when ${inventorySupplyLots.pool} = 'local' then ${inventorySupplyLots.qty} else 0 end), 0)::int`,
      updatedAt: sql<string>`max(${inventorySupplyLots.updatedAt})::text`,
    })
    .from(inventorySupplyLots)
    .innerJoin(skus, eq(inventorySupplyLots.skuId, skus.id))
    .where(where)
    .groupBy(
      ...(groupBy === 'sku'
        ? ([inventorySupplyLots.skuId, skus.code, skus.name] as const)
        : ([
            inventorySupplyLots.skuId,
            skus.code,
            skus.name,
            inventorySupplyLots.warehouseCode,
          ] as const)),
    )
    .orderBy(desc(sql`max(${inventorySupplyLots.updatedAt})`));

  if (having) {
    query = query.having(having) as typeof query;
  }
  if (params.limit != null) {
    query = query.limit(params.limit) as typeof query;
  }
  if (params.offset != null) {
    query = query.offset(params.offset) as typeof query;
  }

  return query;
}

async function enrichGroupedSummaries(
  grouped: Awaited<ReturnType<typeof loadGroupedSummaries>>,
  groupBy: SupplyLotSummaryGroupBy = 'sku_warehouse',
  filters: SupplyLotSummaryFilters = {},
): Promise<SupplyLotSummaryRow[]> {
  if (!grouped.length) return [];

  const skuIds = [...new Set(grouped.map((row) => row.skuId))];
  const warehouseCodes = [...new Set(grouped.map((row) => row.warehouseCode))];
  const lotConditions: SQL[] = [
    eq(inventorySupplyLots.status, 'open'),
    inArray(inventorySupplyLots.skuId, skuIds),
  ];
  if (filters.warehouse) {
    lotConditions.push(eq(inventorySupplyLots.warehouseCode, filters.warehouse));
  } else if (groupBy !== 'sku') {
    lotConditions.push(inArray(inventorySupplyLots.warehouseCode, warehouseCodes));
  }

  const lotRows = await db
    .select({
      skuId: inventorySupplyLots.skuId,
      warehouseCode: inventorySupplyLots.warehouseCode,
      pool: inventorySupplyLots.pool,
      qty: inventorySupplyLots.qty,
      availableAt: inventorySupplyLots.availableAt,
      dateUnknown: inventorySupplyLots.dateUnknown,
      etaEstimated: inventorySupplyLots.etaEstimated,
    })
    .from(inventorySupplyLots)
    .where(and(...lotConditions));

  const lotsByKey = new Map<string, SupplyLotSummaryLotInput[]>();
  const lotsBySku = new Map<string, SupplyLotSummaryLotInput[]>();
  for (const lot of lotRows) {
    const lotInput: SupplyLotSummaryLotInput = {
      skuId: lot.skuId,
      warehouseCode: lot.warehouseCode,
      pool: lot.pool as SupplyLotSummaryLotInput['pool'],
      qty: lot.qty,
      availableAt: lot.availableAt,
      dateUnknown: lot.dateUnknown,
      etaEstimated: lot.etaEstimated,
    };
    const key = summaryKey(lot.skuId, lot.warehouseCode);
    const bucket = lotsByKey.get(key) ?? [];
    bucket.push(lotInput);
    lotsByKey.set(key, bucket);
    const skuBucket = lotsBySku.get(lot.skuId) ?? [];
    skuBucket.push(lotInput);
    lotsBySku.set(lot.skuId, skuBucket);
  }

  return grouped.map((row) =>
    enrichSupplyLotSummary(
      {
        skuId: row.skuId,
        skuCode: row.skuCode,
        skuName: row.skuName,
        warehouseCode: groupBy === 'sku' ? 'ALL' : row.warehouseCode,
        overseasQty: Number(row.overseasQty ?? 0),
        inTransitQty: Number(row.inTransitQty ?? 0),
        localQty: Number(row.localQty ?? 0),
        updatedAt: row.updatedAt,
      },
      groupBy === 'sku'
        ? (lotsBySku.get(row.skuId) ?? [])
        : (lotsByKey.get(summaryKey(row.skuId, row.warehouseCode)) ?? []),
    ),
  );
}

export async function countSupplyLotSummaries(
  params: SupplyLotSummaryFilters,
  groupBy: SupplyLotSummaryGroupBy = 'sku_warehouse',
) {
  const where = buildSummarySearchConditions(params);
  const having = buildSummaryHavingClause(params);
  if (!having) {
    const countExpr =
      groupBy === 'sku'
        ? sql<number>`count(distinct ${inventorySupplyLots.skuId})::int`
        : sql<number>`count(distinct (${inventorySupplyLots.skuId}, ${inventorySupplyLots.warehouseCode}))::int`;
    const [row] = await db
      .select({ count: countExpr })
      .from(inventorySupplyLots)
      .innerJoin(skus, eq(inventorySupplyLots.skuId, skus.id))
      .where(where);
    return Number(row?.count ?? 0);
  }

  const grouped = db
    .select({
      skuId: inventorySupplyLots.skuId,
      ...(groupBy === 'sku'
        ? {}
        : { warehouseCode: inventorySupplyLots.warehouseCode }),
    })
    .from(inventorySupplyLots)
    .innerJoin(skus, eq(inventorySupplyLots.skuId, skus.id))
    .where(where)
    .groupBy(
      ...(groupBy === 'sku'
        ? ([inventorySupplyLots.skuId] as const)
        : ([inventorySupplyLots.skuId, inventorySupplyLots.warehouseCode] as const)),
    )
    .having(having)
    .as('grouped_summaries');

  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(grouped);
  return Number(row?.count ?? 0);
}

export async function listSupplyLotSummaries(
  params: {
    limit?: number;
    offset?: number;
    groupBy?: SupplyLotSummaryGroupBy;
  } & SupplyLotSummaryFilters,
): Promise<SupplyLotSummaryRow[]> {
  const groupBy = params.groupBy ?? 'sku_warehouse';
  const grouped = await loadGroupedSummaries({
    filters: params,
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
    groupBy,
  });
  return enrichGroupedSummaries(grouped, groupBy, params);
}

export async function listAllSupplyLotSummaries(
  filters: SupplyLotSummaryFilters,
  groupBy: SupplyLotSummaryGroupBy = 'sku_warehouse',
): Promise<SupplyLotSummaryRow[]> {
  const grouped = await loadGroupedSummaries({ filters, groupBy });
  return enrichGroupedSummaries(grouped, groupBy, filters);
}

export function summaryRowToCsvRow(
  row: SupplyLotSummaryRow,
  groupBy: SupplyLotSummaryGroupBy = 'sku_warehouse',
) {
  const arrivalFlag = row.nextTransitEstimated ? '是' : row.nextTransitAt ? '否' : '';
  if (groupBy === 'sku') {
    return [
      row.skuCode,
      row.skuName,
      row.localQty + row.inTransitQty + row.overseasQty,
      row.localQty,
      row.overseasQty,
      row.inTransitQty,
      row.undatedTransitQty || '',
      row.nextTransitAt ?? '',
      row.nextTransitQty || '',
      arrivalFlag,
    ];
  }
  return [
    row.skuCode,
    row.skuName,
    row.warehouseCode,
    row.localQty,
    row.overseasQty,
    row.inTransitQty,
    row.undatedTransitQty || '',
    row.nextTransitAt ?? '',
    row.nextTransitQty || '',
    arrivalFlag,
  ];
}

export async function buildSupplyLotSummaryExportCsv(
  filters: SupplyLotSummaryFilters,
  groupBy: SupplyLotSummaryGroupBy = 'sku_warehouse',
) {
  const rows = await listAllSupplyLotSummaries(filters, groupBy);
  const headers =
    groupBy === 'sku' ? SUMMARY_EXPORT_HEADERS_SKU : SUMMARY_EXPORT_HEADERS_SKU_WAREHOUSE;
  return buildCsv([...headers], rows.map((row) => summaryRowToCsvRow(row, groupBy)));
}

export async function listSupplyLotWarehouseOptions(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ warehouseCode: inventorySupplyLots.warehouseCode })
    .from(inventorySupplyLots)
    .where(
      and(eq(inventorySupplyLots.status, 'open'), gt(inventorySupplyLots.qty, 0)),
    )
    .orderBy(inventorySupplyLots.warehouseCode);
  return rows.map((row) => row.warehouseCode);
}
