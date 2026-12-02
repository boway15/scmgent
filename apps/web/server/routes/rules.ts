import { and, desc, eq, inArray, isNotNull, max, ne, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { db, projectGroups, ruleParamSets, salesHistoryMonthly, skus, warehouses } from '@scm/db';
import { getCurrentUser, requireRole, type AuthUser } from '../lib/auth-context.js';
import {
  resolveRequestProjectGroupScope,
  skuInProjectGroupScope,
  skuProjectGroupCondition,
} from '../lib/data-scope.js';
import { userHasMenu } from '../lib/rbac.js';
import { validateParamPatch } from '../rules/core/param.js';
import {
  GLOBAL_SCOPE_VALUE,
  resolveParams,
  type ActiveParamSet,
  type RuleScopeType,
} from '../rules/core/resolve.js';
import { loadActiveParamSets } from '../rules/core/store.js';
import { RULE_MODULES, getRuleModule } from '../rules/registry.js';
import { SIMULATION_MAX_SKUS, simulateReplenishment } from '../rules/simulate.js';

export const ruleRoutes = new Hono();

/** 有「规则中心」菜单即可编辑草稿/试算/提交；审批仍仅 super_admin。 */
async function assertCanEditRules(user: AuthUser) {
  if (user.role.code === 'super_admin') return;
  if (await userHasMenu(user, 'system.rules')) return;
  throw new Error('Forbidden');
}

function toActive(row: typeof ruleParamSets.$inferSelect): ActiveParamSet {
  return {
    id: row.id,
    scopeType: row.scopeType as RuleScopeType,
    scopeValue: row.scopeValue,
    params: (row.params ?? {}) as Record<string, unknown>,
    version: row.version,
  };
}

async function pendingForScope(moduleCode: string, scopeType: string, scopeValue: string, exceptId?: string) {
  const filters = [
    eq(ruleParamSets.moduleCode, moduleCode),
    eq(ruleParamSets.scopeType, scopeType),
    eq(ruleParamSets.scopeValue, scopeValue),
    eq(ruleParamSets.status, 'pending_approval'),
  ];
  if (exceptId) filters.push(ne(ruleParamSets.id, exceptId));
  const [row] = await db
    .select({ id: ruleParamSets.id })
    .from(ruleParamSets)
    .where(and(...filters))
    .limit(1);
  return row ?? null;
}

async function assertKnownScope(scopeType: RuleScopeType, scopeValue: string): Promise<string | null> {
  if (scopeType === 'global') return null;
  if (scopeType === 'warehouse') {
    const [row] = await db
      .select({ code: warehouses.code })
      .from(warehouses)
      .where(eq(warehouses.code, scopeValue))
      .limit(1);
    return row ? null : '仓库不存在，请从列表选择';
  }
  if (scopeType === 'project_group') {
    const [group] = await db
      .select({ code: projectGroups.code })
      .from(projectGroups)
      .where(eq(projectGroups.code, scopeValue))
      .limit(1);
    if (group) return null;
    const [sku] = await db
      .select({ id: skus.id })
      .from(skus)
      .where(eq(skus.projectGroup, scopeValue))
      .limit(1);
    return sku ? null : '项目组不存在，请从列表选择';
  }
  return '该作用范围未开放';
}

async function loadSet(moduleCode: string, id: string) {
  const [row] = await db
    .select()
    .from(ruleParamSets)
    .where(and(eq(ruleParamSets.id, id), eq(ruleParamSets.moduleCode, moduleCode)))
    .limit(1);
  return row ?? null;
}

async function guard<T>(fn: () => Promise<T>): Promise<T | Response> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'Forbidden') return new Response(JSON.stringify({ message: '无权限' }), { status: 403 });
    if (msg === 'Unauthorized') return new Response(JSON.stringify({ message: '未登录' }), { status: 401 });
    throw err;
  }
}

ruleRoutes.get('/rules/scope-options', async (c) => {
  const [groups, wh, skuGroups] = await Promise.all([
    db
      .select({ code: projectGroups.code, name: projectGroups.name })
      .from(projectGroups)
      .where(eq(projectGroups.status, 'active'))
      .orderBy(projectGroups.code),
    db
      .select({ code: warehouses.code, name: warehouses.name })
      .from(warehouses)
      .where(eq(warehouses.isActive, true))
      .orderBy(warehouses.sortOrder),
    db
      .selectDistinct({ code: skus.projectGroup })
      .from(skus)
      .where(isNotNull(skus.projectGroup)),
  ]);
  const named = new Map(groups.map((g) => [g.code, g.name]));
  for (const row of skuGroups) {
    const code = row.code?.trim();
    if (code && !named.has(code)) named.set(code, code);
  }
  return c.json({
    projectGroups: [...named.entries()]
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    warehouses: wh,
  });
});

ruleRoutes.get('/rules', (c) =>
  c.json({
    items: RULE_MODULES.map((m) => ({
      code: m.code,
      name: m.name,
      description: m.description,
      version: m.version,
      scopes: m.scopes,
      params: m.params,
    })),
  }),
);

ruleRoutes.get('/rules/:module/param-sets', async (c) => {
  const mod = getRuleModule(c.req.param('module'));
  if (!mod) return c.json({ message: '模块不存在' }, 404);
  const status = c.req.query('status');
  const rows = await db
    .select()
    .from(ruleParamSets)
    .where(
      status
        ? and(eq(ruleParamSets.moduleCode, mod.code), eq(ruleParamSets.status, status))
        : eq(ruleParamSets.moduleCode, mod.code),
    )
    .orderBy(desc(ruleParamSets.updatedAt));
  return c.json({ items: rows });
});

ruleRoutes.get('/rules/:module/resolved', async (c) => {
  const mod = getRuleModule(c.req.param('module'));
  if (!mod) return c.json({ message: '模块不存在' }, 404);
  const sets = await loadActiveParamSets(mod.code);
  let projectGroup = c.req.query('projectGroup') || null;
  const warehouse = c.req.query('warehouse') || null;
  const skuCode = c.req.query('skuCode')?.trim();
  if (skuCode) {
    const [sku] = await db
      .select({ projectGroup: skus.projectGroup, code: skus.code })
      .from(skus)
      .where(eq(skus.code, skuCode))
      .limit(1);
    if (!sku) return c.json({ message: 'SKU 不存在' }, 404);
    projectGroup = sku.projectGroup;
  }
  const resolved = resolveParams(mod.params, sets, { projectGroup, warehouse });
  return c.json({ ...resolved, projectGroup, warehouse, skuCode: skuCode || null });
});

ruleRoutes.post('/rules/:module/param-sets', async (c) => {
  const result = await guard(async () => {
    const user = await getCurrentUser(c);
    await assertCanEditRules(user);
    const mod = getRuleModule(c.req.param('module'));
    if (!mod) return c.json({ message: '模块不存在' }, 404);
    const body = await c.req.json<{ scopeType: RuleScopeType; scopeValue?: string; params: unknown; note?: string }>();
    if (!mod.scopes.includes(body.scopeType)) return c.json({ message: '该作用范围未开放' }, 400);
    const scopeValue = body.scopeType === 'global' ? GLOBAL_SCOPE_VALUE : body.scopeValue?.trim();
    if (!scopeValue) return c.json({ message: '缺少作用范围值' }, 400);
    if (!body.note?.trim()) return c.json({ message: '请填写修改说明' }, 400);
    const scopeError = await assertKnownScope(body.scopeType, scopeValue);
    if (scopeError) return c.json({ message: scopeError }, 400);
    if (await pendingForScope(mod.code, body.scopeType, scopeValue)) {
      return c.json({ message: '该作用范围已有待审批版本，请先处理后再新建' }, 409);
    }
    const checked = validateParamPatch(mod.params, body.params);
    if (!checked.ok) return c.json({ message: checked.errors.join('；') }, 400);
    const [{ v }] = await db
      .select({ v: max(ruleParamSets.version) })
      .from(ruleParamSets)
      .where(
        and(
          eq(ruleParamSets.moduleCode, mod.code),
          eq(ruleParamSets.scopeType, body.scopeType),
          eq(ruleParamSets.scopeValue, scopeValue),
        ),
      );
    const [row] = await db
      .insert(ruleParamSets)
      .values({
        moduleCode: mod.code,
        scopeType: body.scopeType,
        scopeValue,
        params: checked.value,
        version: (v ?? 0) + 1,
        status: 'draft',
        note: body.note.trim(),
        createdBy: user.id,
      })
      .returning();
    return c.json(row, 201);
  });
  return result;
});

ruleRoutes.patch('/rules/:module/param-sets/:id', async (c) =>
  guard(async () => {
    const user = await getCurrentUser(c);
    await assertCanEditRules(user);
    const mod = getRuleModule(c.req.param('module'));
    if (!mod) return c.json({ message: '模块不存在' }, 404);
    const row = await loadSet(mod.code, c.req.param('id'));
    if (!row) return c.json({ message: '参数集不存在' }, 404);
    if (row.status !== 'draft') return c.json({ message: '只有草稿可以编辑' }, 409);
    const body = await c.req.json<{ params?: unknown; note?: string }>();
    const patch: Partial<typeof ruleParamSets.$inferInsert> = { updatedAt: new Date(), simulatedAt: null };
    if (body.params !== undefined) {
      const checked = validateParamPatch(mod.params, body.params);
      if (!checked.ok) return c.json({ message: checked.errors.join('；') }, 400);
      patch.params = checked.value;
    }
    if (body.note !== undefined) patch.note = body.note.trim();
    const [updated] = await db.update(ruleParamSets).set(patch).where(eq(ruleParamSets.id, row.id)).returning();
    return c.json(updated);
  }),
);

ruleRoutes.post('/rules/:module/param-sets/:id/simulate', async (c) =>
  guard(async () => {
    const user = await getCurrentUser(c);
    await assertCanEditRules(user);
    const mod = getRuleModule(c.req.param('module'));
    if (!mod || mod.code !== 'replenishment') return c.json({ message: '该模块暂不支持试算' }, 400);
    const row = await loadSet(mod.code, c.req.param('id'));
    if (!row) return c.json({ message: '参数集不存在' }, 404);
    if (row.status !== 'draft') return c.json({ message: '只有草稿可以试算' }, 409);
    const body = await c.req.json<{ skuCodes?: string[]; projectGroup?: string }>().catch(() => ({}));
    const codes = (body as { skuCodes?: string[] }).skuCodes?.map((s) => s.trim()).filter(Boolean) ?? [];
    const projectGroup = (body as { projectGroup?: string }).projectGroup?.trim();
    if (!codes.length && !projectGroup) return c.json({ message: '请指定 SKU 或项目组' }, 400);
    const projectGroupScope = await resolveRequestProjectGroupScope(c);
    if (
      projectGroup &&
      projectGroupScope.mode === 'restricted' &&
      !skuInProjectGroupScope(projectGroup, projectGroupScope)
    ) {
      return c.json({ message: '无权试算该项目组' }, 403);
    }
    const scopeCond = skuProjectGroupCondition(projectGroupScope);
    const skuConds = [
      eq(skus.isActive, true),
      codes.length ? inArray(skus.code, codes) : eq(skus.projectGroup, projectGroup!),
    ];
    if (scopeCond) skuConds.push(scopeCond);
    const whereSku = and(...skuConds);
    const [{ matchedCount }] = await db
      .select({ matchedCount: sql<number>`count(*)::int` })
      .from(skus)
      .where(whereSku);
    const skuRows = await db
      .select({ id: skus.id })
      .from(skus)
      .leftJoin(salesHistoryMonthly, eq(salesHistoryMonthly.skuId, skus.id))
      .where(whereSku)
      .groupBy(skus.id)
      .orderBy(desc(sql`coalesce(sum(${salesHistoryMonthly.qtySold}), 0)`), skus.code)
      .limit(SIMULATION_MAX_SKUS);
    if (!skuRows.length) return c.json({ message: '没有匹配的在售 SKU' }, 400);
    const capturedUpdatedAt =
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt);
    const result = await simulateReplenishment({ draft: toActive(row), skuIds: skuRows.map((r) => r.id) });
    const [stamped] = await db
      .update(ruleParamSets)
      .set({ simulatedAt: new Date() })
      .where(
        and(
          eq(ruleParamSets.id, row.id),
          eq(ruleParamSets.status, 'draft'),
          sql`date_trunc('milliseconds', ${ruleParamSets.updatedAt}) = ${capturedUpdatedAt}::timestamptz`,
        ),
      )
      .returning();
    if (!stamped) return c.json({ message: '草稿已变更，请重新试算' }, 409);
    return c.json({
      ...result,
      skuCount: skuRows.length,
      matchedCount,
      truncated: matchedCount > skuRows.length,
      maxSkus: SIMULATION_MAX_SKUS,
    });
  }),
);

ruleRoutes.post('/rules/:module/param-sets/:id/submit', async (c) =>
  guard(async () => {
    const user = await getCurrentUser(c);
    await assertCanEditRules(user);
    const mod = getRuleModule(c.req.param('module'));
    if (!mod) return c.json({ message: '模块不存在' }, 404);
    const row = await loadSet(mod.code, c.req.param('id'));
    if (!row) return c.json({ message: '参数集不存在' }, 404);
    if (row.status !== 'draft') return c.json({ message: '只有草稿可以提交' }, 409);
    if (mod.code === 'replenishment' && !row.simulatedAt) return c.json({ message: '请先试算再提交' }, 409);
    if (await pendingForScope(mod.code, row.scopeType, row.scopeValue, row.id)) {
      return c.json({ message: '该作用范围已有待审批版本' }, 409);
    }
    const submitWhere = [
      eq(ruleParamSets.id, row.id),
      eq(ruleParamSets.status, 'draft'),
    ];
    if (mod.code === 'replenishment') submitWhere.push(isNotNull(ruleParamSets.simulatedAt));
    const [updated] = await db
      .update(ruleParamSets)
      .set({ status: 'pending_approval', updatedAt: new Date() })
      .where(and(...submitWhere))
      .returning();
    if (!updated) return c.json({ message: '草稿已变更，请重新试算' }, 409);
    return c.json(updated);
  }),
);

ruleRoutes.post('/rules/:module/param-sets/:id/approve', async (c) =>
  guard(async () => {
    const user = await getCurrentUser(c);
    requireRole(user);
    const mod = getRuleModule(c.req.param('module'));
    if (!mod) return c.json({ message: '模块不存在' }, 404);
    const row = await loadSet(mod.code, c.req.param('id'));
    if (!row) return c.json({ message: '参数集不存在' }, 404);
    if (row.status !== 'pending_approval') return c.json({ message: '只有待审批的参数集可以审批' }, 409);
    const now = new Date();
    let updated: typeof ruleParamSets.$inferSelect | undefined;
    try {
      updated = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ id: ruleParamSets.id })
          .from(ruleParamSets)
          .where(and(eq(ruleParamSets.id, row.id), eq(ruleParamSets.status, 'pending_approval')))
          .for('update');
        if (!locked) return undefined;

        await tx
          .update(ruleParamSets)
          .set({ status: 'archived', updatedAt: now })
          .where(
            and(
              eq(ruleParamSets.moduleCode, row.moduleCode),
              eq(ruleParamSets.scopeType, row.scopeType),
              eq(ruleParamSets.scopeValue, row.scopeValue),
              eq(ruleParamSets.status, 'active'),
            ),
          );
        const [r] = await tx
          .update(ruleParamSets)
          .set({ status: 'active', approvedBy: user.id, approvedAt: now, activatedAt: now, updatedAt: now })
          .where(and(eq(ruleParamSets.id, row.id), eq(ruleParamSets.status, 'pending_approval')))
          .returning();
        if (!r) throw new Error('参数集状态已变更');
        return r;
      });
    } catch (err) {
      if (err instanceof Error && err.message === '参数集状态已变更') {
        return c.json({ message: '参数集状态已变更' }, 409);
      }
      throw err;
    }
    if (!updated) return c.json({ message: '参数集状态已变更' }, 409);
    return c.json(updated);
  }),
);

ruleRoutes.post('/rules/:module/param-sets/:id/reject', async (c) =>
  guard(async () => {
    const user = await getCurrentUser(c);
    requireRole(user);
    const mod = getRuleModule(c.req.param('module'));
    if (!mod) return c.json({ message: '模块不存在' }, 404);
    const row = await loadSet(mod.code, c.req.param('id'));
    if (!row) return c.json({ message: '参数集不存在' }, 404);
    if (row.status !== 'pending_approval') return c.json({ message: '只有待审批的参数集可以驳回' }, 409);
    const body = await c.req.json<{ reviewNote?: string }>().catch(() => ({}));
    const reviewNote = (body as { reviewNote?: string }).reviewNote?.trim();
    if (!reviewNote) return c.json({ message: '请填写驳回原因' }, 400);
    const [updated] = await db
      .update(ruleParamSets)
      .set({ status: 'draft', reviewNote, simulatedAt: null, updatedAt: new Date() })
      .where(eq(ruleParamSets.id, row.id))
      .returning();
    return c.json(updated);
  }),
);

ruleRoutes.post('/rules/:module/param-sets/:id/restore', async (c) =>
  guard(async () => {
    const user = await getCurrentUser(c);
    await assertCanEditRules(user);
    const mod = getRuleModule(c.req.param('module'));
    if (!mod) return c.json({ message: '模块不存在' }, 404);
    const row = await loadSet(mod.code, c.req.param('id'));
    if (!row) return c.json({ message: '参数集不存在' }, 404);
    if (row.status !== 'archived') return c.json({ message: '只能从历史版本恢复' }, 409);
    const [{ v }] = await db
      .select({ v: max(ruleParamSets.version) })
      .from(ruleParamSets)
      .where(
        and(
          eq(ruleParamSets.moduleCode, row.moduleCode),
          eq(ruleParamSets.scopeType, row.scopeType),
          eq(ruleParamSets.scopeValue, row.scopeValue),
        ),
      );
    const [created] = await db
      .insert(ruleParamSets)
      .values({
        moduleCode: row.moduleCode,
        scopeType: row.scopeType,
        scopeValue: row.scopeValue,
        params: row.params,
        version: (v ?? 0) + 1,
        status: 'draft',
        note: `恢复自 v${row.version}`,
        createdBy: user.id,
      })
      .returning();
    return c.json(created, 201);
  }),
);
