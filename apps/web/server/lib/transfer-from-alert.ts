import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db, skus, transferSuggestions } from '@scm/db';
import { buildTransferRemark, resolveTransferShipQty } from './transfer-suggestion.js';
import { capRequestedTransferQty, loadDomesticUntransferredBySkuCode } from './transfer-pool.js';

export type TransferFromAlertInput = {
  skuId: string;
  qty?: number | null;
  fulfillmentRegion?: string | null;
  platform?: string | null;
  warehouseCode?: string | null;
};

export type TransferFromAlertResult = {
  id: string;
  created: boolean;
  qty: number;
};

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed || null;
}

export async function upsertTransferSuggestionFromAlert(
  input: TransferFromAlertInput,
): Promise<TransferFromAlertResult> {
  const [sku] = await db
    .select({ id: skus.id, code: skus.code })
    .from(skus)
    .where(eq(skus.id, input.skuId))
    .limit(1);
  if (!sku) {
    throw Object.assign(new Error('SKU 不存在'), { status: 404 });
  }

  const requested = resolveTransferShipQty(input.qty);
  if (requested == null) {
    throw Object.assign(new Error('当前不需要发货'), { status: 400 });
  }

  const region = blankToNull(input.fulfillmentRegion);
  const platform = blankToNull(input.platform);
  const dest = blankToNull(input.warehouseCode);
  const remark = buildTransferRemark({ fulfillmentRegion: region, platform });

  const pools = await loadDomesticUntransferredBySkuCode([sku.code]);
  const pool = pools.get(sku.code.trim().toUpperCase()) ?? 0;
  const pending = await db
    .select({
      qty: transferSuggestions.qty,
      fulfillmentRegion: transferSuggestions.fulfillmentRegion,
      platform: transferSuggestions.platform,
    })
    .from(transferSuggestions)
    .where(
      and(
        eq(transferSuggestions.skuId, sku.id),
        eq(transferSuggestions.status, 'pending'),
        isNull(transferSuggestions.supersededAt),
      ),
    );
  const otherPending = pending.reduce((sum, row) => {
    const sameRegion = (row.fulfillmentRegion ?? null) === region;
    const samePlatform = (row.platform ?? null) === platform;
    return sameRegion && samePlatform ? sum : sum + row.qty;
  }, 0);
  const qty = capRequestedTransferQty(requested, pool, otherPending);
  if (qty <= 0) {
    throw Object.assign(new Error('国内未调拨数量不足，不能加入调拨'), { status: 400 });
  }

  const [existing] = await db
    .select({ id: transferSuggestions.id })
    .from(transferSuggestions)
    .where(
      and(
        eq(transferSuggestions.skuId, sku.id),
        eq(transferSuggestions.status, 'pending'),
        isNull(transferSuggestions.supersededAt),
        region
          ? eq(transferSuggestions.fulfillmentRegion, region)
          : sql`${transferSuggestions.fulfillmentRegion} IS NULL`,
        platform
          ? eq(transferSuggestions.platform, platform)
          : sql`${transferSuggestions.platform} IS NULL`,
      ),
    )
    .orderBy(desc(transferSuggestions.generatedAt))
    .limit(1);

  if (existing) {
    await db
      .update(transferSuggestions)
      .set({
        qty,
        destWarehouse: dest,
        remark,
        generatedAt: new Date(),
      })
      .where(eq(transferSuggestions.id, existing.id));
    return { id: existing.id, created: false, qty };
  }

  const [inserted] = await db
    .insert(transferSuggestions)
    .values({
      skuId: sku.id,
      qty,
      destWarehouse: dest,
      shipMethod: '海运',
      fulfillmentRegion: region,
      platform,
      remark,
      status: 'pending',
    })
    .returning({ id: transferSuggestions.id, qty: transferSuggestions.qty });

  return { id: inserted.id, created: true, qty: inserted.qty };
}
