import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { db, skus, transferSuggestions } from '@scm/db';
import { parseListPagination } from '../lib/list-pagination.js';
import { parseProductScope, productScopeSql } from '../lib/planning-accessory-filter.js';
import {
  resolveRequestProjectGroupScope,
  skuProjectGroupCondition,
} from '../lib/data-scope.js';
import { requireMenu } from '../lib/rbac.js';
import { writeAuditLog } from '../lib/audit-log.js';
import { getCurrentUser } from '../lib/auth-context.js';
import { upsertTransferSuggestionFromAlert } from '../lib/transfer-from-alert.js';
import { buildTransferExportWorkbook } from '../lib/transfer-suggestion-export.js';

export const transferSuggestionRoutes = new Hono();

const guard = requireMenu('pmc.transfer_suggestion', 'pmc.suggestion');

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed || null;
}

transferSuggestionRoutes.get('/transfer/suggestions', guard, async (c) => {
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );
  const q = c.req.query('q')?.trim();
  const productScope = parseProductScope(c.req.query('productScope'));
  const projectGroupScope = await resolveRequestProjectGroupScope(c);
  const scopeCond = skuProjectGroupCondition(projectGroupScope);
  const conditions = [
    isNull(transferSuggestions.supersededAt),
    eq(transferSuggestions.status, 'pending'),
    productScopeSql(productScope),
    ...(scopeCond ? [scopeCond] : []),
  ];
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(or(ilike(skus.code, pattern), ilike(skus.name, pattern))!);
  }
  const where = and(...conditions);
  const [rows, countRow] = await Promise.all([
    db
      .select({
        id: transferSuggestions.id,
        skuId: transferSuggestions.skuId,
        skuCode: skus.code,
        skuName: skus.name,
        qty: transferSuggestions.qty,
        sourceWarehouse: transferSuggestions.sourceWarehouse,
        destWarehouse: transferSuggestions.destWarehouse,
        shipMethod: transferSuggestions.shipMethod,
        fulfillmentRegion: transferSuggestions.fulfillmentRegion,
        platform: transferSuggestions.platform,
        remark: transferSuggestions.remark,
        status: transferSuggestions.status,
        generatedAt: transferSuggestions.generatedAt,
      })
      .from(transferSuggestions)
      .innerJoin(skus, eq(skus.id, transferSuggestions.skuId))
      .where(where)
      .orderBy(desc(transferSuggestions.generatedAt))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(transferSuggestions)
      .innerJoin(skus, eq(skus.id, transferSuggestions.skuId))
      .where(where),
  ]);
  return c.json({
    items: rows,
    total: countRow[0]?.count ?? 0,
    page,
    pageSize,
  });
});

transferSuggestionRoutes.post('/transfer/suggestions/from-alert', guard, async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    skuId?: string;
    fulfillmentRegion?: string | null;
    platform?: string | null;
    warehouseCode?: string | null;
    qty?: number | null;
  } | null;
  const skuId = body?.skuId?.trim();
  if (!skuId) return c.json({ message: 'skuId 必填' }, 400);
  try {
    const result = await upsertTransferSuggestionFromAlert({
      skuId,
      qty: body?.qty,
      fulfillmentRegion: body?.fulfillmentRegion,
      platform: body?.platform,
      warehouseCode: body?.warehouseCode,
    });
    const user = await getCurrentUser(c);
    await writeAuditLog(c, {
      action: result.created ? 'transfer_suggestion.create_from_alert' : 'transfer_suggestion.refresh_from_alert',
      resourceType: 'transfer_suggestion',
      resourceId: result.id,
      user,
    });
    return c.json(result, result.created ? 201 : 200);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 400 || status === 404) return c.json({ message: (err as Error).message }, status);
    throw err;
  }
});

transferSuggestionRoutes.patch('/transfer/suggestions/:id', guard, async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as {
    qty?: number;
    sourceWarehouse?: string | null;
    destWarehouse?: string | null;
    shipMethod?: string | null;
    remark?: string | null;
  } | null;
  if (!body) return c.json({ message: '请求体无效' }, 400);
  if (body.qty != null && (!Number.isFinite(body.qty) || body.qty < 0)) {
    return c.json({ message: '数量无效' }, 400);
  }
  const [existing] = await db
    .select({ id: transferSuggestions.id })
    .from(transferSuggestions)
    .where(and(eq(transferSuggestions.id, id), isNull(transferSuggestions.supersededAt)))
    .limit(1);
  if (!existing) return c.json({ message: '建议不存在' }, 404);

  const [updated] = await db
    .update(transferSuggestions)
    .set({
      ...(body.qty != null ? { qty: Math.round(body.qty) } : {}),
      ...(body.sourceWarehouse !== undefined ? { sourceWarehouse: blankToNull(body.sourceWarehouse) } : {}),
      ...(body.destWarehouse !== undefined ? { destWarehouse: blankToNull(body.destWarehouse) } : {}),
      ...(body.shipMethod !== undefined
        ? { shipMethod: body.shipMethod?.trim() || '海运' }
        : {}),
      ...(body.remark !== undefined ? { remark: body.remark?.trim() || null } : {}),
    })
    .where(eq(transferSuggestions.id, id))
    .returning();

  const user = await getCurrentUser(c);
  await writeAuditLog(c, {
    action: 'transfer_suggestion.update',
    resourceType: 'transfer_suggestion',
    resourceId: id,
    user,
  });
  return c.json(updated);
});

transferSuggestionRoutes.get('/transfer/suggestions/export-xunjie', guard, async (c) => {
  const q = c.req.query('q')?.trim();
  const idsParam = c.req.query('ids')?.trim();
  const productScope = parseProductScope(c.req.query('productScope'));
  const projectGroupScope = await resolveRequestProjectGroupScope(c);
  const scopeCond = skuProjectGroupCondition(projectGroupScope);
  const conditions = [
    isNull(transferSuggestions.supersededAt),
    eq(transferSuggestions.status, 'pending'),
    productScopeSql(productScope),
    ...(scopeCond ? [scopeCond] : []),
  ];
  if (idsParam) {
    const ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean);
    if (!ids.length) return c.json({ message: 'ids 无效' }, 400);
    conditions.push(inArray(transferSuggestions.id, ids));
  } else if (q) {
    const pattern = `%${q}%`;
    conditions.push(or(ilike(skus.code, pattern), ilike(skus.name, pattern))!);
  }
  const rows = await db
    .select({
      skuCode: skus.code,
      qty: transferSuggestions.qty,
      sourceWarehouse: transferSuggestions.sourceWarehouse,
      destWarehouse: transferSuggestions.destWarehouse,
      shipMethod: transferSuggestions.shipMethod,
      fulfillmentRegion: transferSuggestions.fulfillmentRegion,
      platform: transferSuggestions.platform,
      remark: transferSuggestions.remark,
    })
    .from(transferSuggestions)
    .innerJoin(skus, eq(skus.id, transferSuggestions.skuId))
    .where(and(...conditions))
    .orderBy(desc(transferSuggestions.generatedAt))
    .limit(2000);

  if (!rows.length) return c.json({ message: '没有可导出的调拨建议' }, 400);
  const { buffer, errors } = await buildTransferExportWorkbook(
    rows.map((row) => ({
      skuCode: row.skuCode,
      qty: row.qty,
      sourceWarehouse: row.sourceWarehouse ?? '',
      destWarehouse: row.destWarehouse ?? '',
      shipMethod: row.shipMethod || '海运',
      fulfillmentRegion: row.fulfillmentRegion,
      platform: row.platform,
      remark: row.remark,
    })),
  );
  if (errors.length) return c.json({ message: '导出校验失败', errors }, 400);

  const date = new Date().toISOString().slice(0, 10);
  const filename = `xunjie-transfer-${date}.xlsx`;
  const encoded = encodeURIComponent(`迅捷调拨导入_${date}.xlsx`);
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encoded}`,
    },
  });
});
