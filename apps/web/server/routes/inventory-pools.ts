import { Hono } from 'hono';
import { enqueueDownloadJob } from '../lib/download-enqueue.js';
import {
  countSupplyLotSummaries,
  listSupplyLotSummaries,
  listSupplyLotWarehouseOptions,
  parseSupplyLotSummaryFilters,
  parseSupplyLotSummaryGroupBy,
} from '../lib/inventory-supply-lot-summary.js';
import {
  countSupplyLots,
  listSupplyLots,
  parseSupplyLotExportFilters,
  syncInventorySupplyLots,
} from '../lib/inventory-supply-lot-sync.js';
import { analysisOnlyResponse } from '../lib/analysis-only.js';
import {
  isSkuIdInProjectGroupCategoryFilter,
  resolveLogicalProjectGroupCategoryFilter,
  resolveRequestProjectGroupScope,
} from '../lib/data-scope.js';
import { readProjectGroupsFromHono } from '../lib/project-group-query.js';
import { parseListPagination } from '../lib/list-pagination.js';
import { requireMenu } from '../lib/rbac.js';

export const inventoryPoolsRoutes = new Hono();

function todayFilenameSuffix() {
  return new Date().toISOString().slice(0, 10);
}

function categoryKeysForFilters(categoryKeys: string[]) {
  return categoryKeys.length ? categoryKeys : undefined;
}

async function emptyPoolsBatchResponse(
  c: {
    json: (body: unknown) => Response;
  },
  page: number,
  pageSize: number,
) {
  return c.json({ items: [], total: 0, page, pageSize, dateUnknownCount: 0 });
}

inventoryPoolsRoutes.get(
  '/inventory/pools/warehouses',
  requireMenu('inventory.overview', 'inventory.planning_dashboard'),
  async (c) => {
    const items = await listSupplyLotWarehouseOptions();
    return c.json({ items });
  },
);

inventoryPoolsRoutes.get(
  '/inventory/pools/summary/export',
  requireMenu('inventory.overview', 'inventory.planning_dashboard'),
  async (c) => {
    const logicalCodes = readProjectGroupsFromHono(c);
    const scope = await resolveRequestProjectGroupScope(c);
    const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
      scope,
      logicalCodes,
    });
    const filters = {
      ...parseSupplyLotSummaryFilters({
        q: c.req.query('q'),
        warehouse: c.req.query('warehouse'),
        hasOverseas: c.req.query('hasOverseas'),
        hasInTransit: c.req.query('hasInTransit'),
        hasLocal: c.req.query('hasLocal'),
        hasUndatedTransit: c.req.query('hasUndatedTransit'),
        multiTransitBatch: c.req.query('multiTransitBatch'),
        productScope: c.req.query('productScope'),
      }),
      projectGroupScope: scope,
      categoryKeys: empty ? [] : categoryKeysForFilters(categoryKeys),
      projectGroups: logicalCodes,
    };
    const groupBy = parseSupplyLotSummaryGroupBy(c.req.query('groupBy'));
    const date = todayFilenameSuffix();
    return enqueueDownloadJob(c, {
      jobType: 'inventory_pools_summary',
      title: `仓网三池汇总导出-${date}`,
      fileName: `inventory-pools-summary-${date}-${filters.productScope}.csv`,
      params: { filters, groupBy, empty },
    });
  },
);

inventoryPoolsRoutes.get(
  '/inventory/pools/export',
  requireMenu('inventory.overview', 'inventory.planning_dashboard'),
  async (c) => {
    const logicalCodes = readProjectGroupsFromHono(c);
    const scope = await resolveRequestProjectGroupScope(c);
    const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
      scope,
      logicalCodes,
    });
    const filters = {
      ...parseSupplyLotExportFilters({
        pool: c.req.query('pool'),
        warehouse: c.req.query('warehouse'),
        q: c.req.query('q'),
        dateUnknown: c.req.query('dateUnknown'),
        productScope: c.req.query('productScope'),
      }),
      projectGroupScope: scope,
      categoryKeys: empty ? [] : categoryKeysForFilters(categoryKeys),
      projectGroups: logicalCodes,
    };
    const date = todayFilenameSuffix();
    const poolSuffix = filters.pool ?? 'all';
    return enqueueDownloadJob(c, {
      jobType: 'inventory_pools',
      title: `仓网三池批次导出-${date}`,
      fileName: `inventory-pools-batches-${poolSuffix}-${date}-${filters.productScope}.csv`,
      params: { filters, empty },
    });
  },
);

inventoryPoolsRoutes.get(
  '/inventory/pools/summary',
  requireMenu('inventory.overview', 'inventory.planning_dashboard'),
  async (c) => {
    const { page, pageSize, offset } = parseListPagination(
      c.req.query('page')?.trim(),
      c.req.query('pageSize')?.trim(),
    );
    const logicalCodes = readProjectGroupsFromHono(c);
    const scope = await resolveRequestProjectGroupScope(c);
    const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
      scope,
      logicalCodes,
    });
    if (empty) return c.json({ items: [], total: 0, page, pageSize });
    const filters = {
      ...parseSupplyLotSummaryFilters({
        q: c.req.query('q'),
        warehouse: c.req.query('warehouse'),
        hasOverseas: c.req.query('hasOverseas'),
        hasInTransit: c.req.query('hasInTransit'),
        hasLocal: c.req.query('hasLocal'),
        hasUndatedTransit: c.req.query('hasUndatedTransit'),
        multiTransitBatch: c.req.query('multiTransitBatch'),
        productScope: c.req.query('productScope'),
      }),
      projectGroupScope: scope,
      categoryKeys: categoryKeysForFilters(categoryKeys),
    };
    const groupBy = parseSupplyLotSummaryGroupBy(c.req.query('groupBy'));
    const [items, total] = await Promise.all([
      listSupplyLotSummaries({ ...filters, limit: pageSize, offset, groupBy }),
      countSupplyLotSummaries(filters, groupBy),
    ]);
    return c.json({ items, total, page, pageSize });
  },
);

inventoryPoolsRoutes.get('/inventory/pools', requireMenu('inventory.overview', 'inventory.planning_dashboard'), async (c) => {
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );
  const logicalCodes = readProjectGroupsFromHono(c);
  const scope = await resolveRequestProjectGroupScope(c);
  const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
    scope,
    logicalCodes,
  });
  if (empty) return emptyPoolsBatchResponse(c, page, pageSize);
  const warehouseCode = c.req.query('warehouse')?.trim() || undefined;
  const skuId = c.req.query('skuId')?.trim() || undefined;
  if (
    skuId &&
    !(await isSkuIdInProjectGroupCategoryFilter(skuId, scope, categoryKeysForFilters(categoryKeys)))
  ) {
    return emptyPoolsBatchResponse(c, page, pageSize);
  }
  const filters = parseSupplyLotExportFilters({
    pool: c.req.query('pool'),
    warehouse: c.req.query('warehouse'),
    q: c.req.query('q'),
    dateUnknown: c.req.query('dateUnknown'),
    productScope: c.req.query('productScope'),
  });
  const lotFilters = {
    pool: filters.pool,
    warehouseCode: warehouseCode ?? filters.warehouseCode,
    skuId,
    q: filters.q,
    dateUnknown: filters.dateUnknown,
    productScope: filters.productScope,
    projectGroupScope: scope,
    categoryKeys: categoryKeysForFilters(categoryKeys),
  };
  const [items, total, dateUnknownCount] = await Promise.all([
    listSupplyLots({ ...lotFilters, limit: pageSize, offset }),
    countSupplyLots(lotFilters),
    countSupplyLots({ ...lotFilters, dateUnknown: true }),
  ]);
  return c.json({ items, total, page, pageSize, dateUnknownCount });
});

inventoryPoolsRoutes.post(
  '/inventory/pools/sync',
  requireMenu('inventory.overview', 'inventory.planning_dashboard'),
  async (c) => {
    const result = await syncInventorySupplyLots();
    return c.json(result);
  },
);

inventoryPoolsRoutes.patch(
  '/inventory/pools/:id',
  requireMenu('inventory.overview', 'inventory.planning_dashboard'),
  async (c) => analysisOnlyResponse(c),
);