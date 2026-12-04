import { eq, desc, and, isNull, or, ilike, inArray, sql, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { db, reorderSuggestions, skus } from '@scm/db';
import { requireMenu } from '../lib/rbac.js';
import { parseListPagination } from '../lib/list-pagination.js';
import {
  compareSuggestionsByAddedDateDesc,
  compareSuggestionsByUrgency,
  filterSuggestionQueue,
} from '../lib/reorder-suggestion-sort.js';
import { parseProductScope, productScopeSql } from '../lib/planning-accessory-filter.js';
import {
  filterRowsByProjectGroupScope,
  resolveLogicalProjectGroupCategoryFilter,
  resolveRequestProjectGroupScope,
  skuCategoryKeysInCondition,
  skuProjectGroupCondition,
} from '../lib/data-scope.js';
import { readProjectGroupsFromHono } from '../lib/project-group-query.js';
import {
  ALERT_STOCKING_BATCH_LIMIT,
  upsertReorderSuggestionFromAlert,
  upsertReorderSuggestionsFromAlerts,
} from '../lib/reorder-from-alert.js';
import {
  mergeXunjieIntoMetrics,
  parseExpectedDeliveryDate,
  parseXunjieDraft,
  type XunjieDraft,
} from '../lib/reorder-xunjie.js';
import { buildXunjieExportWorkbook } from '../lib/reorder-xunjie-export.js';
import { writeAuditLog } from '../lib/audit-log.js';
import { getCurrentUser } from '../lib/auth-context.js';

export const reorderRoutes = new Hono();

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function readSuggestionDateRange(c: Context): { from?: string; to?: string; error?: string } {
  const from = c.req.query('dateFrom')?.trim() || undefined;
  const to = c.req.query('dateTo')?.trim() || undefined;
  if ((from && !ISO_DATE.test(from)) || (to && !ISO_DATE.test(to))) {
    return { error: '日期格式应为 YYYY-MM-DD' };
  }
  if (from && to && from > to) return { error: '开始日期不能晚于结束日期' };
  return { from, to };
}

async function suggestionVisibility(c: Context): Promise<{
  empty: boolean;
  conditions: SQL[];
}> {
  const projectGroupScope = await resolveRequestProjectGroupScope(c);
  const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
    scope: projectGroupScope,
    logicalCodes: readProjectGroupsFromHono(c),
  });
  if (empty) return { empty: true, conditions: [] };
  const scopeCond = skuProjectGroupCondition(projectGroupScope);
  const categoryCond = categoryKeys.length ? skuCategoryKeysInCondition(categoryKeys) : undefined;
  return {
    empty: false,
    conditions: [...(scopeCond ? [scopeCond] : []), ...(categoryCond ? [categoryCond] : [])],
  };
}

function appendAddedDate(conditions: SQL[], range: { from?: string; to?: string }) {
  if (range.from) {
    conditions.push(
      sql`(${reorderSuggestions.generatedAt} AT TIME ZONE 'Asia/Shanghai')::date >= ${range.from}::date`,
    );
  }
  if (range.to) {
    conditions.push(
      sql`(${reorderSuggestions.generatedAt} AT TIME ZONE 'Asia/Shanghai')::date <= ${range.to}::date`,
    );
  }
}

const SKU_QUERY_SPLIT = /[\s,，;；]+/;
const SKU_QUERY_LIMIT = 200;

/** 单个关键词模糊匹配 SKU；多个则按编码精确匹配（忽略大小写）。 */
function skuQueryCondition(raw: string): SQL | undefined {
  const tokens = [
    ...new Set(
      raw
        .split(SKU_QUERY_SPLIT)
        .map((token) => token.trim())
        .filter(Boolean),
    ),
  ].slice(0, SKU_QUERY_LIMIT);
  if (!tokens.length) return undefined;
  if (tokens.length === 1) return ilike(skus.code, `%${tokens[0]}%`);
  return or(...tokens.map((token) => ilike(skus.code, token)))!;
}

function toAddedDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

async function skuVisibleToRequest(c: Context, skuId: string): Promise<boolean> {
  const scope = await resolveRequestProjectGroupScope(c);
  const visible = await filterRowsByProjectGroupScope([{ skuId }], scope);
  return visible.length > 0;
}

reorderRoutes.get('/reorder/suggestions', requireMenu('pmc.suggestion'), async (c) => {
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );
  const status = c.req.query('status')?.trim();
  const queue = c.req.query('queue')?.trim() || 'all';
  const sort = c.req.query('sort')?.trim() || 'added_desc';
  const q = c.req.query('q')?.trim() || c.req.query('sku')?.trim();
  const warehouse = c.req.query('warehouse')?.trim();
  const fulfillmentRegion = c.req.query('fulfillmentRegion')?.trim();
  const platform = c.req.query('platform')?.trim();

  const dateRange = readSuggestionDateRange(c);
  if (dateRange.error) return c.json({ message: dateRange.error }, 400);
  const productScope = parseProductScope(c.req.query('productScope'));
  const visibility = await suggestionVisibility(c);
  if (visibility.empty) {
    return c.json({ items: [], total: 0, page, pageSize });
  }
  const conditions: SQL[] = [
    isNull(reorderSuggestions.supersededAt),
    productScopeSql(productScope),
    ...visibility.conditions,
  ];
  appendAddedDate(conditions, dateRange);
  if (status) {
    conditions.push(
      eq(reorderSuggestions.status, status as 'pending' | 'accepted' | 'ignored'),
    );
  }
  if (warehouse) {
    conditions.push(eq(reorderSuggestions.warehouseCode, warehouse));
  }
  if (fulfillmentRegion) {
    conditions.push(eq(reorderSuggestions.fulfillmentRegion, fulfillmentRegion));
  }
  if (platform) {
    conditions.push(eq(reorderSuggestions.platform, platform));
  }
  if (q) {
    const skuCond = skuQueryCondition(q);
    if (skuCond) conditions.push(skuCond);
  }

  const rows = await db
    .select({
      id: reorderSuggestions.id,
      skuId: reorderSuggestions.skuId,
      skuCode: skus.code,
      skuName: skus.name,
      merchantCode: skus.merchantCode,
      merchantName: skus.merchantName,
      leadTimeDays: skus.leadTimeDays,
      warehouseCode: reorderSuggestions.warehouseCode,
      fulfillmentRegion: reorderSuggestions.fulfillmentRegion,
      platform: reorderSuggestions.platform,
      suggestedQty: reorderSuggestions.suggestedQty,
      suggestedDate: reorderSuggestions.suggestedDate,
      reason: reorderSuggestions.reason,
      healthStatus: reorderSuggestions.healthStatus,
      coverageDays: reorderSuggestions.coverageDays,
      totalLeadDays: reorderSuggestions.totalLeadDays,
      latestOrderDays: reorderSuggestions.latestOrderDays,
      metrics: reorderSuggestions.metrics,
      status: reorderSuggestions.status,
      planId: reorderSuggestions.planId,
      generatedAt: reorderSuggestions.generatedAt,
      supersededAt: reorderSuggestions.supersededAt,
    })
    .from(reorderSuggestions)
    .innerJoin(skus, eq(skus.id, reorderSuggestions.skuId))
    .where(and(...conditions))
    .orderBy(desc(reorderSuggestions.generatedAt))
    .limit(2000);

  const filtered = filterSuggestionQueue(
    rows.map((row) => ({
      ...row,
      metrics:
        row.metrics && typeof row.metrics === 'object' && !Array.isArray(row.metrics)
          ? (row.metrics as Record<string, unknown>)
          : null,
    })),
    queue,
  );
  filtered.sort(
    sort === 'urgency' ? compareSuggestionsByUrgency : compareSuggestionsByAddedDateDesc,
  );

  return c.json({
    items: filtered.slice(offset, offset + pageSize).map((row) => ({
      ...row,
      addedDate: toAddedDate(row.generatedAt),
      exportedAt: typeof row.metrics?.exportedAt === 'string' ? row.metrics.exportedAt : null,
      needsManualConfirm: row.metrics?.needsManualConfirm === true,
      demandGateFlags: Array.isArray(row.metrics?.demandGateFlags)
        ? (row.metrics.demandGateFlags as string[])
        : [],
    })),
    total: filtered.length,
    page,
    pageSize,
  });
});

reorderRoutes.post('/reorder/suggestions/from-alert', requireMenu('pmc.suggestion'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    skuId?: string;
    fulfillmentRegion?: string | null;
  } | null;
  const skuId = body?.skuId?.trim();
  const fulfillmentRegion = body?.fulfillmentRegion?.trim() || null;
  if (!skuId) return c.json({ message: 'skuId 必填' }, 400);
  if (!(await skuVisibleToRequest(c, skuId))) {
    return c.json({ message: '无权操作该项目组的备货建议' }, 403);
  }

  try {
    const result = await upsertReorderSuggestionFromAlert({ skuId, fulfillmentRegion });
    const user = await getCurrentUser(c);
    await writeAuditLog(c, {
      action: result.created
        ? 'reorder_suggestion.create_from_alert'
        : 'reorder_suggestion.refresh_from_alert',
      resourceType: 'reorder_suggestion',
      resourceId: result.id,
      user,
    });
    return c.json(result, result.created ? 201 : 200);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 404) return c.json({ message: (err as Error).message }, 404);
    throw err;
  }
});

reorderRoutes.post('/reorder/suggestions/from-alert/batch', requireMenu('pmc.suggestion'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    items?: Array<{ skuId?: string; fulfillmentRegion?: string | null }>;
  } | null;
  const rawItems = Array.isArray(body?.items) ? body.items : [];
  const items = rawItems
    .map((item) => ({
      skuId: item?.skuId?.trim() ?? '',
      fulfillmentRegion: item?.fulfillmentRegion?.trim() || null,
    }))
    .filter((item) => item.skuId);
  if (!items.length) return c.json({ message: '请选择要加入的 SKU' }, 400);
  if (items.length > ALERT_STOCKING_BATCH_LIMIT) {
    return c.json({ message: `一次最多加入 ${ALERT_STOCKING_BATCH_LIMIT} 条` }, 400);
  }

  const visible = [];
  for (const item of items) {
    if (await skuVisibleToRequest(c, item.skuId)) visible.push(item);
  }
  if (!visible.length) return c.json({ message: '无权操作所选项目组的备货建议' }, 403);

  const result = await upsertReorderSuggestionsFromAlerts(visible);
  const user = await getCurrentUser(c);
  await writeAuditLog(c, {
    action: 'reorder_suggestion.batch_create_from_alert',
    resourceType: 'reorder_suggestion',
    user,
    detail: {
      created: result.created,
      updated: result.updated,
      failed: result.failed.length,
      skipped: items.length - visible.length,
    },
  });
  return c.json({ ...result, skipped: items.length - visible.length });
});

type SuggestionWrite = {
  suggestedQty?: number;
  warehouseCode?: string | null;
  xunjie?: Partial<XunjieDraft>;
};

function buildSuggestionPatch(
  existing: { metrics: unknown },
  body: SuggestionWrite,
): { error?: string; patch: { suggestedQty?: number; warehouseCode?: string | null; metrics?: Record<string, unknown> } } {
  const patch: {
    suggestedQty?: number;
    warehouseCode?: string | null;
    metrics?: Record<string, unknown>;
  } = {};
  if (body.suggestedQty != null) {
    if (!Number.isFinite(body.suggestedQty) || body.suggestedQty < 0) {
      return { error: '亚马逊备货数量无效', patch };
    }
    patch.suggestedQty = Math.round(body.suggestedQty);
  }
  if (body.warehouseCode !== undefined) {
    patch.warehouseCode = body.warehouseCode?.trim() || null;
  }
  if (body.xunjie) {
    const current = parseXunjieDraft(existing.metrics);
    const nextXunjie = { ...current, ...body.xunjie };
    if (body.xunjie.expectedDeliveryDate !== undefined) {
      nextXunjie.expectedDeliveryDate = parseExpectedDeliveryDate(body.xunjie.expectedDeliveryDate);
    }
    if (body.warehouseCode !== undefined && body.xunjie.destWarehouse === undefined) {
      nextXunjie.destWarehouse = body.warehouseCode?.trim() || current.destWarehouse;
    }
    patch.metrics = mergeXunjieIntoMetrics(existing.metrics, nextXunjie, {
      manuallyEdited: true,
    });
    if (nextXunjie.destWarehouse.trim() && body.warehouseCode === undefined) {
      patch.warehouseCode = nextXunjie.destWarehouse.trim();
    }
  } else if (patch.suggestedQty !== undefined || patch.warehouseCode !== undefined) {
    patch.metrics = mergeXunjieIntoMetrics(existing.metrics, {}, { manuallyEdited: true });
  }
  return { patch };
}

reorderRoutes.post('/reorder/suggestions/batch', requireMenu('pmc.suggestion'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    items?: Array<SuggestionWrite & { id?: string }>;
  } | null;
  const items = body?.items ?? [];
  if (!items.length) return c.json({ message: '没有要保存的行' }, 400);
  if (items.length > 200) return c.json({ message: '一次最多保存 200 行' }, 400);

  const ids = [...new Set(items.map((item) => item.id?.trim()).filter((id): id is string => Boolean(id)))];
  const existingRows = ids.length
    ? await db
        .select({
          id: reorderSuggestions.id,
          skuId: reorderSuggestions.skuId,
          skuCode: skus.code,
          metrics: reorderSuggestions.metrics,
        })
        .from(reorderSuggestions)
        .innerJoin(skus, eq(skus.id, reorderSuggestions.skuId))
        .where(and(inArray(reorderSuggestions.id, ids), isNull(reorderSuggestions.supersededAt)))
    : [];
  const byId = new Map(existingRows.map((row) => [row.id, row]));
  const scope = await resolveRequestProjectGroupScope(c);
  const visible = new Set(
    (await filterRowsByProjectGroupScope(existingRows, scope)).map((row) => row.skuId),
  );

  const errors: Array<{ id: string; skuCode?: string; message: string }> = [];
  let updated = 0;
  const user = await getCurrentUser(c);

  for (const item of items) {
    const id = item.id?.trim() ?? '';
    const existing = id ? byId.get(id) : undefined;
    if (!existing) {
      errors.push({ id, message: '建议不存在' });
      continue;
    }
    if (!visible.has(existing.skuId)) {
      errors.push({ id, skuCode: existing.skuCode, message: '无权修改该项目组的备货建议' });
      continue;
    }
    const built = buildSuggestionPatch(existing, item);
    if (built.error) {
      errors.push({ id, skuCode: existing.skuCode, message: built.error });
      continue;
    }
    if (!Object.keys(built.patch).length) continue;
    await db.update(reorderSuggestions).set(built.patch).where(eq(reorderSuggestions.id, id));
    updated += 1;
    await writeAuditLog(c, {
      action: 'reorder_suggestion.update',
      resourceType: 'reorder_suggestion',
      resourceId: id,
      user,
    });
  }

  return c.json({ updated, errors });
});

reorderRoutes.post('/reorder/suggestions/batch-delete', requireMenu('pmc.suggestion'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as { ids?: string[] } | null;
  const ids = [...new Set((body?.ids ?? []).map((id) => id?.trim()).filter((id): id is string => Boolean(id)))];
  if (!ids.length) return c.json({ message: '请先勾选要删除的行' }, 400);
  if (ids.length > 200) return c.json({ message: '一次最多删除 200 行' }, 400);

  const existingRows = await db
    .select({
      id: reorderSuggestions.id,
      skuId: reorderSuggestions.skuId,
    })
    .from(reorderSuggestions)
    .where(and(inArray(reorderSuggestions.id, ids), isNull(reorderSuggestions.supersededAt)));

  const scope = await resolveRequestProjectGroupScope(c);
  const visibleSkuIds = new Set(
    (await filterRowsByProjectGroupScope(existingRows, scope)).map((row) => row.skuId),
  );
  const deletableIds = existingRows
    .filter((row) => visibleSkuIds.has(row.skuId))
    .map((row) => row.id);

  if (deletableIds.length) {
    await db
      .update(reorderSuggestions)
      .set({ supersededAt: new Date() })
      .where(inArray(reorderSuggestions.id, deletableIds));

    const user = await getCurrentUser(c);
    await writeAuditLog(c, {
      action: 'reorder_suggestion.batch_delete',
      resourceType: 'reorder_suggestion',
      resourceId: deletableIds[0],
      detail: { count: deletableIds.length, ids: deletableIds.slice(0, 20) },
      user,
    });
  }

  return c.json({
    deleted: deletableIds.length,
    skipped: ids.length - deletableIds.length,
  });
});

reorderRoutes.patch('/reorder/suggestions/:id', requireMenu('pmc.suggestion'), async (c) => {
  const id = c.req.param('id')?.trim();
  if (!id) return c.json({ message: '建议不存在' }, 404);
  const body = (await c.req.json().catch(() => null)) as {
    suggestedQty?: number;
    warehouseCode?: string | null;
    xunjie?: Partial<XunjieDraft>;
  } | null;
  if (!body) return c.json({ message: '请求体无效' }, 400);

  const [existing] = await db
    .select({
      id: reorderSuggestions.id,
      skuId: reorderSuggestions.skuId,
      suggestedQty: reorderSuggestions.suggestedQty,
      warehouseCode: reorderSuggestions.warehouseCode,
      metrics: reorderSuggestions.metrics,
    })
    .from(reorderSuggestions)
    .where(and(eq(reorderSuggestions.id, id), isNull(reorderSuggestions.supersededAt)))
    .limit(1);
  if (!existing) return c.json({ message: '建议不存在' }, 404);
  if (!(await skuVisibleToRequest(c, existing.skuId))) {
    return c.json({ message: '无权修改该项目组的备货建议' }, 403);
  }

  const built = buildSuggestionPatch(existing, body);
  if (built.error) return c.json({ message: built.error }, 400);
  const patch = built.patch;

  const [updated] = await db
    .update(reorderSuggestions)
    .set(patch)
    .where(eq(reorderSuggestions.id, id))
    .returning({
      id: reorderSuggestions.id,
      suggestedQty: reorderSuggestions.suggestedQty,
      warehouseCode: reorderSuggestions.warehouseCode,
      metrics: reorderSuggestions.metrics,
      status: reorderSuggestions.status,
    });

  const user = await getCurrentUser(c);
  await writeAuditLog(c, {
    action: 'reorder_suggestion.update',
    resourceType: 'reorder_suggestion',
    resourceId: id,
    user,
  });

  return c.json(updated);
});

reorderRoutes.delete('/reorder/suggestions/:id', requireMenu('pmc.suggestion'), async (c) => {
  const id = c.req.param('id')?.trim();
  if (!id) return c.json({ message: '建议不存在' }, 404);

  const [existing] = await db
    .select({
      id: reorderSuggestions.id,
      skuId: reorderSuggestions.skuId,
    })
    .from(reorderSuggestions)
    .where(and(eq(reorderSuggestions.id, id), isNull(reorderSuggestions.supersededAt)))
    .limit(1);
  if (!existing) return c.json({ message: '建议不存在' }, 404);
  if (!(await skuVisibleToRequest(c, existing.skuId))) {
    return c.json({ message: '无权删除该项目组的备货建议' }, 403);
  }

  await db
    .update(reorderSuggestions)
    .set({ supersededAt: new Date() })
    .where(eq(reorderSuggestions.id, id));

  const user = await getCurrentUser(c);
  await writeAuditLog(c, {
    action: 'reorder_suggestion.delete',
    resourceType: 'reorder_suggestion',
    resourceId: id,
    user,
  });

  return c.json({ ok: true });
});

reorderRoutes.get('/reorder/suggestions/export-xunjie', requireMenu('pmc.suggestion'), async (c) => {
  const idsParam = c.req.query('ids')?.trim();
  const q = c.req.query('q')?.trim() || c.req.query('sku')?.trim();
  const fulfillmentRegion = c.req.query('fulfillmentRegion')?.trim();
  const platform = c.req.query('platform')?.trim();
  const markExported = c.req.query('markExported') !== 'false';
  const dateRange = readSuggestionDateRange(c);
  if (dateRange.error) return c.json({ message: dateRange.error }, 400);
  const productScope = parseProductScope(c.req.query('productScope'));
  const visibility = await suggestionVisibility(c);
  if (visibility.empty) return c.json({ message: '没有可导出的备货建议' }, 400);

  const conditions: SQL[] = [
    isNull(reorderSuggestions.supersededAt),
    productScopeSql(productScope),
    ...visibility.conditions,
  ];
  if (!idsParam) {
    conditions.push(eq(reorderSuggestions.status, 'pending'));
  }
  appendAddedDate(conditions, dateRange);
  if (fulfillmentRegion) conditions.push(eq(reorderSuggestions.fulfillmentRegion, fulfillmentRegion));
  if (platform) conditions.push(eq(reorderSuggestions.platform, platform));

  if (idsParam) {
    const ids = idsParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!ids.length) return c.json({ message: 'ids 无效' }, 400);
    conditions.push(inArray(reorderSuggestions.id, ids));
  } else if (q) {
    const skuCond = skuQueryCondition(q);
    if (skuCond) conditions.push(skuCond);
  }

  const rows = await db
    .select({
      id: reorderSuggestions.id,
      skuCode: skus.code,
      suggestedQty: reorderSuggestions.suggestedQty,
      warehouseCode: reorderSuggestions.warehouseCode,
      fulfillmentRegion: reorderSuggestions.fulfillmentRegion,
      platform: reorderSuggestions.platform,
      reason: reorderSuggestions.reason,
      metrics: reorderSuggestions.metrics,
      leadTimeDays: skus.leadTimeDays,
      generatedAt: reorderSuggestions.generatedAt,
    })
    .from(reorderSuggestions)
    .innerJoin(skus, eq(skus.id, reorderSuggestions.skuId))
    .where(and(...conditions))
    .orderBy(desc(reorderSuggestions.generatedAt))
    .limit(2000);

  if (!rows.length) return c.json({ message: '没有可导出的备货建议' }, 400);

  const { buffer, errors } = await buildXunjieExportWorkbook(
    rows.map((row) => ({
      ...row,
      addedDate: toAddedDate(row.generatedAt),
    })),
  );
  if (errors.length) {
    return c.json({ message: '导出校验失败', errors }, 400);
  }

  if (markExported) {
    const user = await getCurrentUser(c);
    const exportedAt = new Date().toISOString();
    const exportedBy = user?.name ?? user?.username ?? null;
    for (const row of rows) {
      const nextMetrics = mergeXunjieIntoMetrics(row.metrics, {}, {
        exportedAt,
        ...(exportedBy ? { exportedBy } : {}),
      });
      await db
        .update(reorderSuggestions)
        .set({
          status: 'accepted',
          reviewedBy: user?.id ?? null,
          metrics: nextMetrics,
        })
        .where(eq(reorderSuggestions.id, row.id));
    }
    await writeAuditLog(c, {
      action: 'reorder_suggestion.export_xunjie',
      resourceType: 'reorder_suggestion',
      resourceId: rows[0]?.id,
      detail: { count: rows.length },
      user,
    });
  }

  const filename = `迅捷备货导入_${new Date().toISOString().slice(0, 10)}.xlsx`;
  const encoded = encodeURIComponent(filename);
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encoded}`,
    },
  });
});
