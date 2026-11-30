import { eq, desc } from 'drizzle-orm';
import { Hono } from 'hono';
import { db, skus } from '@scm/db';
import { upsertSkuSupplierFromImport } from '../lib/product-master.js';
import { requireMenu } from '../lib/rbac.js';
import { normalizeReplenishLight } from '../lib/replenish-light.js';
import { ensureSpuFromSkuEncoding } from '../lib/spu-from-sku.js';
import { skuEncodingToColumns } from '../lib/sku-encoding.js';
import { markSkuMasterDataManual } from '../lib/ensure-sku-from-import.js';
import { markReplenishLightManual } from '../lib/replenish-light-sync.js';
import {
  applyCommercialStatus,
  normalizeCommercialStatus,
} from '../lib/commercial-status.js';
import { tryAutoMapCategoryByMiddleSegment } from '../lib/project-groups-service.js';
import { extractProjectGroupFromCategory } from '../lib/sku-category.js';
import {
  resolveRequestProjectGroupScope,
  skuInProjectGroupScope,
  skuProjectGroupCondition,
} from '../lib/data-scope.js';

export const skuRoutes = new Hono();

skuRoutes.get('/skus', requireMenu('data.products'), async (c) => {
  const scope = await resolveRequestProjectGroupScope(c);
  const scopeCond = skuProjectGroupCondition(scope);
  const rows = await db
    .select()
    .from(skus)
    .where(scopeCond)
    .orderBy(desc(skus.createdAt))
    .limit(200);
  return c.json(rows);
});

skuRoutes.get('/skus/:id', requireMenu('data.products'), async (c) => {
  const scope = await resolveRequestProjectGroupScope(c);
  const [row] = await db.select().from(skus).where(eq(skus.id, c.req.param('id'))).limit(1);
  if (!row || !skuInProjectGroupScope(row.projectGroup, scope)) {
    return c.json({ message: 'SKU not found' }, 404);
  }
  return c.json(row);
});
skuRoutes.post('/skus', requireMenu('data.products'), async (c) => {
  const body = await c.req.json<{
    code: string;
    name: string;
    unit: string;
    spuId?: string;
    spuCode?: string;
    externalCode?: string;
    category?: string;
    specAttrs?: Record<string, string>;
    barcode?: string;
    leadTimeDays?: number;
    moq?: number;
    unitCost?: number;
    merchantCode?: string;
    merchantName?: string;
    replenishLight?: 'red' | 'yellow' | 'green';
  }>();

  if (!body.code?.trim() || !body.name?.trim() || !body.unit?.trim()) {
    return c.json({ message: 'code, name, unit are required' }, 400);
  }

  let spuId = body.spuId;
  const { spuId: derivedSpuId, parse } = await ensureSpuFromSkuEncoding(
    body.code.trim(),
    body.externalCode?.trim(),
    {
      name: body.name.trim(),
      category: body.category,
      moq: body.moq,
      spuCodeOverride: body.spuCode?.trim(),
    },
  );
  if (!spuId) spuId = derivedSpuId ?? undefined;

  const skuCode = parse.normalizedCode || body.code.trim();
  const encodingCols = skuEncodingToColumns(parse);

  const [row] = await db
    .insert(skus)
    .values({
      code: skuCode,
      name: body.name.trim(),
      unit: body.unit.trim(),
      spuId,
      category: body.category,
      projectGroup: extractProjectGroupFromCategory(body.category),
      specAttrs: body.specAttrs,
      barcode: body.barcode?.trim(),
      leadTimeDays: body.leadTimeDays,
      moq: body.moq,
      unitCost: body.unitCost?.toString(),
      merchantCode: body.merchantCode?.trim(),
      merchantName: body.merchantName?.trim(),
      replenishLight: normalizeReplenishLight(body.replenishLight),
      isActive: true,
      updatedAt: new Date(),
      ...encodingCols,
    })
    .returning();

  await tryAutoMapCategoryByMiddleSegment(body.category ?? null);

  if (body.merchantCode?.trim()) {
    await upsertSkuSupplierFromImport(row.id, body.merchantCode.trim(), body.merchantName, {
      unitPrice: body.unitCost?.toString(),
      leadTimeDays: body.leadTimeDays,
      moq: body.moq,
    });
    const [synced] = await db.select().from(skus).where(eq(skus.id, row.id)).limit(1);
    return c.json(synced ?? row, 201);
  }

  return c.json(row, 201);
});

skuRoutes.put('/skus/:id', requireMenu('data.products'), async (c) => {
  const skuId = c.req.param('id');
  const body = await c.req.json<Partial<{
    name: string;
    unit: string;
    spuId: string | null;
    category: string;
    specAttrs: Record<string, string>;
    barcode: string;
    leadTimeDays: number;
    moq: number;
    unitCost: number;
    isActive: boolean;
    merchantCode: string;
    merchantName: string;
    replenishLight: 'red' | 'yellow' | 'green';
    commercialStatus: string | null;
    commercialStatusLocked: boolean;
  }>>();

  const {
    merchantCode,
    merchantName,
    unitCost,
    leadTimeDays,
    moq,
    replenishLight,
    commercialStatus,
    commercialStatusLocked,
    ...skuFields
  } = body;
  // projectGroup 只读派生，忽略客户端传入
  const { projectGroup: _ignoredProjectGroup, ...safeSkuFields } = skuFields as typeof skuFields & {
    projectGroup?: string | null;
  };

  const [existing] = await db.select().from(skus).where(eq(skus.id, skuId)).limit(1);
  if (!existing) return c.json({ message: 'SKU not found' }, 404);

  const [row] = await db
    .update(skus)
    .set({
      ...safeSkuFields,
      ...(Object.prototype.hasOwnProperty.call(body, 'category')
        ? { projectGroup: extractProjectGroupFromCategory(body.category ?? null) }
        : {}),
      unitCost: safeSkuFields.unitCost?.toString() ?? body.unitCost?.toString(),
      replenishLight: replenishLight ? normalizeReplenishLight(replenishLight) : undefined,
      encodingMeta: replenishLight
        ? markReplenishLightManual(existing.encodingMeta)
        : markSkuMasterDataManual(existing.encodingMeta),
      updatedAt: new Date(),
    })
    .where(eq(skus.id, skuId))
    .returning();

  if (!row) return c.json({ message: 'SKU not found' }, 404);

  if (
    Object.prototype.hasOwnProperty.call(body, 'category') &&
    (body.category ?? null) !== (existing.category ?? null)
  ) {
    await tryAutoMapCategoryByMiddleSegment(body.category ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(body, 'commercialStatusLocked')) {
    await db
      .update(skus)
      .set({
        commercialStatusLocked: Boolean(commercialStatusLocked),
        updatedAt: new Date(),
      })
      .where(eq(skus.id, skuId));
  }

  if (Object.prototype.hasOwnProperty.call(body, 'commercialStatus')) {
    const raw = commercialStatus?.trim() ?? '';
    if (raw) {
      await applyCommercialStatus({
        skuId,
        rawStatus: raw,
        source: 'manual',
        force: true,
      });
    } else if (normalizeCommercialStatus(raw) === null) {
      await db
        .update(skus)
        .set({
          commercialStatus: null,
          commercialStatusNorm: null,
          commercialStatusSource: null,
          commercialStatusAt: null,
          updatedAt: new Date(),
        })
        .where(eq(skus.id, skuId));
    }
  }

  if (merchantCode?.trim()) {
    await upsertSkuSupplierFromImport(skuId, merchantCode.trim(), merchantName, {
      unitPrice: unitCost?.toString() ?? row.unitCost ?? undefined,
      leadTimeDays: leadTimeDays ?? row.leadTimeDays ?? undefined,
      moq: moq ?? row.moq ?? undefined,
    });
  }

  const [synced] = await db.select().from(skus).where(eq(skus.id, skuId)).limit(1);
  return c.json(synced ?? row);
});

skuRoutes.delete('/skus/:id', requireMenu('data.products'), async (c) => {
  const [row] = await db
    .update(skus)
    .set({ isActive: false, updatedAt: new Date() })
    .where(eq(skus.id, c.req.param('id')))
    .returning();
  if (!row) return c.json({ message: 'SKU not found' }, 404);
  return c.json({ ok: true });
});
