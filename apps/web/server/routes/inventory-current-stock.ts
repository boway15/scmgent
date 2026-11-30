import { Hono } from 'hono';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import {
  db,
  skus,
  stockPositionCompareDaily,
  stockPositionDaily,
  stockPositionRuns,
} from '@scm/db';
import {
  resolveRequestProjectGroupScope,
  skuCategoryInProjectGroupScope,
  skuProjectGroupCondition,
} from '../lib/data-scope.js';
import { requireMenu } from '../lib/rbac.js';

export const inventoryCurrentStockRoutes = new Hono();

inventoryCurrentStockRoutes.get('/inventory/current-stock/compare', requireMenu('inventory.overview'), async (c) => {
  const dateParam = c.req.query('date')?.trim();
  const q = c.req.query('q')?.trim();
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(c.req.query('pageSize') ?? 50) || 50));
  const projectGroupScope = await resolveRequestProjectGroupScope(c);
  const scopeCond = skuProjectGroupCondition(projectGroupScope);

  let snapshotDate = dateParam;
  if (!snapshotDate) {
    const [latest] = await db
      .select({ snapshotDate: stockPositionCompareDaily.snapshotDate })
      .from(stockPositionCompareDaily)
      .orderBy(desc(stockPositionCompareDaily.snapshotDate))
      .limit(1);
    snapshotDate = latest?.snapshotDate;
  }
  if (!snapshotDate) {
    return c.json({ items: [], total: 0, snapshotDate: null, page, pageSize });
  }

  const conditions = [eq(stockPositionCompareDaily.snapshotDate, snapshotDate)];
  if (q) conditions.push(ilike(stockPositionCompareDaily.skuCode, `%${q}%`));
  if (scopeCond) conditions.push(scopeCond);

  const rows = await db
    .select({
      row: stockPositionCompareDaily,
    })
    .from(stockPositionCompareDaily)
    .leftJoin(skus, eq(skus.id, stockPositionCompareDaily.skuId))
    .where(and(...conditions))
    .orderBy(desc(stockPositionCompareDaily.createdAt));

  const items = rows
    .map((r) => r.row)
    .filter((row) => {
      if (projectGroupScope.mode === 'all') return true;
      // restricted：无 skuId 或 join 不到的不展示
      return Boolean(row.skuId);
    });

  const offset = (page - 1) * pageSize;
  return c.json({
    snapshotDate,
    items: items.slice(offset, offset + pageSize),
    total: items.length,
    page,
    pageSize,
  });
});

inventoryCurrentStockRoutes.get('/inventory/current-stock/dates', requireMenu('inventory.overview'), async (c) => {
  const rows = await db
    .select({
      snapshotDate: stockPositionRuns.snapshotDate,
      status: stockPositionRuns.status,
      rowCount: stockPositionRuns.rowCount,
    })
    .from(stockPositionRuns)
    .where(sql`${stockPositionRuns.status} IN ('published', 'partial')`)
    .orderBy(desc(stockPositionRuns.snapshotDate))
    .limit(60);
  return c.json({ items: rows });
});

inventoryCurrentStockRoutes.get('/inventory/current-stock', requireMenu('inventory.overview'), async (c) => {
  const dateParam = c.req.query('date')?.trim();
  const q = c.req.query('q')?.trim();
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(c.req.query('pageSize') ?? 50) || 50));
  const projectGroupScope = await resolveRequestProjectGroupScope(c);

  let snapshotDate = dateParam;
  if (!snapshotDate) {
    const [latest] = await db
      .select({ snapshotDate: stockPositionRuns.snapshotDate })
      .from(stockPositionRuns)
      .where(sql`${stockPositionRuns.status} IN ('published', 'partial')`)
      .orderBy(desc(stockPositionRuns.snapshotDate))
      .limit(1);
    snapshotDate = latest?.snapshotDate;
  }

  if (!snapshotDate) {
    return c.json({
      snapshotDate: null,
      status: null,
      items: [],
      summary: {
        qtyOverseasStock: 0,
        qtyOverseas: 0,
        qtyPlatform: 0,
        qtyInTransit: 0,
        qtyFactory: 0,
        qtyDomesticUnshipped: 0,
        qtyCurrent: 0,
        rowCount: 0,
      },
      page,
      pageSize,
    });
  }

  const [run] = await db
    .select({
      status: stockPositionRuns.status,
      sources: stockPositionRuns.sources,
    })
    .from(stockPositionRuns)
    .where(
      and(
        eq(stockPositionRuns.snapshotDate, snapshotDate),
        sql`${stockPositionRuns.status} IN ('published', 'partial')`,
      ),
    )
    .limit(1);

  const conditions = [
    eq(stockPositionDaily.snapshotDate, snapshotDate),
    eq(stockPositionDaily.role, 'authority'),
  ];
  if (q) conditions.push(ilike(stockPositionDaily.skuCode, `%${q}%`));
  const scopeCond = skuProjectGroupCondition(projectGroupScope);
  if (scopeCond) conditions.push(scopeCond);

  const rows = await db
    .select({
      skuCode: stockPositionDaily.skuCode,
      skuId: stockPositionDaily.skuId,
      stage: stockPositionDaily.stage,
      locationCode: stockPositionDaily.locationCode,
      locationBasis: stockPositionDaily.locationBasis,
      qty: stockPositionDaily.qty,
      dateBasis: stockPositionDaily.dateBasis,
      source: stockPositionDaily.source,
      category: skus.category,
    })
    .from(stockPositionDaily)
    .leftJoin(skus, eq(skus.id, stockPositionDaily.skuId))
    .where(and(...conditions));

  type Agg = {
    skuCode: string;
    skuId: string | null;
    qtyOverseas: number;
    qtyPlatform: number;
    qtyInTransit: number;
    qtyFactory: number;
    unassignedTransit: number;
    unknownExcluded: number;
  };
  const bySku = new Map<string, Agg>();
  for (const row of rows) {
    if (!skuCategoryInProjectGroupScope(row.category, projectGroupScope)) continue;
    const agg = bySku.get(row.skuCode) ?? {
      skuCode: row.skuCode,
      skuId: row.skuId,
      qtyOverseas: 0,
      qtyPlatform: 0,
      qtyInTransit: 0,
      qtyFactory: 0,
      unassignedTransit: 0,
      unknownExcluded: 0,
    };
    if (row.stage === 'overseas') agg.qtyOverseas += row.qty;
    else if (row.stage === 'platform') agg.qtyPlatform += row.qty;
    else if (row.stage === 'transit') {
      agg.qtyInTransit += row.qty;
      if (row.locationCode === 'UNASSIGNED') agg.unassignedTransit += row.qty;
    } else if (
      row.stage === 'factory_wip' ||
      row.stage === 'factory_ready' ||
      row.stage === 'factory_pending'
    ) {
      agg.qtyFactory += row.qty;
    } else if (row.stage === 'excluded' && row.locationCode === 'UNKNOWN') {
      agg.unknownExcluded += row.qty;
    }
    bySku.set(row.skuCode, agg);
  }

  const items = [...bySku.values()]
    .map((row) => {
      const qtyOverseasStock = row.qtyOverseas + row.qtyPlatform;
      return {
        ...row,
        qtyOverseasStock,
        qtyDomesticUnshipped: row.qtyFactory,
        qtyCurrent: qtyOverseasStock + row.qtyInTransit + row.qtyFactory,
      };
    })
    .sort((a, b) => a.skuCode.localeCompare(b.skuCode));

  const summary = items.reduce(
    (acc, row) => {
      acc.qtyOverseasStock += row.qtyOverseasStock;
      acc.qtyOverseas += row.qtyOverseas;
      acc.qtyPlatform += row.qtyPlatform;
      acc.qtyInTransit += row.qtyInTransit;
      acc.qtyFactory += row.qtyFactory;
      acc.qtyDomesticUnshipped += row.qtyDomesticUnshipped;
      acc.qtyCurrent += row.qtyCurrent;
      acc.rowCount += 1;
      return acc;
    },
    {
      qtyOverseasStock: 0,
      qtyOverseas: 0,
      qtyPlatform: 0,
      qtyInTransit: 0,
      qtyFactory: 0,
      qtyDomesticUnshipped: 0,
      qtyCurrent: 0,
      rowCount: 0,
    },
  );

  const offset = (page - 1) * pageSize;
  return c.json({
    snapshotDate,
    status: run?.status ?? null,
    sources: run?.sources ?? null,
    items: items.slice(offset, offset + pageSize),
    summary,
    page,
    pageSize,
    total: items.length,
  });
});
