import { inArray } from 'drizzle-orm';
import { db, skus } from '@scm/db';
import {
  extractFieldValue,
  listAllRecords,
  listBitableFields,
} from '../integrations/feishu-bitable.js';
import { getBitableAppToken } from './bitable-sync.js';
import { resolveTransferDetailColumns } from './stock-position.js';
import { publishTransferDetailSnapshot } from './transfer-detail-snapshot.js';

export const DEFAULT_TRANSFER_DETAIL_TABLE_ID = 'tblGAdexKRQdDIzA';
export const DEFAULT_TRANSFER_DETAIL_VIEW_ID = 'vewnE7iSY4';

export function getTransferDetailBitableConfig(): {
  configured: boolean;
  appToken?: string;
  tableId?: string;
  viewId?: string;
} {
  const appToken = getBitableAppToken('inventory_turnover');
  const tableId =
    process.env.FEISHU_BITABLE_TABLE_TRANSFER_DETAIL?.trim() ||
    DEFAULT_TRANSFER_DETAIL_TABLE_ID;
  const viewId =
    process.env.FEISHU_BITABLE_VIEW_TRANSFER_DETAIL?.trim() ||
    DEFAULT_TRANSFER_DETAIL_VIEW_ID;
  return {
    configured: Boolean(appToken && tableId && viewId),
    appToken,
    tableId,
    viewId,
  };
}

async function resolveSkuIdsByCodes(codes: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(codes.map((c) => c.trim()).filter(Boolean))];
  const map = new Map<string, string>();
  if (!unique.length) return map;
  const chunkSize = 500;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const rows = await db
      .select({ id: skus.id, code: skus.code })
      .from(skus)
      .where(inArray(skus.code, chunk));
    for (const row of rows) map.set(row.code, row.id);
  }
  return map;
}

export async function pullAndPublishTransferDetailFromFeishu(): Promise<{
  imported: number;
  skipped: number;
  snapshotDate: string;
  snapshotRowCount: number;
  snapshotRunId: string;
  columns: string[];
}> {
  const config = getTransferDetailBitableConfig();
  if (!config.configured || !config.appToken || !config.tableId || !config.viewId) {
    throw new Error(
      '调拨明细飞书多维表格未配置（需 FEISHU_BITABLE_PROCUREMENT_APP_TOKEN 或 FEISHU_BITABLE_APP_TOKEN）',
    );
  }

  const [fieldMetas, records] = await Promise.all([
    listBitableFields(config.appToken, config.tableId),
    listAllRecords(config.appToken, config.tableId, 'transfer_detail', {
      displayFormulaRef: true,
      viewId: config.viewId,
    }),
  ]);

  const columns = fieldMetas
    .map((f) => f.field_name?.trim())
    .filter((name): name is string => Boolean(name));

  const colMap = resolveTransferDetailColumns(columns.length ? columns : Object.keys(records[0]?.fields ?? {}));

  let skipped = 0;
  const draftItems: Array<{ skuCode: string; payload: Record<string, string> }> = [];

  for (const record of records) {
    const payload: Record<string, string> = {};
    for (const [key, value] of Object.entries(record.fields ?? {})) {
      payload[key] = extractFieldValue(value);
    }
    const skuCode = (payload[colMap.sku] ?? '').trim();
    if (!skuCode) {
      skipped += 1;
      continue;
    }
    draftItems.push({ skuCode, payload });
  }

  if (!draftItems.length) {
    throw new Error('调拨明细全部缺少 SKU，本次不发布。');
  }

  const skuMap = await resolveSkuIdsByCodes(draftItems.map((row) => row.skuCode));
  const items = draftItems.map((row) => ({
    skuCode: row.skuCode,
    skuId: skuMap.get(row.skuCode) ?? null,
    payload: row.payload,
  }));

  const published = await publishTransferDetailSnapshot({
    items,
    imported: items.length,
    columns,
  });

  return {
    imported: items.length,
    skipped,
    snapshotDate: published.snapshotDate,
    snapshotRowCount: published.rowCount,
    snapshotRunId: published.runId,
    columns,
  };
}
