import { Hono } from 'hono';
import {
  resolveLogicalProjectGroupCategoryFilter,
  resolveRequestProjectGroupScope,
} from '../lib/data-scope.js';
import { readProjectGroupsFromHono } from '../lib/project-group-query.js';
import { requireMenu } from '../lib/rbac.js';
import {
  listTransferDetailSnapshotDates,
  listTransferDetailSnapshotPage,
} from '../lib/transfer-detail-snapshot.js';

export const inventoryTransferDetailRoutes = new Hono();

inventoryTransferDetailRoutes.get(
  '/inventory/transfer-detail/dates',
  requireMenu('inventory.overview'),
  async (c) => {
    const items = await listTransferDetailSnapshotDates();
    return c.json({ items });
  },
);

inventoryTransferDetailRoutes.get(
  '/inventory/transfer-detail',
  requireMenu('inventory.overview'),
  async (c) => {
    const shelfRaw = c.req.query('shelf')?.trim().toLowerCase();
    const shelfFilter =
      shelfRaw === 'all' || shelfRaw === 'shelved' || shelfRaw === 'open'
        ? shelfRaw
        : 'open';
    const logicalCodes = readProjectGroupsFromHono(c);
    const scope = await resolveRequestProjectGroupScope(c);
    const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
      scope,
      logicalCodes,
    });
    if (empty) {
      return c.json({
        snapshotDate: c.req.query('date')?.trim() || null,
        columns: [],
        items: [],
        total: 0,
        page: Number(c.req.query('page') ?? 1) || 1,
        pageSize: Number(c.req.query('pageSize') ?? 50) || 50,
        summary: { openQtyRows: 0, shelvedQtyRows: 0 },
      });
    }
    const result = await listTransferDetailSnapshotPage({
      snapshotDate: c.req.query('date')?.trim(),
      q: c.req.query('q')?.trim(),
      shelfFilter,
      page: Number(c.req.query('page') ?? 1) || 1,
      pageSize: Number(c.req.query('pageSize') ?? 50) || 50,
      projectGroupScope: scope,
      categoryKeys: categoryKeys.length ? categoryKeys : undefined,
    });
    return c.json(result);
  },
);