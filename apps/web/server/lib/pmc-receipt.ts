import { eq, and } from 'drizzle-orm';
import { db, pmcPlans, pmcPlanItems, pmcReceipts } from '@scm/db';

export type ReceivePmcItemInput = {
  planId: string;
  planItemId: string;
  qtyReceived: number;
  receivedDate?: string;
  /** 到货目的仓；计划未指定时必填 */
  warehouseCode?: string;
  idempotencyKey?: string;
  userId: string;
};

/** 历史：到货从在途转入可售。Phase 3 起 pmc_receipt 不再写台账，保留纯函数供测试/对照。 */
export function receiptInventoryQty(
  snapshot: { qtyAvailable: number; qtyInTransit: number },
  qtyReceived: number,
): { qtyAvailable: number; qtyInTransit: number } {
  return {
    qtyAvailable: snapshot.qtyAvailable + qtyReceived,
    qtyInTransit: Math.max(0, snapshot.qtyInTransit - qtyReceived),
  };
}

export async function receivePmcPlanItem(input: ReceivePmcItemInput) {
  if (!Number.isInteger(input.qtyReceived) || input.qtyReceived <= 0) {
    throw new Error('qtyReceived must be a positive integer');
  }

  if (input.idempotencyKey?.trim()) {
    const [existing] = await db
      .select()
      .from(pmcReceipts)
      .where(eq(pmcReceipts.idempotencyKey, input.idempotencyKey.trim()))
      .limit(1);
    if (existing) {
      const [item] = await db
        .select()
        .from(pmcPlanItems)
        .where(eq(pmcPlanItems.id, existing.planItemId))
        .limit(1);
      return { receipt: existing, planItem: item, duplicate: true };
    }
  }

  const [plan] = await db.select().from(pmcPlans).where(eq(pmcPlans.id, input.planId)).limit(1);
  if (!plan) throw new Error('Plan not found');
  if (!['confirmed', 'in_progress'].includes(plan.status)) {
    throw new Error(`Plan status ${plan.status} does not allow receiving`);
  }

  const [item] = await db
    .select()
    .from(pmcPlanItems)
    .where(and(eq(pmcPlanItems.id, input.planItemId), eq(pmcPlanItems.planId, input.planId)))
    .limit(1);
  if (!item) throw new Error('Plan item not found');

  const warehouseCode =
    input.warehouseCode?.trim() || item.warehouseCode?.trim() || plan.targetWarehouseCode?.trim();
  if (!warehouseCode) {
    throw new Error('到货需指定目的仓 warehouseCode');
  }

  const currentCompleted = item.completedQty ?? 0;
  const nextCompleted = currentCompleted + input.qtyReceived;
  if (nextCompleted > item.plannedQty) {
    throw new Error(
      `到货数量超出计划：当前已完成 ${currentCompleted}，本次 ${input.qtyReceived}，计划 ${item.plannedQty}`,
    );
  }

  const receivedDate = input.receivedDate ?? new Date().toISOString().slice(0, 10);

  const [receipt] = await db
    .insert(pmcReceipts)
    .values({
      planId: input.planId,
      planItemId: input.planItemId,
      skuId: item.skuId,
      warehouseCode,
      qtyReceived: input.qtyReceived,
      receivedDate,
      inventoryRecordId: null,
      idempotencyKey: input.idempotencyKey?.trim() || null,
      createdBy: input.userId,
    })
    .returning();

  const [updatedItem] = await db
    .update(pmcPlanItems)
    .set({ completedQty: nextCompleted })
    .where(eq(pmcPlanItems.id, item.id))
    .returning();

  let nextPlanStatus: 'draft' | 'confirmed' | 'in_progress' | 'completed' | 'cancelled' = plan.status;
  if (plan.status === 'confirmed') {
    nextPlanStatus = 'in_progress';
  }

  const allItems = await db
    .select({
      plannedQty: pmcPlanItems.plannedQty,
      completedQty: pmcPlanItems.completedQty,
    })
    .from(pmcPlanItems)
    .where(eq(pmcPlanItems.planId, input.planId));

  const allComplete = allItems.every((row) => (row.completedQty ?? 0) >= row.plannedQty);
  if (allComplete) {
    nextPlanStatus = 'completed';
  }

  if (nextPlanStatus !== plan.status) {
    await db
      .update(pmcPlans)
      .set({ status: nextPlanStatus, updatedAt: new Date() })
      .where(eq(pmcPlans.id, input.planId));
  }

  return {
    receipt,
    planItem: updatedItem,
    inventoryRecord: null,
    planStatus: nextPlanStatus,
    duplicate: false,
  };
}
