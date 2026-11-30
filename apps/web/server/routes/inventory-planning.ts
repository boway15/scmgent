import { Hono } from 'hono';
import {
  isSkuIdInProjectGroupScope,
  resolveRequestProjectGroupScope,
} from '../lib/data-scope.js';
import { getSkuPlanningView } from '../lib/inventory-planning-service.js';
import { requireMenu } from '../lib/rbac.js';

export const inventoryPlanningRoutes = new Hono();

inventoryPlanningRoutes.get(
  '/inventory/planning/:skuId',
  requireMenu('inventory.planning_dashboard'),
  async (c) => {
    const skuId = c.req.param('skuId');
    if (!skuId) return c.json({ message: 'skuId required' }, 400);
    const projectGroupScope = await resolveRequestProjectGroupScope(c);
    if (!(await isSkuIdInProjectGroupScope(skuId, projectGroupScope))) {
      return c.json({ message: 'SKU or warehouse not found' }, 404);
    }
    const item = await getSkuPlanningView({
      skuId,
      warehouseCode: c.req.query('warehouse')?.trim() || undefined,
      scope: c.req.query('scope')?.trim() || undefined,
    });
    if (!item) return c.json({ message: 'SKU or warehouse not found' }, 404);
    return c.json(item);
  },
);
