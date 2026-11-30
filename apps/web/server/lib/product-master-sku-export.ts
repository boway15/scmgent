import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { db, skus, spus } from '@scm/db';
import { buildCsv } from './csv-export.js';
import { buildPlanningExcludedSqlCondition } from './commercial-status.js';
import type { ProjectGroupScope } from './data-scope.js';
import { resolveScopedProjectGroups } from './data-scope.js';
import {
  readSkuPackagingFromEncodingMeta,
  readTurnoverSnapshotAt,
} from './inventory-turnover-snapshot.js';
import { pickLatestIso } from './pick-latest-iso.js';
import { normalizeReplenishLight, REPLENISH_LIGHT_LABEL } from './replenish-light.js';

const planningExcludedSql = buildPlanningExcludedSqlCondition({
  lifecycleColumnSql: 'skus.lifecycle',
  commercialStatusNormColumnSql: 'skus.commercial_status_norm',
});

export type ProductMasterSkuExportFilters = {
  q?: string;
  category?: string;
  projectGroup?: string;
  lifecycle?: string;
  salesCountry?: string;
  merchantCode?: string;
  ownerName?: string;
  developerName?: string;
  /** '1' = 疑似停售；'0' = 非疑似停售 */
  planningExcluded?: string;
};

function ilikeContains(raw: string): string {
  return `%${raw.trim().replace(/[%_\\]/g, '\\$&')}%`;
}

export function buildSkuOverviewWhere(query: ProductMasterSkuExportFilters): SQL | undefined {
  const parts: SQL[] = [];
  if (query.q?.trim()) {
    const pattern = ilikeContains(query.q);
    parts.push(or(ilike(skus.code, pattern), ilike(skus.name, pattern))!);
  }
  if (query.category?.trim()) {
    parts.push(ilike(skus.category, ilikeContains(query.category)));
  }
  if (query.projectGroup?.trim()) {
    parts.push(ilike(skus.projectGroup, ilikeContains(query.projectGroup)));
  }
  if (query.lifecycle?.trim()) {
    parts.push(ilike(skus.lifecycle, ilikeContains(query.lifecycle)));
  }
  if (query.salesCountry?.trim()) {
    parts.push(ilike(skus.salesCountry, ilikeContains(query.salesCountry)));
  }
  if (query.merchantCode?.trim()) {
    parts.push(ilike(skus.merchantCode, ilikeContains(query.merchantCode)));
  }
  if (query.ownerName?.trim()) {
    parts.push(ilike(skus.ownerName, ilikeContains(query.ownerName)));
  }
  if (query.developerName?.trim()) {
    parts.push(ilike(skus.developerName, ilikeContains(query.developerName)));
  }
  if (query.planningExcluded === '1') {
    parts.push(sql.raw(planningExcludedSql));
  } else if (query.planningExcluded === '0') {
    parts.push(sql.raw(`NOT (${planningExcludedSql})`));
  }
  return parts.length ? and(...parts) : undefined;
}

type ExportRow = {
  code: string;
  name: string;
  category: string | null;
  projectGroup: string | null;
  lifecycle: string | null;
  commercialStatus: string | null;
  commercialStatusNorm: string | null;
  salesCountry: string | null;
  productCategory: string | null;
  merchantCode: string | null;
  ownerName: string | null;
  developerName: string | null;
  merchantName: string | null;
  leadTimeDays: number | null;
  packDimensionsCm: string | null;
  volumeM3: string | null;
  grossWeightKg: string | null;
  updatedAt: string | null;
  replenishLight: string;
};

/** 与商品主数据 SKU 列表列对齐（不含操作列） */
const EXPORT_HEADERS = [
  'SKU',
  'SKU名称',
  '品类',
  '项目组',
  '生命周期(销量)',
  'ERP商业状态',
  '商业状态(归一化)',
  '销售国家',
  '产品分类',
  '供应商编码',
  '负责人',
  '开发人员',
  '供应商简称',
  '采购周期',
  '包装长宽高cm',
  '体积（m3）',
  '毛重（Kg）',
  '更新时间',
  '亮灯',
] as const;

export async function listProductMasterSkuExportRows(input: {
  filters: ProductMasterSkuExportFilters;
  projectGroupScope: ProjectGroupScope;
}): Promise<ExportRow[]> {
  const scoped = resolveScopedProjectGroups({
    scope: input.projectGroupScope,
    projectGroup: input.filters.projectGroup,
  });
  if (scoped.empty) return [];

  const where = and(
    buildSkuOverviewWhere({
      ...input.filters,
      projectGroup: input.projectGroupScope.mode === 'all' ? input.filters.projectGroup : undefined,
    }),
    input.projectGroupScope.mode === 'restricted' ? scoped.condition : undefined,
  );

  const rows = await db
    .select({
      code: skus.code,
      name: skus.name,
      category: skus.category,
      projectGroup: skus.projectGroup,
      lifecycle: skus.lifecycle,
      commercialStatus: skus.commercialStatus,
      commercialStatusNorm: skus.commercialStatusNorm,
      salesCountry: skus.salesCountry,
      productCategory: skus.productCategory,
      ownerName: skus.ownerName,
      developerName: skus.developerName,
      merchantCode: skus.merchantCode,
      merchantName: skus.merchantName,
      leadTimeDays: skus.leadTimeDays,
      replenishLight: skus.replenishLight,
      encodingMeta: skus.encodingMeta,
      skuUpdatedAt: skus.updatedAt,
      inventoryUpdatedAt: sql<Date | null>`(
        (SELECT max(created_at) FROM inventory_records ir WHERE ir.sku_id = ${skus.id})
      )`,
    })
    .from(skus)
    .leftJoin(spus, eq(spus.id, skus.spuId))
    .where(where)
    .orderBy(desc(skus.updatedAt));

  return rows.map((row) => {
    const pack = readSkuPackagingFromEncodingMeta(row.encodingMeta);
    const light = normalizeReplenishLight(row.replenishLight);
    return {
      code: row.code,
      name: row.name,
      category: row.category,
      projectGroup: row.projectGroup,
      lifecycle: row.lifecycle,
      commercialStatus: row.commercialStatus,
      commercialStatusNorm: row.commercialStatusNorm,
      salesCountry: row.salesCountry,
      productCategory: row.productCategory,
      merchantCode: row.merchantCode,
      ownerName: row.ownerName,
      developerName: row.developerName,
      merchantName: row.merchantName,
      leadTimeDays: row.leadTimeDays,
      packDimensionsCm: pack.packDimensionsCm ?? null,
      volumeM3: pack.volumeM3 ?? null,
      grossWeightKg: pack.grossWeightKg ?? null,
      updatedAt: pickLatestIso(
        row.skuUpdatedAt,
        row.inventoryUpdatedAt,
        readTurnoverSnapshotAt(row.encodingMeta),
      ),
      replenishLight: REPLENISH_LIGHT_LABEL[light],
    };
  });
}

export function buildProductMasterSkuExportCsv(rows: ExportRow[]): {
  headers: string[];
  bodyRows: Array<Array<string | number>>;
  csv: string;
} {
  const cell = (v: string | number | null | undefined) =>
    v == null || v === '' ? '' : typeof v === 'number' ? v : String(v);
  const headers = [...EXPORT_HEADERS];
  const bodyRows = rows.map((r) => [
    cell(r.code),
    cell(r.name),
    cell(r.category),
    cell(r.projectGroup),
    cell(r.lifecycle),
    cell(r.commercialStatus),
    cell(r.commercialStatusNorm),
    cell(r.salesCountry),
    cell(r.productCategory),
    cell(r.merchantCode),
    cell(r.ownerName),
    cell(r.developerName),
    cell(r.merchantName),
    cell(r.leadTimeDays),
    cell(r.packDimensionsCm),
    cell(r.volumeM3),
    cell(r.grossWeightKg),
    cell(r.updatedAt),
    cell(r.replenishLight),
  ]);
  return { headers, bodyRows, csv: buildCsv(headers, bodyRows) };
}
