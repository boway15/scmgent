import { Hono } from 'hono';
import { requireSuperAdmin } from '../middleware/auth.js';
import { parseListPagination } from '../lib/list-pagination.js';
import {
  createProjectGroup,
  deleteProjectGroup,
  deleteSourceMap,
  listCategoryOptionsForGroup,
  listProjectGroups,
  listSourceMaps,
  listUnmappedSourceKeys,
  mergeProjectGroup,
  replaceSourceMaps,
  searchActiveLogicalProjectGroups,
  syncIdentityMapsFromSkus,
  updateProjectGroup,
  upsertSourceMaps,
} from '../lib/project-groups-service.js';

export const projectGroupRoutes = new Hono();

projectGroupRoutes.get('/project-groups', requireSuperAdmin, async (c) => {
  const status = c.req.query('status');
  const q = c.req.query('q');
  const { page, pageSize } = parseListPagination(c.req.query('page'), c.req.query('pageSize'), 20);
  const result = await listProjectGroups({ status, q, page, pageSize });
  return c.json(result);
});

projectGroupRoutes.get('/project-groups/active-options', requireSuperAdmin, async (c) => {
  const q = c.req.query('q')?.trim();
  const items = await searchActiveLogicalProjectGroups(q || undefined, 200);
  return c.json({ items });
});

projectGroupRoutes.get('/project-groups/unmapped-source-keys', requireSuperAdmin, async (c) => {
  const items = await listUnmappedSourceKeys(200);
  return c.json({ items });
});

projectGroupRoutes.get('/project-groups/source-maps', requireSuperAdmin, async (c) => {
  const projectGroupId = c.req.query('projectGroupId')?.trim();
  const items = await listSourceMaps(projectGroupId || undefined);
  return c.json({ items });
});

projectGroupRoutes.post('/project-groups', requireSuperAdmin, async (c) => {
  const body = await c.req.json<{ name?: string }>();
  try {
    const item = await createProjectGroup({ name: body.name ?? '' });
    return c.json({ item }, 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '创建失败' }, 400);
  }
});

projectGroupRoutes.patch('/project-groups/:id', requireSuperAdmin, async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ name?: string }>();
  try {
    const item = await updateProjectGroup(id, { name: body.name });
    return c.json({ item });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '更新失败' }, 400);
  }
});

projectGroupRoutes.delete('/project-groups/:id', requireSuperAdmin, async (c) => {
  const id = c.req.param('id');
  try {
    const result = await deleteProjectGroup(id);
    return c.json({ ok: true, ...result });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '删除失败' }, 400);
  }
});

projectGroupRoutes.get('/project-groups/:id/category-options', requireSuperAdmin, async (c) => {
  const id = c.req.param('id');
  const q = c.req.query('q');
  try {
    const items = await listCategoryOptionsForGroup(id, q, 300);
    return c.json({ items });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '加载失败' }, 400);
  }
});

projectGroupRoutes.put('/project-groups/:id/source-maps', requireSuperAdmin, async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ sourceKeys?: string[] }>();
  try {
    const result = await replaceSourceMaps(id, body.sourceKeys ?? []);
    return c.json({ ok: true, ...result });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '保存失败' }, 400);
  }
});

projectGroupRoutes.post('/project-groups/:id/merge', requireSuperAdmin, async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ targetId?: string }>();
  if (!body.targetId?.trim()) {
    return c.json({ error: 'targetId 必填' }, 400);
  }
  try {
    await mergeProjectGroup(id, body.targetId.trim());
    return c.json({ ok: true });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '合并失败' }, 400);
  }
});

projectGroupRoutes.post('/project-groups/source-maps', requireSuperAdmin, async (c) => {
  const body = await c.req.json<{
    projectGroupId?: string;
    sourceKeys?: string[];
    note?: string | null;
  }>();
  if (!body.projectGroupId?.trim()) {
    return c.json({ error: 'projectGroupId 必填' }, 400);
  }
  try {
    const written = await upsertSourceMaps({
      projectGroupId: body.projectGroupId.trim(),
      sourceKeys: body.sourceKeys ?? [],
      note: body.note,
    });
    return c.json({ written });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '映射失败' }, 400);
  }
});

projectGroupRoutes.delete('/project-groups/source-maps/:id', requireSuperAdmin, async (c) => {
  const id = c.req.param('id');
  await deleteSourceMap(id);
  return c.json({ ok: true });
});

projectGroupRoutes.post('/project-groups/sync-identity', requireSuperAdmin, async (c) => {
  const result = await syncIdentityMapsFromSkus();
  return c.json(result);
});
