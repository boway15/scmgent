/**
 * 库存概览历史销量：sales_history，窗口截止日 = 上海业务日 − 2（同步延迟）。
 * 区域×渠道列表按 sku × 履约区 × 平台；SKU 全网按 sku 合计。
 */

import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import { addDaysIso } from './inventory-iso-date.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import {
  INVENTORY_SALES_CUBE_SALES_LAG_DAYS,
  resolveSalesWindowAsOf,
} from './inventory-sales-cube.js';
import { normalizeSalesPlatformSync } from './sales-platform.js';

export type AlertSalesWindow = {
  sales7d: number;
  sales14d: number;
  sales30d: number;
};

export type AlertSalesUnit = {
  skuId: string;
  fulfillmentRegion: string | null;
  platform: string | null;
};

/** 与存销 Cube 同口径：MX/BR→EU，无法识别→UNMAPPED。 */
export const ALERT_SALES_REGION_SQL = sql`CASE
  WHEN station ILIKE '%墨西哥%' OR station ILIKE '%巴西%'
    OR station ILIKE '%mexico%' OR station ILIKE '%brazil%' THEN 'EU'
  WHEN upper(coalesce(sales_region, '')) IN ('MX', 'BR') THEN 'EU'
  WHEN upper(coalesce(sales_region, '')) IN ('US', 'CA', 'EU', 'UK', 'OTHER') THEN upper(sales_region)
  ELSE 'UNMAPPED'
END`;

export function alertSalesWindowKey(
  skuId: string,
  fulfillmentRegion: string | null | undefined,
  platform: string | null | undefined,
): string {
  return [
    skuId,
    (fulfillmentRegion ?? '').trim().toUpperCase(),
    (platform ?? '').trim().toUpperCase(),
  ].join('::');
}

export function alertSkuSalesWindowKey(skuId: string): string {
  return alertSalesWindowKey(skuId, null, null);
}

export function mergeAlertSalesWindow(
  target: AlertSalesWindow,
  add: AlertSalesWindow,
): AlertSalesWindow {
  return {
    sales7d: target.sales7d + add.sales7d,
    sales14d: target.sales14d + add.sales14d,
    sales30d: target.sales30d + add.sales30d,
  };
}

/** 将原始 channel 行归并到 sku::region::platform、sku::region（区域全平台合计）及 sku 合计。 */
export function accumulateAlertSalesWindowRows(
  rows: Array<{
    skuId: string;
    region: string;
    channel: string | null;
    sales7d: number;
    sales14d: number;
    sales30d: number;
  }>,
): {
  byUnit: Map<string, AlertSalesWindow>;
  byRegion: Map<string, AlertSalesWindow>;
  bySku: Map<string, AlertSalesWindow>;
} {
  const byUnit = new Map<string, AlertSalesWindow>();
  const byRegion = new Map<string, AlertSalesWindow>();
  const bySku = new Map<string, AlertSalesWindow>();
  for (const row of rows) {
    const slice: AlertSalesWindow = {
      sales7d: Number(row.sales7d) || 0,
      sales14d: Number(row.sales14d) || 0,
      sales30d: Number(row.sales30d) || 0,
    };
    if (slice.sales7d === 0 && slice.sales14d === 0 && slice.sales30d === 0) continue;
    const platform = normalizeSalesPlatformSync(row.channel);
    const region = (row.region || 'UNMAPPED').toUpperCase();
    const unitKey = alertSalesWindowKey(row.skuId, region, platform);
    byUnit.set(unitKey, mergeAlertSalesWindow(byUnit.get(unitKey) ?? emptyWindow(), slice));
    const regionKey = alertSalesWindowKey(row.skuId, region, null);
    byRegion.set(regionKey, mergeAlertSalesWindow(byRegion.get(regionKey) ?? emptyWindow(), slice));
    bySku.set(
      alertSkuSalesWindowKey(row.skuId),
      mergeAlertSalesWindow(bySku.get(alertSkuSalesWindowKey(row.skuId)) ?? emptyWindow(), slice),
    );
  }
  return { byUnit, byRegion, bySku };
}

function emptyWindow(): AlertSalesWindow {
  return { sales7d: 0, sales14d: 0, sales30d: 0 };
}

const SKU_CHUNK = 400;

export async function loadAlertSalesWindows(params: {
  skuIds: string[];
  businessDate?: string;
}): Promise<{
  byUnit: Map<string, AlertSalesWindow>;
  byRegion: Map<string, AlertSalesWindow>;
  bySku: Map<string, AlertSalesWindow>;
}> {
  const byUnit = new Map<string, AlertSalesWindow>();
  const byRegion = new Map<string, AlertSalesWindow>();
  const bySku = new Map<string, AlertSalesWindow>();
  if (!params.skuIds.length) return { byUnit, byRegion, bySku };

  const businessDate = params.businessDate ?? getShanghaiBusinessDate();
  const end = resolveSalesWindowAsOf(businessDate, INVENTORY_SALES_CUBE_SALES_LAG_DAYS);
  const start30 = addDaysIso(end, -29);
  const start14 = addDaysIso(end, -13);
  const start7 = addDaysIso(end, -6);

  for (let offset = 0; offset < params.skuIds.length; offset += SKU_CHUNK) {
    const chunk = params.skuIds.slice(offset, offset + SKU_CHUNK);
    const queryResult = await db.execute(sql`
      SELECT
        sku_id AS "skuId",
        ${ALERT_SALES_REGION_SQL} AS "region",
        channel AS "channel",
        COALESCE(SUM(qty_sold) FILTER (WHERE sale_date BETWEEN ${start7} AND ${end}), 0)::int AS "sales7d",
        COALESCE(SUM(qty_sold) FILTER (WHERE sale_date BETWEEN ${start14} AND ${end}), 0)::int AS "sales14d",
        COALESCE(SUM(qty_sold) FILTER (WHERE sale_date BETWEEN ${start30} AND ${end}), 0)::int AS "sales30d"
      FROM sales_history
      WHERE sku_id IN (${sql.join(
        chunk.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        AND sale_date BETWEEN ${start30} AND ${end}
      GROUP BY sku_id, ${ALERT_SALES_REGION_SQL}, channel
    `);

    const { byUnit: unitChunk, byRegion: regionChunk, bySku: skuChunk } =
      accumulateAlertSalesWindowRows(
        Array.from(
          queryResult as unknown as Array<{
            skuId: string;
            region: string;
            channel: string | null;
            sales7d: number;
            sales14d: number;
            sales30d: number;
          }>,
        ),
      );
    for (const [key, value] of unitChunk) {
      byUnit.set(key, mergeAlertSalesWindow(byUnit.get(key) ?? emptyWindow(), value));
    }
    for (const [key, value] of regionChunk) {
      byRegion.set(key, mergeAlertSalesWindow(byRegion.get(key) ?? emptyWindow(), value));
    }
    for (const [key, value] of skuChunk) {
      bySku.set(key, mergeAlertSalesWindow(bySku.get(key) ?? emptyWindow(), value));
    }
  }

  return { byUnit, byRegion, bySku };
}

export function pickAlertSalesWindow(
  maps: {
    byUnit: Map<string, AlertSalesWindow>;
    byRegion?: Map<string, AlertSalesWindow>;
    bySku: Map<string, AlertSalesWindow>;
  },
  unit: AlertSalesUnit,
): AlertSalesWindow | null {
  if (unit.fulfillmentRegion && !unit.platform) {
    return maps.byRegion?.get(alertSalesWindowKey(unit.skuId, unit.fulfillmentRegion, null)) ?? null;
  }
  if (unit.fulfillmentRegion || unit.platform) {
    const hit = maps.byUnit.get(
      alertSalesWindowKey(unit.skuId, unit.fulfillmentRegion, unit.platform),
    );
    if (hit) return hit;
    return null;
  }
  return maps.bySku.get(alertSkuSalesWindowKey(unit.skuId)) ?? null;
}
