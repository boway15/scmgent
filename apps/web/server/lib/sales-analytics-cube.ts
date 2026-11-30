import { and, desc, eq, gt, lt, notInArray, sql } from 'drizzle-orm';
import {
  db,
  salesAnalyticsCubeSnapshots,
  salesHistory,
  salesHistoryMonthly,
  salesPlatforms,
  skus,
  warehouses,
  type SalesAnalyticsCubePayload,
} from '@scm/db';
import { stationForWarehouse } from './forecast-demand.js';
import { isAccessorySku } from './sku-encoding.js';
import type { ProductScope } from './planning-accessory-filter.js';
import { shouldAggregateCalendarMonth } from './sales-history-monthly.js';
import { normalizeSalesPlatformSync } from './sales-platform.js';
import {
  ANALYTICS_SITE_ORDER,
  extractAnalyticsCategoryLeaf,
  extractAnalyticsDept,
  isoWeekLabel,
  resolveAnalyticsSite,
  type AnalyticsSite,
} from './sales-analytics-dims.js';
import { extractProjectGroupFromCategory } from './sku-category.js';
import type { ProjectGroupScope } from './data-scope.js';
import { dashboardInheritedSeasonality } from '../../src/lib/sales-analytics-forecast.js';

export type CubeQtyBucket = 'both' | 'month' | 'week';

export type CubeSourceRow = {
  saleDate: string;
  qtySold: number;
  station?: string | null;
  warehouseCode?: string | null;
  channel?: string | null;
  category?: string | null;
  /**
   * both: 计入月与周（日表里该月完整保留）。
   * month: 只计入月（月表历史，没有日）。
   * week: 只计入周（该月日表已被裁成残月，月销量改由月表承担）。
   */
  bucket?: CubeQtyBucket;
};

/** 日行是否还能代表整月。月起始日早于日表最早日期时，该月已不完整。 */
export function bucketForDailySale(
  saleDate: string,
  dailyMinDate: string | null,
): CubeQtyBucket {
  const y = Number(saleDate.slice(0, 4));
  const m = Number(saleDate.slice(5, 7));
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return 'both';
  if (!dailyMinDate) return 'both';
  return shouldAggregateCalendarMonth(y, m, dailyMinDate) ? 'both' : 'week';
}

type EntityAcc = {
  s: string;
  b: string;
  c: string;
  p: string;
  g: string | null;
  monthQty: Map<string, number>;
  weekQty: Map<string, number>;
};

const HISTORY_PAGE_SIZE = 5_000;
const SNAPSHOT_KEEP = 5;
/** Rebuilds interrupted by process restart leave status=running forever without this TTL. */
const STALE_RUNNING_MS = 10 * 60 * 1000;

/** Mark long-stuck running snapshots as failed so UI / rebuild can proceed. */
export async function clearStaleRunningCubeSnapshots(
  now = new Date(),
  maxAgeMs = STALE_RUNNING_MS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - maxAgeMs);
  const updated = await db
    .update(salesAnalyticsCubeSnapshots)
    .set({
      status: 'failed',
      errorMessage: `rebuild timed out or process restarted (running > ${Math.round(maxAgeMs / 60000)} min)`,
    })
    .where(
      and(
        eq(salesAnalyticsCubeSnapshots.status, 'running'),
        lt(salesAnalyticsCubeSnapshots.createdAt, cutoff),
      ),
    )
    .returning({ id: salesAnalyticsCubeSnapshots.id });
  return updated.length;
}

function dimKey(s: string, b: string, c: string, p: string, g: string | null): string {
  return `${s}\0${b}\0${c}\0${p}\0${g ?? ''}`;
}

function platformDisplayName(
  channel: string | null | undefined,
  platformNameByCode: Map<string, string>,
): string {
  const code = normalizeSalesPlatformSync(channel);
  if (code === 'UNKNOWN') return '(未标注平台)';
  return platformNameByCode.get(code) ?? code;
}

function uniqueSorted(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

type CubeAccState = {
  monthSet: Set<string>;
  weekSet: Set<string>;
  entities: Map<string, EntityAcc>;
  totalSales: number;
  dateStart: string | null;
  dateEnd: string | null;
  recordCount: number;
};

function createCubeAccumulator(): CubeAccState {
  return {
    monthSet: new Set(),
    weekSet: new Set(),
    entities: new Map(),
    totalSales: 0,
    dateStart: null,
    dateEnd: null,
    recordCount: 0,
  };
}

/** Incremental path used by rebuild (page-by-page) and by accumulateCubeRows. */
function accumulateCubeRowsInto(
  state: CubeAccState,
  rows: CubeSourceRow[],
  warehouseStationByCode: Map<string, string>,
  platformNameByCode: Map<string, string>,
): void {
  state.recordCount += rows.length;

  for (const row of rows) {
    const saleDate = String(row.saleDate ?? '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate)) continue;

    const qty = Number(row.qtySold);
    const safeQty = Number.isFinite(qty) ? qty : 0;
    const bucket = row.bucket ?? 'both';
    if (bucket !== 'week') state.totalSales += safeQty;

    if (!state.dateStart || saleDate < state.dateStart) state.dateStart = saleDate;
    if (!state.dateEnd || saleDate > state.dateEnd) state.dateEnd = saleDate;

    const month = saleDate.slice(0, 7);
    const week = bucket === 'month' ? null : isoWeekLabel(saleDate);
    if (bucket !== 'week') state.monthSet.add(month);
    if (week) state.weekSet.add(week);

    const s = resolveAnalyticsSite({
      station: row.station,
      category: row.category,
      warehouseCode: row.warehouseCode,
      warehouseStationByCode,
    });
    const b = extractAnalyticsDept(row.category);
    const c = extractAnalyticsCategoryLeaf(row.category);
    const p = platformDisplayName(row.channel, platformNameByCode);
    const g = extractProjectGroupFromCategory(row.category);

    const key = dimKey(s, b, c, p, g);
    let ent = state.entities.get(key);
    if (!ent) {
      ent = { s, b, c, p, g, monthQty: new Map(), weekQty: new Map() };
      state.entities.set(key, ent);
    }
    if (bucket !== 'week') {
      ent.monthQty.set(month, (ent.monthQty.get(month) ?? 0) + safeQty);
    }
    if (week) ent.weekQty.set(week, (ent.weekQty.get(week) ?? 0) + safeQty);
  }
}

function finalizeCubeAccumulator(state: CubeAccState): SalesAnalyticsCubePayload {
  const months = Array.from(state.monthSet).sort();
  const weeks = Array.from(state.weekSet).sort();

  const data = Array.from(state.entities.values()).map((ent) => ({
    s: ent.s,
    b: ent.b,
    c: ent.c,
    p: ent.p,
    g: ent.g,
    v: months.map((m) => ent.monthQty.get(m) ?? 0),
    vw: weeks.map((w) => ent.weekQty.get(w) ?? 0),
  }));

  const projectGroups = uniqueSorted(
    data.map((d) => d.g).filter((g): g is string => Boolean(g?.trim())),
  );

  const meta: SalesAnalyticsCubePayload['meta'] = {
    generatedAt: new Date().toISOString(),
    dateStart: state.dateStart,
    dateEnd: state.dateEnd,
    weekStart: weeks[0] ?? null,
    weekEnd: weeks.length ? weeks[weeks.length - 1]! : null,
    recordCount: state.recordCount,
    totalSales: state.totalSales,
    sites: orderSites(data.map((d) => d.s)),
    depts: uniqueSorted(data.map((d) => d.b)),
    categories: uniqueSorted(data.map((d) => d.c)),
    platforms: uniqueSorted(data.map((d) => d.p)),
    projectGroups,
  };

  return { meta, months, weeks, data };
}

/** 立方是否已带项目组维度 g（旧快照无此字段）。 */
export function cubeHasProjectGroupDim(cube: SalesAnalyticsCubePayload): boolean {
  if (cube.data.length === 0) {
    return Array.isArray(cube.meta.projectGroups);
  }
  return cube.data.every((row) => Object.prototype.hasOwnProperty.call(row, 'g'));
}

/**
 * 按用户项目组范围裁剪立方。受限且旧快照无 g 时返回 error。
 * g 与 projectGroupKeys 同为品类路径中间段；groups 是逻辑编号，不能用来比对。
 * 未分组（g 为空）对受限用户不可见。
 */
export function filterCubeByProjectGroupScope(
  cube: SalesAnalyticsCubePayload,
  scope: ProjectGroupScope,
): { ok: true; cube: SalesAnalyticsCubePayload } | { ok: false; error: 'CUBE_SCOPE_STALE' } {
  if (scope.mode === 'all') return { ok: true, cube };

  if (!cubeHasProjectGroupDim(cube)) {
    return { ok: false, error: 'CUBE_SCOPE_STALE' };
  }

  const allowed = new Set(scope.projectGroupKeys);
  const data = cube.data.filter((row) => {
    const g = row.g?.trim();
    return Boolean(g && allowed.has(g));
  });

  const totalSales = data.reduce(
    (sum, row) => sum + row.v.reduce((a, b) => a + b, 0),
    0,
  );

  const meta: SalesAnalyticsCubePayload['meta'] = {
    ...cube.meta,
    totalSales,
    sites: orderSites(data.map((d) => d.s)),
    depts: uniqueSorted(data.map((d) => d.b)),
    categories: uniqueSorted(data.map((d) => d.c)),
    platforms: uniqueSorted(data.map((d) => d.p)),
    projectGroups: uniqueSorted(
      data.map((d) => d.g).filter((g): g is string => Boolean(g?.trim())),
    ),
  };

  return { ok: true, cube: { ...cube, meta, data } };
}

/**
 * 在项目组裁剪之前计算全量季节因子，并挂到 meta 上。
 * 因子是比值，随后的权限过滤会保留它，但不会把其他项目组的销量带给受限用户。
 */
export function attachDashboardSeasonality(
  cube: SalesAnalyticsCubePayload,
  now: Date = new Date(),
): SalesAnalyticsCubePayload {
  if (cube.months.length === 0 || cube.data.length === 0) return cube;
  const n = cube.months.length;
  const series = new Array<number>(n).fill(0);
  for (const row of cube.data) {
    for (let i = 0; i < n; i++) series[i] += row.v[i] ?? 0;
  }
  const seasonality = dashboardInheritedSeasonality(series, cube.months, now);
  if (!seasonality) return cube;
  return { ...cube, meta: { ...cube.meta, seasonality } };
}

function orderSites(sites: string[]): string[] {
  const present = new Set(sites);
  const ordered = ANALYTICS_SITE_ORDER.filter((s) => present.has(s));
  const rest = uniqueSorted(sites.filter((s) => !ANALYTICS_SITE_ORDER.includes(s as AnalyticsSite)));
  return [...ordered, ...rest];
}

/** Pure aggregator: daily sales_history rows → month/week cube payload (no DB). */
export function accumulateCubeRows(
  rows: CubeSourceRow[],
  warehouseStationByCode: Map<string, string>,
  platformNameByCode: Map<string, string>,
): SalesAnalyticsCubePayload {
  const state = createCubeAccumulator();
  accumulateCubeRowsInto(state, rows, warehouseStationByCode, platformNameByCode);
  return finalizeCubeAccumulator(state);
}

function emptyAccessoryCubeFromGoods(goods: SalesAnalyticsCubePayload, note: string): SalesAnalyticsCubePayload {
  return {
    meta: {
      ...goods.meta,
      recordCount: 0,
      totalSales: 0,
      note,
    },
    months: goods.months,
    weeks: goods.weeks,
    data: [],
  };
}

export async function getLatestReadyCube(
  productScope: ProductScope = 'goods',
): Promise<SalesAnalyticsCubePayload | null> {
  const [row] = await db
    .select({
      payload: salesAnalyticsCubeSnapshots.payload,
      payloadAccessory: salesAnalyticsCubeSnapshots.payloadAccessory,
    })
    .from(salesAnalyticsCubeSnapshots)
    .where(eq(salesAnalyticsCubeSnapshots.status, 'ready'))
    .orderBy(desc(salesAnalyticsCubeSnapshots.generatedAt))
    .limit(1);

  if (!row?.payload) return null;

  if (productScope === 'accessory') {
    if (row.payloadAccessory) return row.payloadAccessory;
    return emptyAccessoryCubeFromGoods(
      row.payload,
      '当前快照尚未拆分配件，请重新生成销量分析',
    );
  }

  if (!row.payloadAccessory) {
    return {
      ...row.payload,
      meta: { ...row.payload.meta, scopePending: true },
    };
  }
  return row.payload;
}

export async function getCubeStatus(): Promise<{
  running: boolean;
  generatedAt: string | null;
  meta: SalesAnalyticsCubePayload['meta'] | null;
  errorMessage: string | null;
}> {
  await clearStaleRunningCubeSnapshots();

  const [[running], [ready], [failed]] = await Promise.all([
    db
      .select({ id: salesAnalyticsCubeSnapshots.id })
      .from(salesAnalyticsCubeSnapshots)
      .where(eq(salesAnalyticsCubeSnapshots.status, 'running'))
      .limit(1),
    db
      .select({
        generatedAt: salesAnalyticsCubeSnapshots.generatedAt,
        meta: salesAnalyticsCubeSnapshots.meta,
        createdAt: salesAnalyticsCubeSnapshots.createdAt,
      })
      .from(salesAnalyticsCubeSnapshots)
      .where(eq(salesAnalyticsCubeSnapshots.status, 'ready'))
      .orderBy(desc(salesAnalyticsCubeSnapshots.generatedAt))
      .limit(1),
    db
      .select({
        errorMessage: salesAnalyticsCubeSnapshots.errorMessage,
        createdAt: salesAnalyticsCubeSnapshots.createdAt,
      })
      .from(salesAnalyticsCubeSnapshots)
      .where(eq(salesAnalyticsCubeSnapshots.status, 'failed'))
      .orderBy(desc(salesAnalyticsCubeSnapshots.createdAt))
      .limit(1),
  ]);

  // Surface failure only when it is newer than the latest ready cube (or no ready exists).
  const showFailed =
    Boolean(failed?.errorMessage) &&
    (!ready?.createdAt || (failed!.createdAt != null && failed!.createdAt > ready.createdAt));

  return {
    running: Boolean(running),
    generatedAt: ready?.generatedAt ? ready.generatedAt.toISOString() : null,
    meta: ready?.meta ?? null,
    errorMessage: showFailed ? (failed?.errorMessage ?? null) : null,
  };
}

async function loadWarehouseStationMap(): Promise<Map<string, string>> {
  const rows = await db
    .select({
      code: warehouses.code,
      regionGroup: warehouses.regionGroup,
      countryCode: warehouses.countryCode,
    })
    .from(warehouses);
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.code, stationForWarehouse(row.regionGroup, row.countryCode));
  }
  return map;
}

async function loadPlatformNameMap(): Promise<Map<string, string>> {
  const rows = await db
    .select({ code: salesPlatforms.code, name: salesPlatforms.name })
    .from(salesPlatforms);
  return new Map(rows.map((r) => [r.code, r.name]));
}

async function loadSalesHistoryMinDate(): Promise<string | null> {
  const [row] = await db
    .select({ minDate: sql<string | null>`min(${salesHistory.saleDate})::text` })
    .from(salesHistory);
  const raw = row?.minDate?.slice(0, 10) ?? '';
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

function pushScopedRow(
  row: CubeSourceRow,
  skuCode: string | null | undefined,
  skuKind: string | null | undefined,
  goodsPage: CubeSourceRow[],
  accessoryPage: CubeSourceRow[],
): void {
  if (isAccessorySku({ code: skuCode, skuKind })) accessoryPage.push(row);
  else goodsPage.push(row);
}

function flushCubePages(
  goodsPage: CubeSourceRow[],
  accessoryPage: CubeSourceRow[],
  stateGoods: CubeAccState,
  stateAccessory: CubeAccState,
  warehouseStationByCode: Map<string, string>,
  platformNameByCode: Map<string, string>,
): void {
  if (goodsPage.length) {
    accumulateCubeRowsInto(stateGoods, goodsPage, warehouseStationByCode, platformNameByCode);
  }
  if (accessoryPage.length) {
    accumulateCubeRowsInto(stateAccessory, accessoryPage, warehouseStationByCode, platformNameByCode);
  }
}

async function accumulateSalesHistoryPagesDual(
  warehouseStationByCode: Map<string, string>,
  platformNameByCode: Map<string, string>,
): Promise<{ goods: SalesAnalyticsCubePayload; accessory: SalesAnalyticsCubePayload }> {
  const stateGoods = createCubeAccumulator();
  const stateAccessory = createCubeAccumulator();
  const dailyMinDate = await loadSalesHistoryMinDate();

  let cursor: string | null = null;
  for (;;) {
    const batch = await db
      .select({
        id: salesHistory.id,
        saleDate: salesHistory.saleDate,
        qtySold: salesHistory.qtySold,
        station: salesHistory.station,
        warehouseCode: salesHistory.warehouseCode,
        channel: salesHistory.channel,
        category: sql<string | null>`coalesce(${salesHistory.category}, ${skus.category})`,
        skuCode: skus.code,
        skuKind: skus.skuKind,
      })
      .from(salesHistory)
      .leftJoin(skus, eq(skus.id, salesHistory.skuId))
      .where(cursor ? gt(salesHistory.id, cursor) : undefined)
      .orderBy(salesHistory.id)
      .limit(HISTORY_PAGE_SIZE);

    if (!batch.length) break;

    const goodsPage: CubeSourceRow[] = [];
    const accessoryPage: CubeSourceRow[] = [];
    for (const row of batch) {
      const saleDate = String(row.saleDate).slice(0, 10);
      const cubeRow: CubeSourceRow = {
        saleDate,
        qtySold: Number(row.qtySold) || 0,
        station: row.station,
        warehouseCode: row.warehouseCode,
        channel: row.channel,
        category: row.category,
        bucket: bucketForDailySale(saleDate, dailyMinDate),
      };
      pushScopedRow(cubeRow, row.skuCode, row.skuKind, goodsPage, accessoryPage);
    }
    flushCubePages(
      goodsPage,
      accessoryPage,
      stateGoods,
      stateAccessory,
      warehouseStationByCode,
      platformNameByCode,
    );

    cursor = batch[batch.length - 1]!.id;
    if (batch.length < HISTORY_PAGE_SIZE) break;
  }

  cursor = null;
  for (;;) {
    const olderThanDaily = dailyMinDate
      ? sql`make_date(${salesHistoryMonthly.saleYear}, ${salesHistoryMonthly.month}, 1) < ${dailyMinDate}::date`
      : undefined;
    const batch = await db
      .select({
        id: salesHistoryMonthly.id,
        saleYear: salesHistoryMonthly.saleYear,
        month: salesHistoryMonthly.month,
        qtySold: salesHistoryMonthly.qtySold,
        channel: salesHistoryMonthly.channel,
        category: sql<string | null>`coalesce(${salesHistoryMonthly.category}, ${skus.category})`,
        skuCode: skus.code,
        skuKind: skus.skuKind,
      })
      .from(salesHistoryMonthly)
      .leftJoin(skus, eq(skus.id, salesHistoryMonthly.skuId))
      .where(
        cursor
          ? olderThanDaily
            ? and(gt(salesHistoryMonthly.id, cursor), olderThanDaily)
            : gt(salesHistoryMonthly.id, cursor)
          : olderThanDaily,
      )
      .orderBy(salesHistoryMonthly.id)
      .limit(HISTORY_PAGE_SIZE);

    if (!batch.length) break;

    const goodsPage: CubeSourceRow[] = [];
    const accessoryPage: CubeSourceRow[] = [];
    for (const row of batch) {
      const month = Number(row.month);
      const year = Number(row.saleYear);
      if (!Number.isFinite(year) || month < 1 || month > 12) continue;
      const cubeRow: CubeSourceRow = {
        saleDate: `${year}-${String(month).padStart(2, '0')}-01`,
        qtySold: Number(row.qtySold) || 0,
        station: null,
        warehouseCode: null,
        channel: row.channel,
        category: row.category,
        bucket: 'month',
      };
      pushScopedRow(cubeRow, row.skuCode, row.skuKind, goodsPage, accessoryPage);
    }
    flushCubePages(
      goodsPage,
      accessoryPage,
      stateGoods,
      stateAccessory,
      warehouseStationByCode,
      platformNameByCode,
    );

    cursor = batch[batch.length - 1]!.id;
    if (batch.length < HISTORY_PAGE_SIZE) break;
  }

  return {
    goods: finalizeCubeAccumulator(stateGoods),
    accessory: finalizeCubeAccumulator(stateAccessory),
  };
}

async function pruneOldSnapshots(keep = SNAPSHOT_KEEP): Promise<void> {
  const kept = await db
    .select({ id: salesAnalyticsCubeSnapshots.id })
    .from(salesAnalyticsCubeSnapshots)
    .orderBy(desc(salesAnalyticsCubeSnapshots.createdAt))
    .limit(keep);
  if (!kept.length) return;
  const keepIds = kept.map((r) => r.id);
  await db
    .delete(salesAnalyticsCubeSnapshots)
    .where(notInArray(salesAnalyticsCubeSnapshots.id, keepIds));
}

export async function rebuildSalesAnalyticsCube(
  createdBy?: string | null,
): Promise<{ ok: true } | { ok: false; conflict: true } | { ok: false; error: string }> {
  await clearStaleRunningCubeSnapshots();

  const [existingRunning] = await db
    .select({ id: salesAnalyticsCubeSnapshots.id })
    .from(salesAnalyticsCubeSnapshots)
    .where(eq(salesAnalyticsCubeSnapshots.status, 'running'))
    .limit(1);
  if (existingRunning) return { ok: false, conflict: true };

  const [snap] = await db
    .insert(salesAnalyticsCubeSnapshots)
    .values({
      status: 'running',
      createdBy: createdBy ?? null,
    })
    .returning({ id: salesAnalyticsCubeSnapshots.id });

  if (!snap) return { ok: false, error: 'failed to create snapshot row' };

  try {
    const [stationMap, nameMap] = await Promise.all([
      loadWarehouseStationMap(),
      loadPlatformNameMap(),
    ]);

    const { goods, accessory } = await accumulateSalesHistoryPagesDual(stationMap, nameMap);
    const generatedAt = new Date();
    goods.meta.generatedAt = generatedAt.toISOString();
    accessory.meta.generatedAt = generatedAt.toISOString();

    await db
      .update(salesAnalyticsCubeSnapshots)
      .set({
        status: 'ready',
        generatedAt,
        meta: goods.meta,
        payload: goods,
        payloadAccessory: accessory,
        errorMessage: null,
      })
      .where(eq(salesAnalyticsCubeSnapshots.id, snap.id));

    await pruneOldSnapshots(SNAPSHOT_KEEP);
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(salesAnalyticsCubeSnapshots)
      .set({
        status: 'failed',
        errorMessage: message,
      })
      .where(eq(salesAnalyticsCubeSnapshots.id, snap.id));
    return { ok: false, error: message };
  }
}

/** Fire-and-forget after sales import; 409 conflict (already running) is ignored. */
export function schedulePostImportSalesAnalyticsCubeRebuild(): void {
  void rebuildSalesAnalyticsCube(null).catch((err) => {
    console.warn('[sales-analytics] post-import rebuild failed', err);
  });
}
