import { eq, inArray } from 'drizzle-orm';
import { db, skus } from '@scm/db';
import { ensureSpuFromSkuEncoding } from './spu-from-sku.js';
import { parseSkuCode, skuEncodingToColumns } from './sku-encoding.js';
import type { DailySalesRow } from './sales-report-parser.js';
import { sanitizeDbText } from './import/parse.js';
import {
  buildNextInventoryEncodingMeta,
  inventoryImportMasterUnchanged,
  inventoryMasterToSkuColumns,
  type InventorySkuMasterFields,
} from './inventory-sku-master.js';
import { readTurnoverSnapshot } from './inventory-turnover-snapshot.js';
import { tryAutoMapCategoryByMiddleSegment } from './project-groups-service.js';
import { extractProjectGroupFromCategory } from './sku-category.js';

export type SkuImportSource = 'daily_sales' | 'inventory' | 'sku_import';

/** 销量导入批量查找已存在 SKU 的 IN 分片 */
export const SALES_SKU_LOOKUP_CHUNK = 500;

export function chunkList<T>(items: T[], size: number): T[][] {
  if (size <= 0) throw new Error('chunk size must be positive');
  const chunks: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    chunks.push(items.slice(offset, offset + size));
  }
  return chunks;
}

/** 库存周转表 A:K 列对齐 SKU 主数据 */
export type InventorySkuMasterInput = Partial<InventorySkuMasterFields> & {
  rawCode: string;
  unitCost?: string;
  unit?: string;
  turnoverSnapshot?: Record<string, string>;
};

export type EnsureSkuInput = InventorySkuMasterInput & {
  source: SkuImportSource;
};

export type EnsureSkuResult = {
  id: string;
  code: string;
  unit: string;
  created: boolean;
  updated: boolean;
};

function buildInventoryMasterInput(
  input: EnsureSkuInput,
  code: string,
  lifecycleOverride?: string | null,
): InventorySkuMasterFields {
  return {
    category: input.category,
    skuCode: code,
    // 生命周期不由库存导入提供；写入 meta 时沿用已有/默认值以免误判「有变化」
    lifecycle: lifecycleOverride ?? undefined,
    name: input.name || code,
    salesCountry: input.salesCountry,
    productCategory: input.productCategory,
    merchantCode: input.merchantCode,
    ownerName: input.ownerName,
    developerName: input.developerName,
    merchantName: input.merchantName,
    leadTimeDays: input.leadTimeDays,
  };
}

function resolveDailySalesSkuCode(rawCode: string, parse: { normalizedCode: string }): string {
  return sanitizeDbText(parse.normalizedCode || rawCode.trim());
}

/** 日销量导入：legacy / 9 位 / 大小写等写法归一为 skus.code */
export function normalizedDailySalesSkuCode(rawCode: string): string {
  const sanitized = sanitizeDbText(rawCode.trim());
  if (!sanitized) return '';
  return resolveDailySalesSkuCode(sanitized, parseSkuCode(sanitized));
}

export function collectDailySalesSkuStubs(
  rows: DailySalesRow[],
): Map<string, { name: string; category?: string }> {
  const stubs = new Map<string, { name: string; category?: string }>();

  for (const row of rows) {
    const code = normalizedDailySalesSkuCode(row.skuCode);
    if (!code) continue;

    const name = row.skuName.trim() || code;
    const category = row.category.trim() || undefined;
    const existing = stubs.get(code);

    if (!existing) {
      stubs.set(code, { name, category });
      continue;
    }

    if (row.skuName.trim()) existing.name = row.skuName.trim();
    if (category) existing.category = category;
  }

  return stubs;
}

export async function ensureSkuFromImport(input: EnsureSkuInput): Promise<EnsureSkuResult | null> {
  const rawCode = sanitizeDbText(input.rawCode.trim());
  if (!rawCode) return null;

  const { spuId, parse } = await ensureSpuFromSkuEncoding(rawCode, undefined, {
    name: input.name ? sanitizeDbText(input.name) : undefined,
    category: input.category ? sanitizeDbText(input.category) : undefined,
  });
  const code = sanitizeDbText(parse.normalizedCode || rawCode);
  const encodingCols = skuEncodingToColumns(parse);
  const inventoryCols =
    input.source === 'inventory'
      ? inventoryMasterToSkuColumns(buildInventoryMasterInput(input, code, null))
      : null;
  const displayName = sanitizeDbText(inventoryCols?.name || input.name?.trim() || rawCode);

  const [existing] = await db.select().from(skus).where(eq(skus.code, code)).limit(1);

  if (!existing) {
    let created: { id: string; code: string; unit: string } | undefined;
    try {
      const insertCategory = inventoryCols?.category ?? input.category;
      [created] = await db
        .insert(skus)
        .values({
          code,
          name: displayName,
          unit: input.unit?.trim() || 'pcs',
          spuId,
          category: insertCategory,
          projectGroup: extractProjectGroupFromCategory(insertCategory),
          // 生命周期默认为空，有销量后再由系统刷新
          lifecycle: input.source === 'inventory' ? null : inventoryCols?.lifecycle,
          salesCountry: inventoryCols?.salesCountry,
          productCategory: inventoryCols?.productCategory,
          ownerName: inventoryCols?.ownerName,
          developerName: inventoryCols?.developerName,
          merchantCode: inventoryCols?.merchantCode ?? input.merchantCode,
          merchantName: inventoryCols?.merchantName ?? input.merchantName,
          leadTimeDays: inventoryCols?.leadTimeDays ?? input.leadTimeDays,
          unitCost: input.unitCost || undefined,
          replenishLight: 'red',
          isActive: true,
          ...encodingCols,
          encodingMeta:
            input.source === 'inventory'
              ? buildNextInventoryEncodingMeta(
                  buildInventoryMasterInput(input, code, null),
                  code,
                  undefined,
                  input.turnoverSnapshot ?? {},
                )
              : { masterDataSource: input.source },
          updatedAt: new Date(),
        })
        .returning({ id: skus.id, code: skus.code, unit: skus.unit });
    } catch (err) {
      const pg = err as { code?: string };
      if (pg.code === '23505') {
        const [retry] = await db.select().from(skus).where(eq(skus.code, code)).limit(1);
        if (retry) {
          return {
            id: retry.id,
            code: retry.code,
            unit: retry.unit,
            created: false,
            updated: false,
          };
        }
      }
      throw err;
    }

    if (created) {
      const cat = inventoryCols?.category ?? input.category;
      await tryAutoMapCategoryByMiddleSegment(cat ?? null);
      return { id: created.id, code: created.code, unit: created.unit, created: true, updated: false };
    }
    return null;
  }

  if (input.source === 'sku_import') {
    return {
      id: existing.id,
      code: existing.code,
      unit: existing.unit,
      created: false,
      updated: false,
    };
  }

  if (input.source === 'daily_sales') {
    return {
      id: existing.id,
      code: existing.code,
      unit: existing.unit,
      created: false,
      updated: false,
    };
  }

  if (input.source === 'inventory') {
    const master = buildInventoryMasterInput(input, code, existing.lifecycle);
    const cols = inventoryMasterToSkuColumns(master);
    const nextUnitCost = input.unitCost || existing.unitCost || undefined;
    const nextEncodingMeta = buildNextInventoryEncodingMeta(
      master,
      code,
      existing.encodingMeta,
      input.turnoverSnapshot ?? readTurnoverSnapshot(existing.encodingMeta),
    );
    const nextState = {
      name: cols.name || displayName,
      category: cols.category ?? existing.category,
      // 生命周期由销量自动计算，库存/飞书导入不覆盖
      lifecycle: existing.lifecycle,
      salesCountry: cols.salesCountry ?? existing.salesCountry,
      productCategory: cols.productCategory ?? existing.productCategory,
      ownerName: cols.ownerName ?? existing.ownerName,
      developerName: cols.developerName ?? existing.developerName,
      merchantCode: cols.merchantCode ?? existing.merchantCode,
      merchantName: cols.merchantName ?? existing.merchantName,
      leadTimeDays: cols.leadTimeDays ?? existing.leadTimeDays,
      unitCost: nextUnitCost ?? null,
      spuId: existing.spuId ?? spuId ?? null,
      encodingMeta: nextEncodingMeta,
    };

    if (
      inventoryImportMasterUnchanged(
        {
          name: existing.name,
          category: existing.category,
          lifecycle: existing.lifecycle,
          salesCountry: existing.salesCountry,
          productCategory: existing.productCategory,
          ownerName: existing.ownerName,
          developerName: existing.developerName,
          merchantCode: existing.merchantCode,
          merchantName: existing.merchantName,
          leadTimeDays: existing.leadTimeDays,
          unitCost: existing.unitCost,
          spuId: existing.spuId,
          encodingMeta: existing.encodingMeta,
        },
        nextState,
      )
    ) {
      return {
        id: existing.id,
        code: existing.code,
        unit: existing.unit,
        created: false,
        updated: false,
      };
    }

    const patch: Record<string, unknown> = {
      name: nextState.name,
      category: nextState.category,
      projectGroup: extractProjectGroupFromCategory(nextState.category),
      lifecycle: nextState.lifecycle,
      salesCountry: nextState.salesCountry,
      productCategory: nextState.productCategory,
      ownerName: nextState.ownerName,
      developerName: nextState.developerName,
      merchantCode: nextState.merchantCode,
      merchantName: nextState.merchantName,
      leadTimeDays: nextState.leadTimeDays,
      unitCost: nextUnitCost,
      encodingMeta: nextEncodingMeta,
      updatedAt: new Date(),
    };
    if (!existing.spuId && spuId) patch.spuId = spuId;

    await db.update(skus).set(patch).where(eq(skus.id, existing.id));
    if (nextState.category && nextState.category !== existing.category) {
      await tryAutoMapCategoryByMiddleSegment(nextState.category);
    }

    return {
      id: existing.id,
      code: existing.code,
      unit: existing.unit,
      created: false,
      updated: true,
    };
  }

  const patch: Record<string, unknown> = {};
  if (input.name && (existing.name === existing.code || existing.name.trim() === '')) {
    patch.name = input.name.trim();
  }
  if (input.category && !existing.category) {
    patch.category = input.category;
    patch.projectGroup = extractProjectGroupFromCategory(input.category);
  }
  if (input.unitCost && !existing.unitCost) patch.unitCost = input.unitCost;
  if (!existing.spuId && spuId) patch.spuId = spuId;

  if (!Object.keys(patch).length) {
    return {
      id: existing.id,
      code: existing.code,
      unit: existing.unit,
      created: false,
      updated: false,
    };
  }

  patch.updatedAt = new Date();
  await db.update(skus).set(patch).where(eq(skus.id, existing.id));

  return {
    id: existing.id,
    code: existing.code,
    unit: existing.unit,
    created: false,
    updated: true,
  };
}

export async function ensureSkusFromDailySales(rows: DailySalesRow[]): Promise<{
  skuIdByCode: Map<string, string>;
  createdSkuCount: number;
  enrichedSkuCount: number;
  skippedExistingCount: number;
}> {
  const stubs = collectDailySalesSkuStubs(rows);
  const skuIdByCode = new Map<string, string>();
  let createdSkuCount = 0;
  let enrichedSkuCount = 0;
  let skippedExistingCount = 0;

  const pending: Array<{ rawCode: string; normalizedCode: string; meta: { name: string; category?: string } }> =
    [];
  for (const [rawCode, meta] of stubs) {
    const parse = parseSkuCode(rawCode);
    const normalizedCode = resolveDailySalesSkuCode(rawCode, parse);
    if (!normalizedCode) continue;
    pending.push({ rawCode, normalizedCode, meta });
  }

  const existingByCode = new Map<string, string>();
  const uniqueCodes = Array.from(new Set(pending.map((item) => item.normalizedCode)));
  for (const codeChunk of chunkList(uniqueCodes, SALES_SKU_LOOKUP_CHUNK)) {
    const found = await db
      .select({ id: skus.id, code: skus.code })
      .from(skus)
      .where(inArray(skus.code, codeChunk));
    for (const row of found) {
      existingByCode.set(row.code, row.id);
    }
  }

  for (const item of pending) {
    const existingId = existingByCode.get(item.normalizedCode);
    if (existingId) {
      skuIdByCode.set(item.rawCode, existingId);
      skuIdByCode.set(item.normalizedCode, existingId);
      skippedExistingCount++;
      continue;
    }

    const result = await ensureSkuFromImport({
      rawCode: item.rawCode,
      name: item.meta.name,
      category: item.meta.category,
      source: 'daily_sales',
    });
    if (!result) continue;

    skuIdByCode.set(item.rawCode, result.id);
    skuIdByCode.set(item.normalizedCode, result.id);
    skuIdByCode.set(result.code, result.id);
    existingByCode.set(result.code, result.id);
    if (result.created) createdSkuCount++;
    else if (result.updated) enrichedSkuCount++;
  }

  return { skuIdByCode, createdSkuCount, enrichedSkuCount, skippedExistingCount };
}

export function markSkuMasterDataManual(encodingMeta: unknown): Record<string, unknown> {
  const base =
    encodingMeta && typeof encodingMeta === 'object'
      ? { ...(encodingMeta as Record<string, unknown>) }
      : {};
  return { ...base, masterDataSource: 'manual' };
}
