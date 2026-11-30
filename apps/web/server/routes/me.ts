import { Hono } from 'hono';
import {
  filterLogicalProjectGroupOptions,
  resolveRequestProjectGroupScope,
} from '../lib/data-scope.js';
import { requireMenu } from '../lib/rbac.js';
import { searchActiveLogicalProjectGroups } from '../lib/project-groups-service.js';

export const meRoutes = new Hono();

meRoutes.get('/me/project-groups', requireMenu('inventory.overview'), async (c) => {
  const q = c.req.query('q')?.trim();
  const scope = await resolveRequestProjectGroupScope(c);
  const all = await searchActiveLogicalProjectGroups(q || undefined, 200);
  const items = filterLogicalProjectGroupOptions(all, scope);
  return c.json({ items });
});