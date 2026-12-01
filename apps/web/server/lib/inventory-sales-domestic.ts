import { and, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { db, inventorySalesDomesticSkus, skus } from '@scm/db';
import { parseForecastSkuQuery } from './forecast-sku-query.js';
import { parseProductScope, type ProductScope } from './planning-accessory-filter.js';

export type DomesticSkuFact = {
  skuId: string;
  skuCode: string;
  productScope: ProductScope;
  lifecycle: string | null;
  salesCountry: string | null;
  qtyDomesticUnshipped: number;
  networkSales30d: number;
};

export type DomesticOverviewNumbers = {
  applicable: boolean;
  qtySum: number | null;
  skuCount: number | null;
  /** 有动销件数 ÷（这些 SKU 近 30 日全网销量 ÷ 30） */
  weightedCoverDays: number | null;
  /** 有动销 SKU 各自可售天数的中位数 */
  medianCoverDays: number | null;
  velocityQtySum: number | null;
  noVelocityQtySum: number | null;
  withVelocitySkuCount: number | null;
};

export type DomesticSkuFilter = {
  q?: string;
  warehouseCodes?: string[];
  projectGroups?: string[];
  lifecycles?: string[];
  productScope?: string;
  salesCountry?: string;
  fulfillmentRegion?: string;
  projectGroupScope?: import('./data-scope.js').ProjectGroupScope;
};

export function buildDomesticSkuFact(input: {
  skuId: string;
  skuCode: string;
  productScope: ProductScope;
  lifecycle: string | null;
  salesCountry: string | null;
  qtyDomesticUnshipped: number;
  networkSales30d: number;
}): DomesticSkuFact | null {
  const qty = Math.max(0, Math.trunc(input.qtyDomesticUnshipped));
  if (qty <= 0) return null;
  return {
    skuId: input.skuId,
    skuCode: input.skuCode,
    productScope: input.productScope,
    lifecycle: input.lifecycle,
    salesCountry: input.salesCountry,
    qtyDomesticUnshipped: qty,
    networkSales30d: Math.max(0, Math.trunc(input.networkSales30d)),
  };
}

export function inactiveDomesticOverview(): DomesticOverviewNumbers {
  return {
    applicable: false,
    qtySum: null,
    skuCount: null,
    weightedCoverDays: null,
    medianCoverDays: null,
    velocityQtySum: null,
    noVelocityQtySum: null,
    withVelocitySkuCount: null,
  };
}

export function isDomesticOverviewApplicable(filters: {
  warehouseCodes?: string[];
  fulfillmentRegion?: string;
}): boolean {
  const warehouses = (filters.warehouseCodes ?? []).map((code) => code.trim()).filter(Boolean);
  if (warehouses.length > 0) return false;
  if ((filters.fulfillmentRegion ?? '').trim() !== '') return false;
  return true;
}

export function summarizeDomesticSkuFacts(
  facts: Array<{ qtyDomesticUnshipped: number; networkSales30d: number }>,
): DomesticOverviewNumbers {
  let qtySum = 0;
  let skuCount = 0;
  let withVelocitySkuCount = 0;
  let velocityQtySum = 0;
  let noVelocityQtySum = 0;
  let velocitySales30d = 0;
  const coverDays: number[] = [];
  for (const fact of facts) {
    const qty = fact.qtyDomesticUnshipped;
    if (!(qty > 0)) continue;
    skuCount += 1;
    qtySum += qty;
    if (fact.networkSales30d > 0) {
      withVelocitySkuCount += 1;
      velocityQtySum += qty;
      velocitySales30d += fact.networkSales30d;
      coverDays.push((qty * 30) / fact.networkSales30d);
    } else {
      noVelocityQtySum += qty;
    }
  }
  return {
    applicable: true,
    qtySum,
    skuCount,
    withVelocitySkuCount,
    velocityQtySum,
    noVelocityQtySum,
    weightedCoverDays: velocitySales30d > 0 ? (velocityQtySum * 30) / velocitySales30d : null,
    medianCoverDays: medianCont(coverDays),
  };
}

/** 与 PostgreSQL PERCENTILE_CONT(0.5) 相同的线性插值中位数。 */
function medianCont(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * 0.5;
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  const weight = rank - lo;
  return sorted[lo]! * (1 - weight) + sorted[hi]! * weight;
}

const DOMESTIC_FILTER_LIMIT = 50;
const DOMESTIC_NONE = '__none__';

function normalizeDomesticMulti(values: string[] | undefined, label: string): string[] | undefined {
  if (!values?.length) return undefined;
  const next = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (next.length > DOMESTIC_FILTER_LIMIT) throw new Error(`${label}最多选择 ${DOMESTIC_FILTER_LIMIT} 个`);
  return next.length ? next : undefined;
}

function domesticLifecycleSql(values: string[]): SQL | undefined {
  const hasNone = values.includes(DOMESTIC_NONE);
  const concretes = values.filter((value) => value !== DOMESTIC_NONE);
  const parts: SQL[] = [];
  if (hasNone) {
    parts.push(
      sql`(${inventorySalesDomesticSkus.lifecycle} IS NULL OR TRIM(${inventorySalesDomesticSkus.lifecycle}) = '')`,
    );
  }
  if (concretes.length) parts.push(inArray(inventorySalesDomesticSkus.lifecycle, concretes));
  if (!parts.length) return undefined;
  return parts.length === 1 ? parts[0]! : or(...parts);
}

export async function queryDomesticOverview(
  runId: string | null,
  filters: DomesticSkuFilter,
): Promise<DomesticOverviewNumbers> {
  if (!isDomesticOverviewApplicable(filters)) return inactiveDomesticOverview();
  if (!runId) return summarizeDomesticSkuFacts([]);

  const conditions: SQL[] = [eq(inventorySalesDomesticSkus.runId, runId)];
  const skuQuery = parseForecastSkuQuery(filters.q);
  if (skuQuery.kind === 'fuzzy') {
    conditions.push(ilike(inventorySalesDomesticSkus.skuCode, `%${skuQuery.token}%`));
  } else if (skuQuery.kind === 'exact') {
    if (skuQuery.codes.length > DOMESTIC_FILTER_LIMIT) {
      throw new Error(`SKU 最多填写 ${DOMESTIC_FILTER_LIMIT} 个`);
    }
    conditions.push(inArray(sql`upper(${inventorySalesDomesticSkus.skuCode})`, skuQuery.codes));
  }
  const projectGroups = normalizeDomesticMulti(filters.projectGroups, '项目组');
  if (projectGroups?.length) {
    conditions.push(
      inArray(
        inventorySalesDomesticSkus.skuId,
        db.select({ id: skus.id }).from(skus).where(inArray(skus.projectGroup, projectGroups)),
      ),
    );
  }
  const lifecycles = normalizeDomesticMulti(filters.lifecycles, '生命周期');
  if (lifecycles?.length) {
    const lifeCond = domesticLifecycleSql(lifecycles);
    if (lifeCond) conditions.push(lifeCond);
  }
  conditions.push(
    eq(inventorySalesDomesticSkus.productScope, parseProductScope(filters.productScope)),
  );
  if (filters.salesCountry) {
    conditions.push(eq(inventorySalesDomesticSkus.salesCountry, filters.salesCountry));
  }
  const scope = filters.projectGroupScope;
  if (scope && scope.mode === 'restricted') {
    if (scope.categoryKeys.length === 0) {
      conditions.push(sql`false`);
    } else {
      conditions.push(
        inArray(
          inventorySalesDomesticSkus.skuId,
          db
            .select({ id: skus.id })
            .from(skus)
            .where(
              sql`replace(trim(coalesce(${skus.category}, '')), '\\', '/') IN (${sql.join(
                scope.categoryKeys.map((key) => sql`${key}`),
                sql`, `,
              )})`,
            ),
        ),
      );
    }
  }

  const rows = await db
    .select({
      qtyDomesticUnshipped: inventorySalesDomesticSkus.qtyDomesticUnshipped,
      networkSales30d: inventorySalesDomesticSkus.networkSales30d,
    })
    .from(inventorySalesDomesticSkus)
    .where(and(...conditions));
  return summarizeDomesticSkuFacts(rows);
}