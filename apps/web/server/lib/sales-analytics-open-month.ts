import { sql } from 'drizzle-orm';
import { db } from '@scm/db';
import type { ProjectGroupScope } from './data-scope.js';
import { skuProjectGroupScopeClause } from './data-scope.js';
import { productScopeOnSkuAlias, type ProductScope } from './planning-accessory-filter.js';

export type OpenMonthDailyRow = { date: string; qty: number };

/** 当年 11 月 1 日到数据截止日的日销量，供未结束月份补网一和周末。 */
export async function loadOpenMonthDaily(
  productScope: ProductScope,
  scope: ProjectGroupScope,
  asOf: string | null | undefined,
): Promise<OpenMonthDailyRow[]> {
  if (!asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return [];
  const from = `${asOf.slice(0, 4)}-11-01`;
  if (from > asOf) return [];
  const result = await db.execute(sql`
    SELECT sh.sale_date::text AS date, sum(sh.qty_sold)::int AS qty
    FROM sales_history sh
    LEFT JOIN skus s ON s.id = sh.sku_id
    WHERE sh.sale_date >= ${from}::date
      AND sh.sale_date <= ${asOf}::date
      ${productScopeOnSkuAlias(productScope, 's')}
      ${skuProjectGroupScopeClause(scope, 's')}
    GROUP BY sh.sale_date
    ORDER BY sh.sale_date
  `);
  return Array.from(result as unknown as Array<{ date: string; qty: number }>).map((row) => ({
    date: String(row.date).slice(0, 10),
    qty: Number(row.qty) || 0,
  }));
}
