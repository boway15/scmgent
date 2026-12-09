import { eq, desc, and, or, ilike, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { db, users, roles } from '@scm/db';
import { requireSuperAdmin } from '../middleware/auth.js';
import { hashPassword } from '../lib/password.js';
import { writeAuditLog } from '../lib/audit-log.js';
import { clearMenuCache } from '../lib/rbac.js';
import { parseListPagination } from '../lib/list-pagination.js';
import {
  classifyProjectGroupScopeValues,
  listUserProjectGroupScopes,
  replaceUserProjectGroupScopes,
  type DataScopeAssignmentMode,
} from '../lib/data-scope.js';
import { searchActiveLogicalProjectGroups } from '../lib/project-groups-service.js';
import { validateAdminUserNameUpdate } from '../lib/user-name-update.js';

export const userRoutes = new Hono();

userRoutes.get('/users', requireSuperAdmin, async (c) => {
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );
  const q = c.req.query('q')?.trim();
  const where = q
    ? or(
        ilike(users.name, `%${q}%`),
        ilike(users.email, `%${q}%`),
        ilike(users.feishuUserId, `%${q}%`),
      )
    : undefined;

  const base = db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      feishuUserId: users.feishuUserId,
      passwordHash: users.passwordHash,
      isActive: users.isActive,
      createdAt: users.createdAt,
      roleId: users.roleId,
      roleName: roles.name,
      roleCode: roles.code,
    })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .$dynamic();

  const [rows, countRow] = await Promise.all([
    (where ? base.where(where) : base).orderBy(desc(users.createdAt)).limit(pageSize).offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(where),
  ]);

  return c.json({
    items: rows.map(({ passwordHash, ...row }) => ({
      ...row,
      hasPassword: Boolean(passwordHash),
    })),
    total: countRow[0]?.count ?? 0,
    page,
    pageSize,
  });
});

/** 静态路径须在 /users/:id 之前注册，避免被当成 id。返回逻辑项目组 code（权限键）。 */
userRoutes.get('/users/project-groups', requireSuperAdmin, async (c) => {
  const q = c.req.query('q')?.trim();
  const logical = await searchActiveLogicalProjectGroups(q || undefined, 200);
  return c.json({
    items: logical.map((g) => g.code),
    options: logical,
  });
});

userRoutes.patch('/users/:id', requireSuperAdmin, async (c) => {
  const body = await c.req.json<{ roleId?: string; isActive?: boolean; name?: string }>();
  const userId = c.req.param('id');

  if (body.roleId) {
    const [role] = await db.select().from(roles).where(eq(roles.id, body.roleId)).limit(1);
    if (!role) return c.json({ message: 'Role not found' }, 400);
  }

  const [before] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      roleId: users.roleId,
      isActive: users.isActive,
      feishuUserId: users.feishuUserId,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!before) return c.json({ message: 'User not found' }, 404);

  let nextName: string | undefined;
  if (body.name != null) {
    const checked = validateAdminUserNameUpdate(before.feishuUserId, body.name);
    if (!checked.ok) return c.json({ message: checked.message }, 400);
    nextName = checked.name;
  }

  const [row] = await db
    .update(users)
    .set({
      ...(body.roleId != null ? { roleId: body.roleId } : {}),
      ...(body.isActive != null ? { isActive: body.isActive } : {}),
      ...(nextName != null ? { name: nextName } : {}),
    })
    .where(eq(users.id, userId))
    .returning();

  if (!row) return c.json({ message: 'User not found' }, 404);

  clearMenuCache(userId);

  await writeAuditLog(c, {
    action: 'user.update',
    resourceType: 'user',
    resourceId: userId,
    detail: {
      targetEmail: before.email,
      before: { roleId: before.roleId, isActive: before.isActive, name: before.name },
      after: {
        ...(body.roleId != null ? { roleId: body.roleId } : {}),
        ...(body.isActive != null ? { isActive: body.isActive } : {}),
        ...(nextName != null ? { name: nextName } : {}),
      },
    },
  });

  return c.json(row);
});

userRoutes.patch('/users/:id/password', requireSuperAdmin, async (c) => {
  const body = await c.req.json<{ password?: string }>();
  const password = body.password ?? '';
  const userId = c.req.param('id');

  if (password.length < 8) {
    return c.json({ message: '密码至少 8 位' }, 400);
  }

  const [target] = await db
    .select({
      id: users.id,
      email: users.email,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!target) return c.json({ message: 'User not found' }, 404);

  if (!target.passwordHash) {
    return c.json({ message: '该用户非邮箱注册，无法重置密码' }, 400);
  }

  await db
    .update(users)
    .set({ passwordHash: hashPassword(password) })
    .where(eq(users.id, userId));

  await writeAuditLog(c, {
    action: 'user.password_reset',
    resourceType: 'user',
    resourceId: userId,
    detail: { targetEmail: target.email },
  });

  return c.json({ ok: true });
});

userRoutes.get('/users/:id/data-scopes', requireSuperAdmin, async (c) => {
  const userId = c.req.param('id');
  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  if (!target) return c.json({ message: 'User not found' }, 404);

  const stored = await listUserProjectGroupScopes(userId);
  const assignment = classifyProjectGroupScopeValues(stored);
  return c.json({
    dimension: 'project_group',
    projectGroups: assignment.projectGroups,
    mode: assignment.mode,
  });
});

userRoutes.put('/users/:id/data-scopes', requireSuperAdmin, async (c) => {
  const userId = c.req.param('id');
  const body = await c.req.json<{ mode?: string; projectGroups?: string[] }>();
  const [target] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!target) return c.json({ message: 'User not found' }, 404);

  if (body.mode !== 'unset' && body.mode !== 'all' && body.mode !== 'restricted') {
    return c.json({ message: 'mode 须为 unset、all 或 restricted' }, 400);
  }
  const mode: DataScopeAssignmentMode = body.mode;

  const before = classifyProjectGroupScopeValues(await listUserProjectGroupScopes(userId));
  const after = await replaceUserProjectGroupScopes(userId, {
    mode,
    projectGroups: Array.isArray(body.projectGroups) ? body.projectGroups : [],
  });

  await writeAuditLog(c, {
    action: 'user.data_scopes.update',
    resourceType: 'user',
    resourceId: userId,
    detail: {
      targetEmail: target.email,
      before,
      after,
    },
  });

  return c.json({
    dimension: 'project_group',
    projectGroups: after.projectGroups,
    mode: after.mode,
  });
});
