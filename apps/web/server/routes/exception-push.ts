import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  db,
  exceptionPushLedger,
  exceptionPushLogs,
  exceptionPushRules,
  exceptionPushSettings,
  feishuPushTargets,
  users,
} from '@scm/db';
import { requireMenu } from '../lib/rbac.js';
import { listBotChats, listChatMembers } from '../integrations/feishu.js';
import {
  runExceptionOrderPush,
  simulateExceptionPushDraft,
  type RuleDraftInput,
} from '../lib/exception-push/runner.js';
import {
  listExceptionSourceMeta,
  queryExceptionOrderSnapshots,
  syncExceptionOrderSnapshots,
} from '../lib/exception-push/snapshot.js';
import {
  EXCEPTION_PUSH_SOURCES,
  type ExceptionSourceKey,
} from '../lib/exception-push/sources.js';

const menu = requireMenu('logistics.exception_push');

export const exceptionPushRoutes = new Hono();

// 不能用 use('*')。挂到 app.route('/api') 后会变成全站 /api/*，没有该菜单的用户访问预测、商品等接口也会 403。
exceptionPushRoutes.use('/logistics/exception-push/*', menu);

exceptionPushRoutes.get('/logistics/exception-push/settings', async (c) => {
  const [settings] = await db.select().from(exceptionPushSettings).limit(1);
  return c.json({ settings: settings ?? null, sources: EXCEPTION_PUSH_SOURCES });
});

exceptionPushRoutes.patch('/logistics/exception-push/settings', async (c) => {
  const body = (await c.req.json()) as Partial<{
    baseAppToken: string;
    testChatId: string;
    testChatName: string;
    globalTestMode: boolean;
    selfClearAccounts: string[];
    countryWarehouseRules: Record<string, unknown>;
  }>;
  const [existing] = await db.select().from(exceptionPushSettings).limit(1);
  if (!existing) return c.json({ message: 'settings missing' }, 404);
  const [updated] = await db
    .update(exceptionPushSettings)
    .set({
      baseAppToken: body.baseAppToken?.trim() || existing.baseAppToken,
      testChatId: body.testChatId?.trim() || existing.testChatId,
      testChatName: body.testChatName?.trim() || existing.testChatName,
      globalTestMode:
        typeof body.globalTestMode === 'boolean' ? body.globalTestMode : existing.globalTestMode,
      selfClearAccounts: body.selfClearAccounts ?? existing.selfClearAccounts,
      countryWarehouseRules: body.countryWarehouseRules ?? existing.countryWarehouseRules,
      updatedAt: new Date(),
    })
    .where(eq(exceptionPushSettings.id, existing.id))
    .returning();
  return c.json({ settings: updated });
});

// ==================== 数据层：只读快照看板与元数据 ====================

exceptionPushRoutes.get('/logistics/exception-push/sources/meta', async (c) => {
  const sources = await listExceptionSourceMeta();
  return c.json({ sources });
});

exceptionPushRoutes.post('/logistics/exception-push/snapshots/sync', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { sourceKeys?: ExceptionSourceKey[] };
  const result = await syncExceptionOrderSnapshots({ sourceKeys: body.sourceKeys });
  return c.json(result);
});

exceptionPushRoutes.get('/logistics/exception-push/snapshots', async (c) => {
  const sourcesParam = c.req.query('sources')?.trim();
  const sourceKeys = sourcesParam
    ? sourcesParam
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const result = await queryExceptionOrderSnapshots({
    sourceKeys,
    statusMode: c.req.query('statusMode') ?? 'pending',
    platform: c.req.query('platform'),
    site: c.req.query('site'),
    country: c.req.query('country'),
    warehouse: c.req.query('warehouse'),
    team: c.req.query('team'),
    q: c.req.query('q'),
    page: Number(c.req.query('page') ?? 1),
    pageSize: Number(c.req.query('pageSize') ?? 30),
  });
  return c.json(result);
});

// ==================== 配置层：推送规则 CRUD 与实时试算 ====================

exceptionPushRoutes.get('/logistics/exception-push/rules', async (c) => {
  const items = await db
    .select()
    .from(exceptionPushRules)
    .orderBy(asc(exceptionPushRules.priority), asc(exceptionPushRules.createdAt));
  return c.json({ items });
});

exceptionPushRoutes.post('/logistics/exception-push/rules', async (c) => {
  const body = (await c.req.json()) as Record<string, unknown>;
  const name = String(body.name ?? '').trim();
  const sourceTableKey = String(body.sourceTableKey ?? '').trim() as ExceptionSourceKey;
  if (!name) return c.json({ message: '请填写规则名称' }, 400);
  const sourceDef = EXCEPTION_PUSH_SOURCES[sourceTableKey];
  if (!sourceDef) return c.json({ message: '请选择有效的数据源' }, 400);

  const code =
    String(body.code ?? '').trim() ||
    `rule_${sourceTableKey}_${Date.now().toString(36)}`;

  const [created] = await db
    .insert(exceptionPushRules)
    .values({
      code,
      name,
      description: body.description != null ? String(body.description) : null,
      sourceTableKey,
      sourceTableId: sourceDef.tableId,
      sourceViewId: body.sourceViewId ? String(body.sourceViewId) : null,
      matchMode: String(body.matchMode ?? 'independent'),
      priority: Number(body.priority ?? 100),
      filterAst: (body.filterAst as Record<string, unknown>) ?? { op: 'and', children: [] },
      routingMode: String(body.routingMode ?? 'static'),
      routingConfig: (body.routingConfig as Record<string, unknown>) ?? {},
      aggregationMode: String(body.aggregationMode ?? 'detail_list'),
      aggregationConfig: (body.aggregationConfig as Record<string, unknown>) ?? {},
      cardTemplate: (body.cardTemplate as Record<string, unknown>) ?? { includeBaseLink: true },
      scheduleType: String(body.scheduleType ?? 'interval'),
      scheduleConfig: (body.scheduleConfig as Record<string, unknown>) ?? { minutes: 60 },
      cooldownHours: String(body.cooldownHours ?? 24),
      cardFields: Array.isArray(body.cardFields) ? (body.cardFields as string[]) : [],
      runMode: String(body.runMode ?? 'test'),
    })
    .returning();
  return c.json({ item: created }, 201);
});

exceptionPushRoutes.patch('/logistics/exception-push/rules/:id', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json()) as Record<string, unknown>;
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  for (const key of [
    'name',
    'description',
    'sourceTableKey',
    'sourceViewId',
    'matchMode',
    'priority',
    'filterAst',
    'routingMode',
    'routingConfig',
    'aggregationMode',
    'aggregationConfig',
    'cardTemplate',
    'scheduleType',
    'scheduleConfig',
    'cooldownHours',
    'cardFields',
    'runMode',
  ] as const) {
    if (key in body) patch[key] = body[key];
  }
  if (typeof body.sourceTableKey === 'string' && body.sourceTableKey in EXCEPTION_PUSH_SOURCES) {
    patch.sourceTableId =
      EXCEPTION_PUSH_SOURCES[body.sourceTableKey as ExceptionSourceKey].tableId;
  }
  if ('cooldownHours' in body && body.cooldownHours != null) {
    patch.cooldownHours = String(body.cooldownHours);
  }
  const [updated] = await db
    .update(exceptionPushRules)
    .set(patch)
    .where(eq(exceptionPushRules.id, id))
    .returning();
  if (!updated) return c.json({ message: 'rule not found' }, 404);
  return c.json({ item: updated });
});

exceptionPushRoutes.delete('/logistics/exception-push/rules/:id', async (c) => {
  const id = c.req.param('id');
  const [deleted] = await db
    .delete(exceptionPushRules)
    .where(eq(exceptionPushRules.id, id))
    .returning();
  if (!deleted) return c.json({ message: 'rule not found' }, 404);
  return c.json({ deleted: true, id });
});

exceptionPushRoutes.post('/logistics/exception-push/rules/:id/duplicate', async (c) => {
  const id = c.req.param('id');
  const [origin] = await db
    .select()
    .from(exceptionPushRules)
    .where(eq(exceptionPushRules.id, id))
    .limit(1);
  if (!origin) return c.json({ message: 'rule not found' }, 404);

  const [copy] = await db
    .insert(exceptionPushRules)
    .values({
      code: `${origin.code}_copy_${Date.now().toString(36)}`,
      name: `${origin.name}（副本）`,
      description: origin.description,
      sourceTableKey: origin.sourceTableKey,
      sourceTableId: origin.sourceTableId,
      sourceViewId: origin.sourceViewId,
      matchMode: origin.matchMode,
      priority: origin.priority + 1,
      filterAst: origin.filterAst,
      routingMode: origin.routingMode,
      routingConfig: origin.routingConfig,
      aggregationMode: origin.aggregationMode,
      aggregationConfig: origin.aggregationConfig,
      cardTemplate: origin.cardTemplate,
      scheduleType: origin.scheduleType,
      scheduleConfig: origin.scheduleConfig,
      cooldownHours: origin.cooldownHours,
      cardFields: origin.cardFields,
      runMode: 'test',
    })
    .returning();
  return c.json({ item: copy }, 201);
});

exceptionPushRoutes.post('/logistics/exception-push/rules/simulate', async (c) => {
  const body = (await c.req.json()) as RuleDraftInput;
  const result = await simulateExceptionPushDraft(body);
  return c.json(result);
});

exceptionPushRoutes.post('/logistics/exception-push/rules/:id/test-push', async (c) => {
  const id = c.req.param('id');
  const result = await runExceptionOrderPush({
    dryRun: false,
    force: true,
    ruleIds: [id],
    triggerMode: 'manual',
    ignoreCooldown: true,
  });
  return c.json(result);
});

// ==================== 通讯录：飞书群与人员 ====================

exceptionPushRoutes.get('/logistics/exception-push/targets', async (c) => {
  const items = await db
    .select()
    .from(feishuPushTargets)
    .orderBy(feishuPushTargets.targetType, feishuPushTargets.name);
  return c.json({ items });
});

exceptionPushRoutes.post('/logistics/exception-push/targets/sync-chats', async (c) => {
  const chats = await listBotChats();
  const now = new Date();
  for (const chat of chats) {
    const existing = await db
      .select()
      .from(feishuPushTargets)
      .where(
        and(eq(feishuPushTargets.targetType, 'chat'), eq(feishuPushTargets.feishuId, chat.chatId)),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(feishuPushTargets)
        .set({ name: chat.name, syncedAt: now, isActive: true, updatedAt: now })
        .where(eq(feishuPushTargets.id, existing[0].id));
    } else {
      await db.insert(feishuPushTargets).values({
        targetType: 'chat',
        feishuId: chat.chatId,
        name: chat.name,
        isActive: true,
        syncedAt: now,
      });
    }
  }
  const items = await db
    .select()
    .from(feishuPushTargets)
    .where(eq(feishuPushTargets.targetType, 'chat'));
  return c.json({ synced: chats.length, items });
});

/** 从机器人所在群拉取成员 open_id，写入个人推送目标 */
exceptionPushRoutes.post('/logistics/exception-push/targets/sync-chat-members', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { chatIds?: string[] };
  const chats = await db
    .select()
    .from(feishuPushTargets)
    .where(eq(feishuPushTargets.targetType, 'chat'));

  const selected = body.chatIds?.length
    ? chats.filter((c) => body.chatIds!.includes(c.feishuId))
    : chats;

  const now = new Date();
  let upserted = 0;
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const chat of selected) {
    try {
      const members = await listChatMembers(chat.feishuId);
      for (const m of members) {
        if (seen.has(m.openId)) continue;
        seen.add(m.openId);
        const existing = await db
          .select()
          .from(feishuPushTargets)
          .where(
            and(eq(feishuPushTargets.targetType, 'user'), eq(feishuPushTargets.feishuId, m.openId)),
          )
          .limit(1);
        if (existing[0]) {
          await db
            .update(feishuPushTargets)
            .set({
              name: m.name,
              aliases: Array.from(
                new Set([...(existing[0].aliases ?? []), m.name, `来自群:${chat.name}`]),
              ),
              syncedAt: now,
              isActive: true,
              updatedAt: now,
            })
            .where(eq(feishuPushTargets.id, existing[0].id));
        } else {
          await db.insert(feishuPushTargets).values({
            targetType: 'user',
            feishuId: m.openId,
            name: m.name,
            aliases: [m.name, `来自群:${chat.name}`],
            isActive: true,
            syncedAt: now,
          });
        }
        upserted += 1;
      }
    } catch (err) {
      errors.push(`${chat.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const items = await db
    .select()
    .from(feishuPushTargets)
    .where(eq(feishuPushTargets.targetType, 'user'));
  return c.json({
    scannedChats: selected.length,
    upserted,
    userCount: items.length,
    errors,
    items,
  });
});

exceptionPushRoutes.post('/logistics/exception-push/targets/users-from-login', async (c) => {
  const loginUsers = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      feishuUserId: users.feishuUserId,
    })
    .from(users);
  const now = new Date();
  let upserted = 0;
  for (const u of loginUsers) {
    const openId = u.feishuUserId?.trim();
    if (!openId) continue;
    const existing = await db
      .select()
      .from(feishuPushTargets)
      .where(and(eq(feishuPushTargets.targetType, 'user'), eq(feishuPushTargets.feishuId, openId)))
      .limit(1);
    if (existing[0]) {
      await db
        .update(feishuPushTargets)
        .set({
          name: u.name,
          email: u.email,
          syncedAt: now,
          isActive: true,
          updatedAt: now,
        })
        .where(eq(feishuPushTargets.id, existing[0].id));
    } else {
      await db.insert(feishuPushTargets).values({
        targetType: 'user',
        feishuId: openId,
        name: u.name,
        email: u.email,
        aliases: [u.name],
        isActive: true,
        syncedAt: now,
      });
    }
    upserted += 1;
  }
  return c.json({ upserted });
});

exceptionPushRoutes.post('/logistics/exception-push/targets', async (c) => {
  const body = (await c.req.json()) as {
    targetType: 'chat' | 'user';
    feishuId: string;
    name: string;
    aliases?: string[];
    email?: string;
  };
  if (!body.feishuId?.trim() || !body.name?.trim()) {
    return c.json({ message: 'feishuId and name required' }, 400);
  }
  const [item] = await db
    .insert(feishuPushTargets)
    .values({
      targetType: body.targetType === 'user' ? 'user' : 'chat',
      feishuId: body.feishuId.trim(),
      name: body.name.trim(),
      aliases: body.aliases ?? [],
      email: body.email ?? null,
      isActive: true,
      syncedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning();
  if (!item) {
    const [existing] = await db
      .select()
      .from(feishuPushTargets)
      .where(
        and(
          eq(feishuPushTargets.targetType, body.targetType === 'user' ? 'user' : 'chat'),
          eq(feishuPushTargets.feishuId, body.feishuId.trim()),
        ),
      )
      .limit(1);
    return c.json({ item: existing });
  }
  return c.json({ item });
});

exceptionPushRoutes.patch('/logistics/exception-push/targets/:id', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json()) as Partial<{
    name: string;
    aliases: string[];
    email: string;
    isActive: boolean;
    feishuId: string;
  }>;
  const [updated] = await db
    .update(feishuPushTargets)
    .set({
      ...(body.name != null ? { name: body.name } : {}),
      ...(body.aliases != null ? { aliases: body.aliases } : {}),
      ...(body.email != null ? { email: body.email } : {}),
      ...(typeof body.isActive === 'boolean' ? { isActive: body.isActive } : {}),
      ...(body.feishuId != null ? { feishuId: body.feishuId } : {}),
      updatedAt: new Date(),
    })
    .where(eq(feishuPushTargets.id, id))
    .returning();
  if (!updated) return c.json({ message: 'not found' }, 404);
  return c.json({ item: updated });
});

// ==================== 执行记录与防打扰冷却 ====================

/** drizzle/pg 偶发把 jsonb 写成 JSON 字符串，读出时再解一层 */
function unwrapJsonbRecord(value: unknown): Record<string, unknown> | null {
  if (value == null) return null;
  let cur: unknown = value;
  for (let i = 0; i < 2; i += 1) {
    if (typeof cur === 'string') {
      try {
        cur = JSON.parse(cur);
        continue;
      } catch {
        return null;
      }
    }
    break;
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur)
    ? (cur as Record<string, unknown>)
    : null;
}

exceptionPushRoutes.get('/logistics/exception-push/logs', async (c) => {
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 60)));
  const rows = await db
    .select()
    .from(exceptionPushLogs)
    .orderBy(desc(exceptionPushLogs.createdAt))
    .limit(limit);
  const items = rows.map((row) => ({
    ...row,
    previewPayload: unwrapJsonbRecord(row.previewPayload) ?? row.previewPayload,
  }));
  return c.json({ items });
});

exceptionPushRoutes.get('/logistics/exception-push/ledger', async (c) => {
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 100)));
  const items = await db
    .select()
    .from(exceptionPushLedger)
    .orderBy(desc(exceptionPushLedger.lastPushedAt))
    .limit(limit);
  return c.json({ items });
});

exceptionPushRoutes.post('/logistics/exception-push/ledger/:id/reset-cooldown', async (c) => {
  const id = c.req.param('id');
  const [updated] = await db
    .update(exceptionPushLedger)
    .set({
      lastPushedAt: new Date(0),
      status: 'open',
      updatedAt: new Date(),
    })
    .where(eq(exceptionPushLedger.id, id))
    .returning();
  if (!updated) return c.json({ message: 'not found' }, 404);
  return c.json({ item: updated });
});

exceptionPushRoutes.post('/logistics/exception-push/ledger/reset-batch', async (c) => {
  const body = (await c.req.json()) as { ids?: string[] };
  if (!body.ids?.length) return c.json({ updated: 0 });
  const rows = await db
    .update(exceptionPushLedger)
    .set({ lastPushedAt: new Date(0), status: 'open', updatedAt: new Date() })
    .where(inArray(exceptionPushLedger.id, body.ids))
    .returning({ id: exceptionPushLedger.id });
  return c.json({ updated: rows.length });
});

exceptionPushRoutes.post('/logistics/exception-push/dry-run', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    ruleCodes?: string[];
    ruleIds?: string[];
  };
  const result = await runExceptionOrderPush({
    dryRun: true,
    force: true,
    ruleCodes: body.ruleCodes,
    ruleIds: body.ruleIds,
    triggerMode: 'dry_run',
  });
  return c.json(result);
});

exceptionPushRoutes.post('/logistics/exception-push/run', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    ruleCodes?: string[];
    ruleIds?: string[];
    force?: boolean;
    ignoreCooldown?: boolean;
  };
  const result = await runExceptionOrderPush({
    dryRun: false,
    force: body.force !== false,
    ruleCodes: body.ruleCodes,
    ruleIds: body.ruleIds,
    ignoreCooldown: Boolean(body.ignoreCooldown),
    triggerMode: 'manual',
  });
  return c.json(result);
});
