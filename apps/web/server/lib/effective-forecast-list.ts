import { and, asc, eq, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { db, salesForecastMonthly, salesForecastVersions, salesPlatforms, skus } from '@scm/db';
import { buildCsv, excelKeepYmText } from './csv-export.js';
import { meanOfLastThreePositive } from './demand-plan-resolve.js';
import { roundDaily } from './forecast-baseline.js';
import {
  loadMergedPublishedForecastBySkuIds,
  loadPublishedLeafForecastBySkuIds,
} from './forecast-published-resolve.js';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import { productScopeSql, type ProductScope } from './planning-accessory-filter.js';

export const EFFECTIVE_FORECAST_MONTHS = 6;

export type EffectiveForecastGrain = 'network' | 'leaf';

export type EffectiveForecastRow = {
  skuId: string;
  skuCode: string;
  skuName: string | null;
  salesRegion: string | null;
  platform: string | null;
  versionId: string | null;
  versionNo: string | null;
  publishedAt: string | null;
  currentDaily: number | null;
  tailDaily: number | null;
  values: Array<number | null>;
};

export type EffectiveForecastListResult = {
  businessDate: string;
  months: string[];
  grain: EffectiveForecastGrain;
  items: EffectiveForecastRow[];
  total: number;
  page: number;
  pageSize: number;
};

export function shiftYearMonth(yearMonth: string, offset: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!match) return yearMonth;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 从业务日所在月起，连续 count 个月，供生效预测列表的列头。 */
export function effectiveForecastMonths(businessDate: string, count = EFFECTIVE_FORECAST_MONTHS): string[] {
  const start = businessDate.slice(0, 7);
  return Array.from({ length: count }, (_, index) => shiftYearMonth(start, index));
}

/**
 * 把一条月曲线铺到固定列上。
 * 当期日均是业务日所在月；期后日均是整条曲线里最近 3 个有销量月份的均值。
 */
export function effectiveForecastSeries(
  dailyByMonth: Map<string, number>,
  months: string[],
): { values: Array<number | null>; currentDaily: number | null; tailDaily: number | null } {
  const values = months.map((month) =>
    dailyByMonth.has(month) ? roundDaily(dailyByMonth.get(month) ?? 0) : null,
  );
  const tail = meanOfLastThreePositive(dailyByMonth);
  return {
    values,
    currentDaily: values[0] ?? null,
    tailDaily: tail > 0 ? roundDaily(tail) : null,
  };
}

/** 每个 SKU 只保留最近一次已发布、且含区域叶子的版本。 */
function latestPublishedVersions() {
  return db
    .selectDistinctOn([salesForecastMonthly.skuId], {
      skuId: salesForecastMonthly.skuId,
      versionId: salesForecastVersions.id,
      versionNo: salesForecastVersions.versionNo,
    })
    .from(salesForecastMonthly)
    .innerJoin(
      salesForecastVersions,
      and(
        eq(salesForecastVersions.id, salesForecastMonthly.versionId),
        eq(salesForecastVersions.status, 'published'),
      ),
    )
    .where(ne(salesForecastMonthly.salesRegion, 'ALL'))
    .orderBy(
      salesForecastMonthly.skuId,
      sql`${salesForecastVersions.publishedAt} desc nulls last`,
      sql`${salesForecastVersions.id} desc`,
    )
    .as('latest_published');
}

export function effectiveForecastExportHeaders(
  grain: EffectiveForecastGrain,
  months: string[],
): string[] {
  return [
    'SKU',
    '名称',
    ...(grain === 'leaf' ? ['区域', '平台'] : []),
    '版本',
    '发布时间',
    '当期日均',
    ...months.map((month) => excelKeepYmText(month)),
    '期后日均',
  ];
}

function formatExportDateTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export async function listEffectiveForecasts(input: {
  grain: EffectiveForecastGrain;
  q?: string;
  versionNo?: string;
  region?: string;
  platform?: string;
  productScope: ProductScope;
  scopeCondition?: SQL;
  page: number;
  pageSize: number;
  now?: Date;
}): Promise<EffectiveForecastListResult> {
  const businessDate = getShanghaiBusinessDate(input.now);
  const months = effectiveForecastMonths(businessDate);
  const page = input.page;
  const pageSize = input.pageSize;
  const region = input.grain === 'leaf' ? input.region?.trim().toUpperCase() || undefined : undefined;
  const platform = input.grain === 'leaf' ? input.platform?.trim().toUpperCase() || undefined : undefined;
  const versionNo = input.versionNo?.trim() || undefined;
  const latest = latestPublishedVersions();
  const conditions = [
    productScopeSql(input.productScope),
    ...(input.scopeCondition ? [input.scopeCondition] : []),
  ];
  if (versionNo) {
    const matched = ilike(latest.versionNo, `%${versionNo}%`);
    if (matched) conditions.push(matched);
  }
  if (region || platform) {
    conditions.push(sql`exists (
      select 1
      from sales_forecast_monthly leaf
      where leaf.sku_id = ${latest.skuId}
        and leaf.version_id = ${latest.versionId}
        ${region ? sql`and leaf.sales_region = ${region}` : sql``}
        ${platform ? sql`and upper(leaf.platform) = ${platform}` : sql``}
    )`);
  }
  const keyword = input.q?.trim();
  if (keyword) {
    const pattern = `%${keyword}%`;
    const matched = or(ilike(skus.code, pattern), ilike(skus.name, pattern));
    if (matched) conditions.push(matched);
  }
  const where = and(...conditions);

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(skus)
    .innerJoin(latest, eq(latest.skuId, skus.id))
    .where(where);
  const pageRows = await db
    .select({ id: skus.id, code: skus.code, name: skus.name })
    .from(skus)
    .innerJoin(latest, eq(latest.skuId, skus.id))
    .where(where)
    .orderBy(skus.code)
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const skuIds = pageRows.map((row) => row.id);
  const curves = new Map<string, Array<{
    salesRegion: string | null;
    platform: string | null;
    versionId: string | null;
    map: Map<string, number>;
  }>>();

  if (input.grain === 'network') {
    const merged = await loadMergedPublishedForecastBySkuIds(skuIds);
    for (const skuId of skuIds) {
      const entry = merged.get(skuId);
      curves.set(skuId, [{
        salesRegion: null,
        platform: null,
        versionId: entry?.versionId ?? null,
        map: entry?.map ?? new Map(),
      }]);
    }
  } else {
    const leaves = await loadPublishedLeafForecastBySkuIds(skuIds);
    for (const skuId of skuIds) {
      const rows = [...(leaves.get(skuId)?.values() ?? [])]
        .filter((entry) => !region || entry.salesRegion === region)
        .filter((entry) => !platform || entry.platform.toUpperCase() === platform)
        .sort((left, right) =>
          left.salesRegion.localeCompare(right.salesRegion) || left.platform.localeCompare(right.platform),
        )
        .map((entry) => ({
          salesRegion: entry.salesRegion,
          platform: entry.platform,
          versionId: entry.versionId,
          map: entry.map,
        }));
      curves.set(skuId, rows);
    }
  }

  const versionIds = [...new Set(
    [...curves.values()].flatMap((rows) => rows.map((row) => row.versionId).filter((id): id is string => Boolean(id))),
  )];
  const versionRows = versionIds.length
    ? await db
      .select({
        id: salesForecastVersions.id,
        versionNo: salesForecastVersions.versionNo,
        publishedAt: salesForecastVersions.publishedAt,
      })
      .from(salesForecastVersions)
      .where(inArray(salesForecastVersions.id, versionIds))
    : [];
  const versionById = new Map(versionRows.map((row) => [row.id, row]));

  const items: EffectiveForecastRow[] = [];
  for (const sku of pageRows) {
    for (const curve of curves.get(sku.id) ?? []) {
      const series = effectiveForecastSeries(curve.map, months);
      const version = curve.versionId ? versionById.get(curve.versionId) : undefined;
      items.push({
        skuId: sku.id,
        skuCode: sku.code,
        skuName: sku.name,
        salesRegion: curve.salesRegion,
        platform: curve.platform,
        versionId: curve.versionId,
        versionNo: version?.versionNo ?? null,
        publishedAt: version?.publishedAt ? new Date(version.publishedAt).toISOString() : null,
        currentDaily: series.currentDaily,
        tailDaily: series.tailDaily,
        values: series.values,
      });
    }
  }

  return {
    businessDate,
    months,
    grain: input.grain,
    items,
    total: Number(total ?? 0),
    page,
    pageSize,
  };
}

export async function listEffectiveForecastOptions(input: {
  productScope: ProductScope;
  scopeCondition?: SQL;
}): Promise<{ regions: string[]; platforms: Array<{ code: string; name: string }> }> {
  const where = and(
    eq(salesForecastVersions.status, 'published'),
    ne(salesForecastMonthly.salesRegion, 'ALL'),
    productScopeSql(input.productScope),
    ...(input.scopeCondition ? [input.scopeCondition] : []),
  );
  const regionRows = await db
    .selectDistinct({ region: salesForecastMonthly.salesRegion })
    .from(salesForecastMonthly)
    .innerJoin(salesForecastVersions, eq(salesForecastVersions.id, salesForecastMonthly.versionId))
    .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    .where(where)
    .orderBy(asc(salesForecastMonthly.salesRegion));
  const platformRows = await db
    .selectDistinct({ platform: salesForecastMonthly.platform })
    .from(salesForecastMonthly)
    .innerJoin(salesForecastVersions, eq(salesForecastVersions.id, salesForecastMonthly.versionId))
    .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    .where(where);
  const codes = [...new Set(platformRows.map((row) => row.platform.trim().toUpperCase()).filter(Boolean))].sort();
  const names = codes.length
    ? await db
      .select({ code: salesPlatforms.code, name: salesPlatforms.name, sortOrder: salesPlatforms.sortOrder })
      .from(salesPlatforms)
      .where(inArray(salesPlatforms.code, codes))
    : [];
  const nameByCode = new Map(names.map((row) => [row.code.toUpperCase(), row]));
  const platforms = codes
    .map((code) => ({
      code,
      name: nameByCode.get(code)?.name || code,
      sortOrder: nameByCode.get(code)?.sortOrder ?? 999,
    }))
    .sort((left, right) => left.sortOrder - right.sortOrder || left.code.localeCompare(right.code))
    .map(({ code, name }) => ({ code, name }));
  return {
    regions: regionRows.map((row) => row.region).filter((region) => region && region !== 'ALL'),
    platforms,
  };
}

export async function buildEffectiveForecastExportCsv(input: Omit<
  Parameters<typeof listEffectiveForecasts>[0],
  'page' | 'pageSize'
>): Promise<{ csv: string; rowCount: number }> {
  const pageSize = 200;
  const collected: EffectiveForecastRow[] = [];
  let months: string[] = effectiveForecastMonths(getShanghaiBusinessDate(input.now));
  let page = 1;
  let skuTotal = 0;
  while (page <= 500) {
    const result = await listEffectiveForecasts({ ...input, page, pageSize });
    months = result.months;
    skuTotal = result.total;
    collected.push(...result.items);
    if (page * pageSize >= skuTotal || result.total === 0) break;
    page += 1;
  }
  const headers = effectiveForecastExportHeaders(input.grain, months);
  const rows = collected.map((row) => [
    row.skuCode,
    row.skuName ?? '',
    ...(input.grain === 'leaf' ? [row.salesRegion ?? '', row.platform ?? ''] : []),
    row.versionNo ?? '',
    formatExportDateTime(row.publishedAt),
    row.currentDaily,
    ...row.values,
    row.tailDaily,
  ]);
  return { csv: buildCsv(headers, rows), rowCount: rows.length };
}
