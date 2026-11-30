import { Hono } from 'hono';
import { requireMenu } from '../lib/rbac.js';
import { analysisOnlyResponse } from '../lib/analysis-only.js';
import {
  isSkuIdInProjectGroupCategoryFilter,
  resolveLogicalProjectGroupCategoryFilter,
  resolveRequestProjectGroupScope,
} from '../lib/data-scope.js';
import { readProjectGroupsFromHono } from '../lib/project-group-query.js';
import {
  countOpenUnallocatedLots,
  listUnallocatedSupply,
  sumOpenUnallocatedQtyFiltered,
} from '../lib/inventory-dest-allocation-store.js';
import { parseListPagination } from '../lib/list-pagination.js';
import { parseProductScope } from '../lib/planning-accessory-filter.js';

export const inventoryUnallocatedRoutes = new Hono();

function categoryKeysForFilters(categoryKeys: string[]) {
  return categoryKeys.length ? categoryKeys : undefined;
}

inventoryUnallocatedRoutes.get(
  '/inventory/unallocated',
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
    if (empty) {
      return c.json({
        items: [],
        total: 0,
        page,
        pageSize,
        count: 0,
        openCount: 0,
        openQty: 0,
      });
    }
    const skuId = c.req.query('skuId')?.trim() || undefined;
    const pool = c.req.query('pool') as 'overseas' | 'in_transit' | 'local' | undefined;
    const q = c.req.query('q')?.trim() || undefined;
    const productScope = parseProductScope(c.req.query('productScope'));
    if (
      skuId &&
      !(await isSkuIdInProjectGroupCategoryFilter(skuId, scope, categoryKeysForFilters(categoryKeys)))
    ) {
      return c.json({
        items: [],
        total: 0,
        page,
        pageSize,
        count: 0,
        openCount: 0,
        openQty: 0,
      });
    }
    const filters = {
      skuId,
      pool: pool || undefined,
      q,
      productScope,
      projectGroupScope: scope,
      categoryKeys: categoryKeysForFilters(categoryKeys),
    };
    const [items, total, openQty] = await Promise.all([
      listUnallocatedSupply({ ...filters, limit: pageSize, offset }),
      countOpenUnallocatedLots(filters),
      sumOpenUnallocatedQtyFiltered(filters),
    ]);
    return c.json({ items, total, page, pageSize, count: total, openCount: total, openQty });
  },
);

inventoryUnallocatedRoutes.post(
  '/inventory/unallocated/:id/assign',
  requireMenu('inventory.overview', 'inventory.planning_dashboard'),
  async (c) => analysisOnlyResponse(c),
);