import { Hono } from 'hono';
import { getInventoryRiskCountsForScope } from '../lib/alert-action-index.js';
import { resolveRequestProjectGroupScope } from '../lib/data-scope.js';
import { getPlanningDashboard } from '../lib/planning-dashboard.js';
import { getPlanningDemandSource } from '../lib/planning-demand-source.js';
import { requireMenu } from '../lib/rbac.js';
import { parseProductScope } from '../lib/planning-accessory-filter.js';

export const planningDashboardRoutes = new Hono();

planningDashboardRoutes.get(
  '/planning/dashboard/risk',
  requireMenu('inventory.planning_dashboard'),
  async (c) => {
    const projectGroupScope = await resolveRequestProjectGroupScope(c);
    return c.json(
      await getInventoryRiskCountsForScope(
        parseProductScope(c.req.query('productScope')),
        projectGroupScope,
      ),
    );
  },
);

planningDashboardRoutes.get(
  '/planning/demand-source',
  requireMenu('inventory.planning_dashboard', 'data.forecast'),
  async (c) => {
    const projectGroupScope = await resolveRequestProjectGroupScope(c);
    return c.json(await getPlanningDemandSource(projectGroupScope));
  },
);

planningDashboardRoutes.get(
  '/planning/dashboard',
  requireMenu('inventory.planning_dashboard'),
  async (c) => {
    const projectGroupScope = await resolveRequestProjectGroupScope(c);
    return c.json(
      await getPlanningDashboard(
        undefined,
        parseProductScope(c.req.query('productScope')),
        projectGroupScope,
      ),
    );
  },
);
