import { eq, desc, and, isNull, or, ilike, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { db, reorderSuggestions, skus } from '@scm/db';
import { requireMenu } from '../lib/rbac.js';
import { parseListPagination } from '../lib/list-pagination.js';
import {
  compareSuggestionsByUrgency,
  filterSuggestionQueue,
} from '../lib/reorder-suggestion-sort.js';
import { parseProductScope, productScopeSql } from '../lib/planning-accessory-filter.js';
import {
  resolveRequestProjectGroupScope,
  skuProjectGroupCondition,
} from '../lib/data-scope.js';
import { upsertReorderSuggestionFromAlert } from '../lib/reorder-from-alert.js';
import {
  mergeXunjieIntoMetrics,
  parseXunjieDraft,
  type XunjieDraft,
} from '../lib/reorder-xunjie.js';
import { buildXunjieExportWorkbook } from '../lib/reorder-xunjie-export.js';
import { writeAuditLog } from '../lib/audit-log.js';
import { getCurrentUser } from '../lib/auth-context.js';

export const reorderRoutes = new Hono();

reorderRoutes.get('/reorder/suggestions', requireMenu('pmc.suggestion'), async (c) => {
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );
  const status = c.req.query('status')?.trim();
  const queue = c.req.query('queue') ?? 'auto';
  const q = c.req.query('q')?.trim() || c.req.query('sku')?.trim();
  const warehouse = c.req.query('warehouse')?.trim();
  const fulfillmentRegion = c.req.query('fulfillmentRegion')?.trim();
  const platform = c.req.query('platform')?.trim();

  const productScope = parseProductScope(c.req.query('productScope'));
  const projectGroupScope = await resolveRequestProjectGroupScope(c);
  const scopeCond = skuProjectGroupCondition(projectGroupScope);
  const conditions = [
    isNull(reorderSuggestions.supersededAt),
    productScopeSql(productScope),
    ...(scopeCond ? [scopeCond] : []),
  ];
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
    const pattern = `%${q}%`;
    conditions.push(
      or(
        ilike(skus.code, pattern),
        ilike(skus.name, pattern),
        ilike(skus.merchantCode, pattern),
        ilike(skus.merchantName, pattern),
        ilike(reorderSuggestions.warehouseCode, pattern),
      )!,
    );
  }

  const rows = await db
    .select({
      id: reorderSuggestions.id,
      skuId: reorderSuggestions.skuId,
      skuCode: skus.code,
      skuName: skus.name,
      merchantCode: skus.merchantCode,
      merchantName: skus.merchantName,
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

  const filtered = filterSuggestionQueue(rows, queue);
  filtered.sort(compareSuggestionsByUrgency);

  return c.json({
    items: filtered.slice(offset, offset + pageSize),
    total: filtered.length,
    page,
    pageSize,
  });
});

reorderRoutes.post('/reorder/suggestions/from-alert', requireMenu('pmc.suggestion'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    skuId?: string;
  } | null;
  const skuId = body?.skuId?.trim();
  if (!skuId) return c.json({ message: 'skuId 必填' }, 400);

  try {
    const result = await upsertReorderSuggestionFromAlert({ skuId });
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

reorderRoutes.patch('/reorder/suggestions/:id', requireMenu('pmc.suggestion'), async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as {
    suggestedQty?: number;
    warehouseCode?: string | null;
    xunjie?: Partial<XunjieDraft>;
  } | null;
  if (!body) return c.json({ message: '请求体无效' }, 400);

  const [existing] = await db
    .select({
      id: reorderSuggestions.id,
      suggestedQty: reorderSuggestions.suggestedQty,
      warehouseCode: reorderSuggestions.warehouseCode,
      metrics: reorderSuggestions.metrics,
    })
    .from(reorderSuggestions)
    .where(and(eq(reorderSuggestions.id, id), isNull(reorderSuggestions.supersededAt)))
    .limit(1);
  if (!existing) return c.json({ message: '建议不存在' }, 404);

  const patch: {
    suggestedQty?: number;
    warehouseCode?: string | null;
    metrics?: Record<string, unknown>;
  } = {};

  if (body.suggestedQty != null) {
    if (!Number.isFinite(body.suggestedQty) || body.suggestedQty < 0) {
      return c.json({ message: 'suggestedQty 无效' }, 400);
    }
    patch.suggestedQty = Math.round(body.suggestedQty);
  }
  if (body.warehouseCode !== undefined) {
    patch.warehouseCode = body.warehouseCode?.trim() || null;
  }

  if (body.xunjie) {
    const current = parseXunjieDraft(existing.metrics);
    const nextXunjie = { ...current, ...body.xunjie };
    if (body.warehouseCode !== undefined && body.xunjie.destWarehouse === undefined) {
      nextXunjie.destWarehouse = body.warehouseCode?.trim() || current.destWarehouse;
    }
    if (patch.suggestedQty != null && body.xunjie.amazonQty === undefined && body.xunjie.shopifyQty === undefined) {
      // 若只改 suggestedQty 且未改平台列，同步到当前有量的列或亚马逊列
      if ((current.shopifyQty ?? 0) > 0 && !(current.amazonQty && current.amazonQty > 0)) {
        nextXunjie.shopifyQty = patch.suggestedQty;
      } else {
        nextXunjie.amazonQty = patch.suggestedQty;
      }
    }
    patch.metrics = mergeXunjieIntoMetrics(existing.metrics, nextXunjie);
    if (nextXunjie.destWarehouse.trim() && body.warehouseCode === undefined) {
      patch.warehouseCode = nextXunjie.destWarehouse.trim();
    }
  }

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

reorderRoutes.get('/reorder/suggestions/export-xunjie', requireMenu('pmc.suggestion'), async (c) => {
  const idsParam = c.req.query('ids')?.trim();
  const q = c.req.query('q')?.trim() || c.req.query('sku')?.trim();
  const productScope = parseProductScope(c.req.query('productScope'));
  const projectGroupScope = await resolveRequestProjectGroupScope(c);
  const scopeCond = skuProjectGroupCondition(projectGroupScope);

  const conditions = [
    isNull(reorderSuggestions.supersededAt),
    eq(reorderSuggestions.status, 'pending'),
    productScopeSql(productScope),
    ...(scopeCond ? [scopeCond] : []),
  ];

  if (idsParam) {
    const ids = idsParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!ids.length) return c.json({ message: 'ids 无效' }, 400);
    conditions.push(inArray(reorderSuggestions.id, ids));
  } else if (q) {
    const pattern = `%${q}%`;
    conditions.push(
      or(
        ilike(skus.code, pattern),
        ilike(skus.name, pattern),
        ilike(skus.merchantCode, pattern),
        ilike(skus.merchantName, pattern),
      )!,
    );
  }

  const rows = await db
    .select({
      id: reorderSuggestions.id,
      skuCode: skus.code,
      warehouseCode: reorderSuggestions.warehouseCode,
      metrics: reorderSuggestions.metrics,
    })
    .from(reorderSuggestions)
    .innerJoin(skus, eq(skus.id, reorderSuggestions.skuId))
    .where(and(...conditions))
    .orderBy(desc(reorderSuggestions.generatedAt))
    .limit(2000);

  if (!rows.length) return c.json({ message: '没有可导出的补货建议' }, 400);

  const { buffer, errors } = await buildXunjieExportWorkbook(rows);
  if (errors.length) {
    return c.json({ message: '导出校验失败', errors }, 400);
  }

  const filename = `迅捷补货导入_${new Date().toISOString().slice(0, 10)}.xlsx`;
  const encoded = encodeURIComponent(filename);
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encoded}`,
    },
  });
});
