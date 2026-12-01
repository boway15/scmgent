import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import {
  extractSkuCodeFromMirrorRow,
  isDomesticUnshippedDocStatus,
  resolveFollowUpDocStatusRaw,
} from './procurement-feishu-supply.js';

function mirrorRowData(raw: unknown): Record<string, string> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, string>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

function untransferredCell(raw: string | undefined): number {
  if (!raw?.trim()) return 0;
  const n = Math.floor(Number(String(raw).replace(/,/g, '')));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function skuKey(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * 国内可调拨：跟单白名单（待入库 / 部分入库 / 生产中）的「未调拨数量」合计。
 * 空单元格按 0。已完结、在途不计入。
 */
export function sumDomesticUntransferredBySku(
  rows: Array<Record<string, string>>,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const data of rows) {
    if (!isDomesticUnshippedDocStatus(resolveFollowUpDocStatusRaw(data))) continue;
    const sku = skuKey(extractSkuCodeFromMirrorRow(data));
    if (!sku) continue;
    totals.set(sku, (totals.get(sku) ?? 0) + untransferredCell(data['未调拨数量']));
  }
  return totals;
}

/**
 * 同一 SKU 的多行按发货缺口分摊国内未调拨。合计不超过池子，单行不超过自己的缺口。
 * 起订量若已把缺口抬高，这里仍压回未调拨数量。
 */
export function allocateTransferPool(gaps: number[], pool: number): number[] {
  const clean = gaps.map((gap) => Math.max(0, Math.round(Number(gap) || 0)));
  const cap = Math.max(0, Math.round(Number(pool) || 0));
  const total = clean.reduce((sum, gap) => sum + gap, 0);
  if (cap <= 0 || total <= 0) return clean.map(() => 0);
  if (total <= cap) return clean;
  const raw = clean.map((gap) => (gap * cap) / total);
  const floors = raw.map((value) => Math.floor(value));
  let remain = cap - floors.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, frac: value - Math.floor(value), gap: clean[index] ?? 0 }))
    .sort((a, b) => b.frac - a.frac || b.gap - a.gap || a.index - b.index);
  const out = [...floors];
  for (const item of order) {
    if (remain <= 0) break;
    if ((clean[item.index] ?? 0) <= 0) continue;
    out[item.index] = (out[item.index] ?? 0) + 1;
    remain -= 1;
  }
  return out;
}

export type TransferCapRow = {
  skuCode: string;
  shipQty?: number | null;
  shipWindowCovered?: boolean;
};

/** 写入调拨建议时，扣掉同一 SKU 其他待导出草稿后，不能超过未调拨。 */
export function capRequestedTransferQty(requested: number, pool: number, otherPending: number): number {
  const room = Math.max(0, Math.round(Number(pool) || 0) - Math.max(0, Math.round(Number(otherPending) || 0)));
  return Math.min(Math.max(0, Math.round(Number(requested) || 0)), room);
}

export function shipGapForTransfer(row: TransferCapRow): number {
  if (row.shipWindowCovered) return 0;
  const qty = Math.round(Number(row.shipQty) || 0);
  return qty > 0 ? qty : 0;
}

export function assignTransferQty<T extends TransferCapRow>(
  items: T[],
  poolBySku: Map<string, number>,
): Array<T & { transferQty: number | null; domesticUntransferredQty: number }> {
  const groups = new Map<string, number[]>();
  items.forEach((item, index) => {
    const key = skuKey(item.skuCode);
    const list = groups.get(key) ?? [];
    list.push(index);
    groups.set(key, list);
  });
  const qtyByIndex = new Map<number, number>();
  for (const [key, indexes] of groups) {
    const pool = poolBySku.get(key) ?? 0;
    const allocated = allocateTransferPool(
      indexes.map((index) => shipGapForTransfer(items[index]!)),
      pool,
    );
    indexes.forEach((index, offset) => qtyByIndex.set(index, allocated[offset] ?? 0));
  }
  return items.map((item, index) => {
    const qty = qtyByIndex.get(index) ?? 0;
    return {
      ...item,
      domesticUntransferredQty: poolBySku.get(skuKey(item.skuCode)) ?? 0,
      transferQty: qty > 0 ? qty : null,
    };
  });
}

export async function loadDomesticUntransferredBySkuCode(
  skuCodes: string[],
): Promise<Map<string, number>> {
  const wanted = [...new Set(skuCodes.map(skuKey).filter(Boolean))];
  const totals = new Map<string, number>(wanted.map((code) => [code, 0]));
  if (!wanted.length) return totals;

  const rowData = sql`CASE
    WHEN jsonb_typeof(row_data) = 'string' THEN (row_data #>> '{}')::jsonb
    ELSE row_data
  END`;
  const queryResult = await db.execute(sql`
    SELECT ${rowData} AS "rowData"
    FROM procurement_list_rows
    WHERE list_type = 'purchase_follow_up'
      AND upper(trim(coalesce(
        ${rowData}->>'SKU',
        ${rowData}->>'sku',
        ${rowData}->>'sku_code',
        ${rowData}->>'WSKU',
        ''
      ))) IN (${sql.join(wanted.map((code) => sql`${code}`), sql`, `)})
  `);
  const summed = sumDomesticUntransferredBySku(
    Array.from(queryResult as unknown as Array<{ rowData: unknown }>).map((row) =>
      mirrorRowData(row.rowData),
    ),
  );
  for (const [code, qty] of summed) totals.set(code, qty);
  return totals;
}

export async function withDomesticTransferQty<T extends TransferCapRow>(items: T[]) {
  const pools = await loadDomesticUntransferredBySkuCode(items.map((item) => item.skuCode));
  return assignTransferQty(items, pools);
}
