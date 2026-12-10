import { eq, and, desc, sql, inArray, or, ne } from 'drizzle-orm';
import type { Context, Next } from 'hono';
import { Hono } from 'hono';
import {
  db,
  salesForecastMonthly,
  salesForecastReviewItems,
  salesForecastSeasonality,
  forecastPromoCalendar,
  skus,
} from '@scm/db';
import { getCurrentUser } from '../lib/auth-context.js';
import {
  isRbacEnforced,
  requireMenu,
  resolveRequestUser,
  userCanWriteForecast,
} from '../lib/rbac.js';
import { writeAuditLog } from '../lib/audit-log.js';
import {
  formatForecastMonth,
  mapForecastDailyFields,
  normalizeSalesPlatform,
  parseForecastMonth,
} from '../lib/forecast-demand.js';
import { roundDaily } from '../lib/forecast-baseline.js';
import { resolveSalesPlatformCode, listActiveSalesPlatforms } from '../lib/sales-platform.js';
import { countBaselineForecastPlatforms } from '../lib/forecast-platform-scope.js';
import {
  getOrCreateDraftVersion,
  publishForecastVersion,
  unpublishForecastVersion,
  archiveForecastVersion,
  deleteDraftForecastVersion,
  listForecastVersionsPage,
  getForecastVersionWithStats,
  type ForecastVersionStatus,
  assertVersionIsDraft,
  getPrimaryPublishedVersionId,
  getForecastVersionById,
  mergeDraftIntoPrimaryPublished,
  assertForecastVersionEligibleForReplenishment,
  isForecastPipelineBusy,
  allocateStartMonthSequenceVersionName,
} from '../lib/forecast-version.js';
import {
  validateForecastRows,
  hasBlockingForecastIssues,
  type ForecastRowInput,
  type ForecastValidationIssue,
} from '../lib/forecast-validation.js';
import {
  AGGREGATE_GUARD_CODE,
  applyAggregateGuardOverride,
  loadAggregateGuardIssues,
} from '../lib/forecast-aggregate-guard.js';
import {
  listForecastAccuracy,
  summarizeForecastAccuracy,
} from '../lib/forecast-accuracy.js';
import {
  buildForecastAccuracyDiagnostics,
  createForecastAccuracyReviewQueue,
} from '../lib/forecast-accuracy-diagnostics.js';
import { type ForecastHorizonExportMode } from '../lib/forecast-horizon-export.js';
import {
  clearForecastVersionCalibrations,
  normalizeCalibrationClearFilters,
  type CalibrationClearFilters,
  runForecastCalibrationImport,
} from '../lib/forecast-calibration-import.js';
import {
  assertCalibrationWritableLeaf,
  canExportCalibrationTable,
} from '../lib/forecast-calibration-guard.js';
import { runWalkForwardAccuracyBacktest } from '../lib/forecast-walkforward-backtest.js';
import { enqueueDownloadJob } from '../lib/download-enqueue.js';
import {
  buildForecastReviewSummary,
  buildForecastAccuracyDigest,
} from '../lib/forecast-agent.js';
import { buildForecastImpactPreview, compareForecastDemandChange } from '../lib/forecast-impact.js';
import { generateBaselineForecastVersion } from '../lib/forecast-collaboration.js';
import {
  rollupForecastLeaves,
  type ForecastRollupView,
} from '../lib/forecast-region-rollup.js';
import {
  parseAndValidateForecastStartMonth,
  resolveForecastStartMonthAsOf,
} from '../lib/forecast-start-month.js';
import {
  formalMonthMergeToPublishedBlockMessage,
  shouldRejectFormalPartialBaselineGenerate,
  isFormalForecastStartMonth,
  resolveFormalGenerateAction,
} from '../lib/forecast-formal-month.js';
import { runDifySingleSkuForecast } from '../lib/forecast-dify-single.js';
import { normalizeForecastExogenousInput } from '../lib/forecast-exogenous-input.js';
import { isSalesForecastWorkflowEnabled } from '../integrations/dify.js';
import {
  aggregateSalesHistoryMonthlyFromDaily,
  computeWalkForwardAsOf,
  getMonthlySalesCoverageStats,
} from '../lib/sales-history-monthly.js';
import {
  runBaselineForecastTask,
  parseBaselineTaskResult,
} from '../lib/forecast-baseline-task.js';
import {
  parseAccuracyBacktestTaskResult,
  runForecastAccuracyBacktestTask,
} from '../lib/forecast-accuracy-backtest-task.js';
import { getTaskRunById, startTaskRun } from '../lib/task-runs.js';
import { splitForecastSkuCodes } from '../lib/forecast-sku-query.js';
import {
  inspectActiveSkusForForecast,
  resolveProjectGroupFilters,
  searchSkuCategories,
  searchSkuProjectGroups,
} from '../lib/sku-category.js';
import {
  batchProcessReviewItems,
  clearReviewItems,
  getReviewItemStats,
  listGroupedReviewItems,
  updateReviewItemsStatus,
} from '../lib/forecast-review-actions.js';
import { rebuildSeasonalityFromSalesHistoryMonthly } from '../lib/forecast-seasonality-rebuild.js';
import { listSeasonalityHorizon } from '../lib/forecast-seasonality-horizon.js';
import { listForecastHorizon } from '../lib/forecast-horizon.js';
import { parseProductScope } from '../lib/planning-accessory-filter.js';
import { clearAllForecastData } from '../lib/forecast-reset.js';
import {
  buildSkuForecastContextMap,
  buildSkuMonthlyForecastMap,
  getVersionForecastSummary,
} from '../lib/forecast-sku-context.js';
import {
  buildForecastDrawerActualByMonth,
  parseMonthsQuery,
} from '../lib/forecast-drawer-actual.js';
import { loadMonthlySalesBySkuIds } from '../lib/sales-history-query.js';
import { FORECAST_HORIZON_MONTHS } from '../lib/forecast-limits.js';
import { getVersionQtyTotals } from '../lib/forecast-qty-totals.js';
import {
  composeForecastRouteProjectGroupScope,
  listScopedProjectGroupOptions,
  resolveRequestProjectGroupScope,
  resolveScopedProjectGroups,
  skuInProjectGroupScope,
  skuProjectGroupCondition,
  type ProjectGroupScope,
} from '../lib/data-scope.js';

export const salesForecastRoutes = new Hono();

const REVIEW_STATUSES = ['pending', 'reviewed', 'ignored'] as const;
const REVIEW_SEVERITIES = ['critical', 'warning', 'info'] as const;
const SEASONALITY_DIMENSION_TYPES = ['category', 'project_group'] as const;
const FORECAST_VERSION_STATUSES = ['draft', 'published', 'archived'] as const;
const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;

const MAX_BASELINE_FORECAST_ROWS = 50_000;

function isOneOf<T extends readonly string[]>(value: string | undefined, values: T): value is T[number] {
  return value !== undefined && values.includes(value);
}

function numericOrNull(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function numericPatchValue(value: unknown): string | undefined {
  if (value == null) return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? String(parsed) : undefined;
}

import { parseListPagination } from '../lib/list-pagination.js';
import { listEffectiveForecastOptions, listEffectiveForecasts } from '../lib/effective-forecast-list.js';
import { parseProductScope } from '../lib/planning-accessory-filter.js';

function parseOptionalIntegerQuery(
  value: string | undefined,
  name: string,
  options?: { min?: number; max?: number },
): { value?: number; error?: string } {
  if (value === undefined || value === '') return {};
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return { error: `${name} must be an integer` };
  if (options?.min !== undefined && parsed < options.min) {
    return { error: `${name} must be at least ${options.min}` };
  }
  if (options?.max !== undefined && parsed > options.max) {
    return { error: `${name} must be at most ${options.max}` };
  }
  return { value: parsed };
}

function parseOptionalFiniteNumber(
  value: unknown,
  name: string,
): { value?: number; error?: string } {
  if (value === undefined) return {};
  if (value === null || value === '') return { error: `${name} must be a finite number` };
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return { error: `${name} must be a finite number` };
  return { value: parsed };
}

function parseOptionalPositiveNumber(
  value: unknown,
  name: string,
): { value?: number; error?: string } {
  const parsed = parseOptionalFiniteNumber(value, name);
  if (parsed.error) return parsed;
  if (parsed.value !== undefined && parsed.value < 0) {
    return { error: `${name} must be greater than or equal to 0` };
  }
  return parsed;
}

async function requireForecastWrite(c: Context, next: Next) {
  if (!isRbacEnforced()) return next();

  const user = await resolveRequestUser(c);
  if (!user) return c.json({ message: 'Unauthorized' }, 401);
  c.set('user', user);

  if (!(await userCanWriteForecast(user))) {
    return c.json({ message: 'Forbidden' }, 403);
  }

  return next();
}

const MAX_SCOPE_FILTERS = 50;

async function resolveForecastRouteProjectGroupScope(c: Context): Promise<{
  empty: boolean;
  scope: ProjectGroupScope;
}> {
  const userScope = await resolveRequestProjectGroupScope(c);
  const scoped = resolveScopedProjectGroups({
    scope: userScope,
    projectGroup: c.req.query('projectGroup'),
    projectGroups: c.req.queries('projectGroups'),
  });
  return composeForecastRouteProjectGroupScope(userScope, scoped);
}

function seasonalityProjectGroupScopeCondition(scope: ProjectGroupScope) {
  if (scope.mode === 'all') return undefined;
  if (scope.groups.length === 0) return sql`false`;
  return or(
    eq(salesForecastSeasonality.dimensionType, 'category'),
    and(
      eq(salesForecastSeasonality.dimensionType, 'project_group'),
      inArray(salesForecastSeasonality.dimensionValue, scope.groups),
    ),
  );
}

function readSalesRegionsQuery(c: Context): string[] {
  const raw = c.req.queries('salesRegions') ?? [];
  return [
    ...new Set(
      raw
        .flatMap((item) => item.split(','))
        .map((item) => item.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
}

function readPlatformsQuery(c: Context): string[] {
  const raw = c.req.queries('platforms') ?? [];
  return [
    ...new Set(
      raw
        .flatMap((item) => item.split(','))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function readProjectGroupQuery(c: Context): { projectGroups: string[] } | { error: string } {
  const fromMulti = [
    ...new Set((c.req.queries('projectGroups') ?? []).map((item) => item.trim()).filter(Boolean)),
  ];
  const single = c.req.query('projectGroup')?.trim();
  const projectGroups = fromMulti.length ? fromMulti : single ? [single] : [];
  if (projectGroups.length > MAX_SCOPE_FILTERS) {
    return { error: `项目组最多选择 ${MAX_SCOPE_FILTERS} 个` };
  }
  return { projectGroups };
}

function mapReviewItemRow(row: {
  id: string;
  versionId: string;
  skuId: string;
  skuCode: string;
  skuName?: string;
  station: string;
  platform: string;
  issueType: string;
  severity: string;
  message: string;
  suggestedDailyAvg?: string | null;
  reviewedDailyAvg?: string | null;
  status: string;
  createdAt: Date;
}) {
  return {
    ...row,
    suggestedDailyAvg: numericOrNull(row.suggestedDailyAvg),
    reviewedDailyAvg: numericOrNull(row.reviewedDailyAvg),
  };
}

function mapForecastRow(row: {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  station: string;
  salesRegion?: string | null;
  platform: string;
  forecastYear: number;
  month: number;
  forecastDailyAvg: string;
  baselineDailyAvg?: string | null;
  manualDailyAvg?: string | null;
  adjustReason?: string | null;
  confidenceLevel?: string | null;
  lifecycle?: string | null;
  ownerName?: string | null;
  source: string;
  versionId?: string | null;
  updatedAt: Date;
}) {
  const daily = mapForecastDailyFields({
    forecastDailyAvg: row.forecastDailyAvg,
    manualDailyAvg: row.manualDailyAvg,
  });
  return {
    ...row,
    salesRegion: row.salesRegion ?? 'ALL',
    forecastMonth: formatForecastMonth(row.forecastYear, row.month),
    forecastDailyAvg: daily.forecastDailyAvg,
    manualDailyAvg: daily.manualDailyAvg,
    effectiveDailyAvg: daily.effectiveDailyAvg,
    baselineDailyAvg: row.baselineDailyAvg != null ? Number(row.baselineDailyAvg) : null,
  };
}

async function collectForecastValidation(versionId: string, guardOverrideReason?: string | null): Promise<{
  issues: ForecastValidationIssue[];
  canPublish: boolean;
  rowCount: number;
  guardOverrideReason: string | null;
}> {
  const rows = await loadVersionRows(versionId);
  const guard = await loadAggregateGuardIssues(versionId);
  const reason = guardOverrideReason?.trim() || null;
  const issues = applyAggregateGuardOverride([...validateForecastRows(rows), ...guard], reason);
  return {
    issues,
    canPublish: !hasBlockingForecastIssues(issues),
    rowCount: rows.length,
    guardOverrideReason: reason,
  };
}

async function loadVersionRows(versionId: string): Promise<ForecastRowInput[]> {
  const rows = await db
    .select({
      skuId: salesForecastMonthly.skuId,
      skuCode: skus.code,
      station: salesForecastMonthly.station,
      platform: salesForecastMonthly.platform,
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
      forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
    })
    .from(salesForecastMonthly)
    .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    .where(eq(salesForecastMonthly.versionId, versionId));

  return rows.map((r) => {
    const daily = mapForecastDailyFields({
      forecastDailyAvg: r.forecastDailyAvg,
      manualDailyAvg: r.manualDailyAvg,
    });
    return {
      skuId: r.skuId,
      skuCode: r.skuCode,
      station: r.station,
      platform: r.platform,
      forecastYear: r.forecastYear,
      month: r.month,
      forecastDailyAvg: daily.effectiveDailyAvg,
    };
  });
}

salesForecastRoutes.get('/sales-platforms', requireMenu('data.forecast'), async (c) => {
  const station = c.req.query('station')?.trim();
  const rows = await listActiveSalesPlatforms(station);
  return c.json(rows);
});

salesForecastRoutes.get('/sales-forecast/stations', requireMenu('data.forecast'), async (c) => {
  return c.json(await listSalesStations());
});

salesForecastRoutes.get('/sales-forecast/categories', requireMenu('data.forecast'), async (c) => {
  const q = c.req.query('q')?.trim();
  const limitRaw = Number.parseInt(c.req.query('limit')?.trim() ?? '50', 10);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
  return c.json(await searchSkuCategories(q || undefined, limit));
});

salesForecastRoutes.get('/sales-forecast/project-groups', requireMenu('data.forecast'), async (c) => {
  const scope = await resolveRequestProjectGroupScope(c);
  const q = c.req.query('q')?.trim();
  const limitRaw = Number.parseInt(c.req.query('limit')?.trim() ?? '50', 10);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
  const scoped = listScopedProjectGroupOptions(scope, q, limit);
  if (scoped) return c.json(scoped);
  return c.json(await searchSkuProjectGroups(q || undefined, limit));
});

salesForecastRoutes.post('/sales-forecasts/generate-baseline', requireMenu('data.forecast'), requireForecastWrite, async (c) => {
  const user = await getCurrentUser(c);
  const body = await c.req.json<{
    station?: string;
    platform?: string;
    projectGroup?: string;
    projectGroups?: string[];
    skuCode?: string;
    versionName?: string;
    targetVersionId?: string;
    monthCount?: number;
    startMonth?: string;
    background?: boolean;
    excludeAccessories?: boolean;
  }>();

  const monthCount = body.monthCount ?? FORECAST_HORIZON_MONTHS;
  if (monthCount !== FORECAST_HORIZON_MONTHS) {
    return c.json({ message: `monthCount 仅支持 ${FORECAST_HORIZON_MONTHS}` }, 400);
  }
  let startMonthResolved: ReturnType<typeof parseAndValidateForecastStartMonth>;
  try {
    startMonthResolved = parseAndValidateForecastStartMonth(body.startMonth);
  } catch (err) {
    return c.json({ message: err instanceof Error ? err.message : 'startMonth 无效' }, 400);
  }
  const skuCodes = splitForecastSkuCodes(body.skuCode);
  if (skuCodes.length > MAX_SCOPE_FILTERS) {
    return c.json({ message: `SKU 最多填写 ${MAX_SCOPE_FILTERS} 个` }, 400);
  }
  const skuCode = skuCodes.length ? skuCodes.join(',') : undefined;
  const projectGroups = resolveProjectGroupFilters({
    projectGroup: body.projectGroup,
    projectGroups: Array.isArray(body.projectGroups) ? body.projectGroups : undefined,
  });
  if (projectGroups.length > MAX_SCOPE_FILTERS) {
    return c.json({ message: `项目组最多选择 ${MAX_SCOPE_FILTERS} 个` }, 400);
  }
  const skuScope = await inspectActiveSkusForForecast({
    projectGroups: projectGroups.length ? projectGroups : undefined,
    skuCode,
  });
  const activeSkuCount = skuScope.activeSkuCount;
  if (skuCodes.length && skuScope.missingCodes.length) {
    return c.json(
      { message: `SKU ${skuScope.missingCodes.join('、')} 不存在、未启用，或与所选项目组不匹配` },
      404,
    );
  }
  const platform = body.platform?.trim() || 'ALL';
  if (platform !== 'ALL' && !skuCode) {
    return c.json({ message: '生成预测仅支持全平台汇总，不再支持单平台' }, 400);
  }
  const estimatedForecastRows =
    activeSkuCount * monthCount * countBaselineForecastPlatforms(platform);
  const useBackground =
    !skuCode && (body.background === true || estimatedForecastRows > MAX_BASELINE_FORECAST_ROWS);

  const customVersionName = body.versionName?.trim() || undefined;
  const targetVersionId = body.targetVersionId?.trim() || undefined;

  let existingVersionId: string | undefined;
  let forceNewVersion: boolean;
  let targetDraftStartMonth: string | null = null;
  if (targetVersionId) {
    // 仅显式指定目标草稿时才局部写入（详情页重算）；列表页一律新建独立草稿
    if (!skuCode) {
      return c.json({ message: '指定目标草稿时必须填写 SKU' }, 400);
    }
    const target = await getForecastVersionById(targetVersionId);
    if (!target) return c.json({ message: '目标草稿版本不存在' }, 404);
    if (target.status !== 'draft') {
      return c.json({ message: '仅可向草稿版本写入指定 SKU 预测' }, 400);
    }
    forceNewVersion = false;
    existingVersionId = targetVersionId;
    targetDraftStartMonth = target.startMonth?.trim() || null;
  } else {
    forceNewVersion = true;
    existingVersionId = undefined;
  }

  // 向已有草稿写入且请求未显式传 startMonth：沿用草稿开始月，避免默认「当月」误改版本地平线
  const effectiveStartMonth =
    body.startMonth?.trim() ||
    (existingVersionId ? targetDraftStartMonth : null) ||
    startMonthResolved.startMonth;
  let effectiveAsOf = startMonthResolved.asOf;
  if (effectiveStartMonth !== startMonthResolved.startMonth) {
    try {
      const remapped = parseAndValidateForecastStartMonth(effectiveStartMonth);
      effectiveAsOf = remapped.asOf;
    } catch {
      // 历史草稿开始月可能超出「当月往前 6 个月」校验窗；仍用 resolve 的 asOf 供生成链路
      effectiveAsOf = resolveForecastStartMonthAsOf(effectiveStartMonth);
    }
  }

  let taskSkuCode = skuCode;
  let taskProjectGroups = projectGroups.length ? projectGroups : undefined;

  if (
    shouldRejectFormalPartialBaselineGenerate({
      targetVersionId,
      startMonth: effectiveStartMonth,
      skuCode,
      projectGroups: taskProjectGroups,
    })
  ) {
    return c.json(
      { message: '正式月度预测仅支持全平台全量商品；部分 SKU/项目组请用回测月或后续实验入口' },
      400,
    );
  }

  if (!targetVersionId && isFormalForecastStartMonth(effectiveStartMonth)) {
    const decision = await resolveFormalGenerateAction(effectiveStartMonth);
    if (decision.action === 'open_draft') {
      const version = await getForecastVersionById(decision.versionId!);
      if (!version) {
        return c.json({ message: '开始月正式草稿不存在或已删除' }, 404);
      }
      return c.json({ async: false, action: 'open_existing', version });
    }
    if (decision.action === 'require_unpublish') {
      return c.json({ message: decision.message, versionId: decision.versionId }, 409);
    }
    forceNewVersion = true;
    existingVersionId = undefined;
    taskSkuCode = undefined;
    taskProjectGroups = undefined;
  }

  // 新建草稿统一 yyyy-mm-NNN；写入已有草稿时名称仅作任务透传，不改库内 version_name
  const resolvedVersionName =
    customVersionName ||
    (forceNewVersion
      ? await allocateStartMonthSequenceVersionName(effectiveStartMonth)
      : `reuse-${existingVersionId}`);

  const taskInput = {
    platform,
    projectGroups: taskProjectGroups,
    skuCode: taskSkuCode,
    versionName: resolvedVersionName,
    monthCount,
    startMonth: effectiveStartMonth,
    today: effectiveAsOf,
    createdBy: user.id,
    existingVersionId,
    forceNewVersion,
    excludeAccessories: body.excludeAccessories !== false,
  };

  if (useBackground) {
    const run = await startTaskRun('forecast_baseline', user.id);
    void runBaselineForecastTask(run.id, taskInput).catch((err) => {
      console.error('[forecast] background baseline task error:', err);
    });
    return c.json(
      {
        async: true,
        taskRunId: run.id,
        status: 'running',
        activeSkuCount,
        monthCount,
        estimatedForecastRows,
        maxForecastRows: MAX_BASELINE_FORECAST_ROWS,
        platformCount: countBaselineForecastPlatforms(platform),
      },
      202,
    );
  }

  const result = await generateBaselineForecastVersion(taskInput);

  await writeAuditLog(c, {
    action: 'sales_forecast.generate_baseline',
    resourceType: 'sales_forecast_version',
    resourceId: result.version.id,
    detail: { forecastRows: result.forecastRows, reviewRows: result.reviewRows },
    user,
  });

  return c.json({
    async: false,
    version: result.version,
    forecastRows: result.forecastRows,
    reviewRows: result.reviewRows,
    eligibilityStats: result.eligibilityStats,
    platformsGenerated: result.platformsGenerated,
  });
});

salesForecastRoutes.post(
  '/sales-forecasts/dify/single',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{
      skuCode?: string;
      station?: string;
      platform?: string;
      versionId?: string;
      monthCount?: number;
      assistMode?: 'auto' | 'human';
      exogenousFactors?: unknown;
    }>();

    const skuCode = body.skuCode?.trim();
    const station = body.station?.trim()?.toUpperCase();
    if (!skuCode || !station) {
      return c.json({ message: 'skuCode and station are required' }, 400);
    }

    if (!isSalesForecastWorkflowEnabled()) {
      return c.json(
        { message: 'AI 销量预测工作流未配置（DIFY_API_KEY_SALES_FORECAST）', difyEnabled: false },
        503,
      );
    }

    try {
      const exogenousFactors = normalizeForecastExogenousInput(body.exogenousFactors);
      const assistMode = body.assistMode === 'human' ? 'human' : 'auto';

      const result = await runDifySingleSkuForecast({
        skuCode,
        station,
        platform: body.platform,
        versionId: body.versionId,
        monthCount: body.monthCount,
        userId: user?.id,
        assistMode,
        exogenousFactors,
      });

      await writeAuditLog(c, {
        action: 'sales_forecast.dify_single',
        resourceType: 'sales_forecast_version',
        resourceId: result.versionId,
        detail: {
          skuCode: result.skuCode,
          writtenRows: result.writtenRows,
          assistMode,
          exogenousFactorCount: exogenousFactors?.factors.length ?? 0,
        },
        user,
      });

      return c.json(result);
    } catch (error) {
      const status = (error as Error & { status?: number }).status ?? 500;
      const message = error instanceof Error ? error.message : 'AI 辅助预测失败';
      return c.json({ message }, status);
    }
  },
);

salesForecastRoutes.get(
  '/sales-forecasts/generate-baseline/tasks/:taskRunId',
  requireMenu('data.forecast'),
  async (c) => {
    const taskRunId = c.req.param('taskRunId')?.trim();
    if (!taskRunId) {
      return c.json({ message: 'taskRunId is required' }, 400);
    }

    const run = await getTaskRunById(taskRunId);
    if (!run || run.taskName !== 'forecast_baseline') {
      return c.json({ message: 'Task run not found' }, 404);
    }

    const result = run.status === 'success' ? parseBaselineTaskResult(run.resultSummary) : null;
    return c.json({
      taskRunId: run.id,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      errorMessage: run.errorMessage,
      result,
    });
  },
);

salesForecastRoutes.get('/sales-forecasts/review-items', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const versionId = c.req.query('versionId')?.trim();
  const statusQuery = c.req.query('status')?.trim();
  const severityQuery = c.req.query('severity')?.trim();
  const groupBy = c.req.query('groupBy')?.trim() || 'sku_platform';
  if (statusQuery && !isOneOf(statusQuery, REVIEW_STATUSES)) {
    return c.json({ message: 'status must be one of pending, reviewed, ignored' }, 400);
  }
  if (severityQuery && !isOneOf(severityQuery, REVIEW_SEVERITIES)) {
    return c.json({ message: 'severity must be one of critical, warning, info' }, 400);
  }
  const status = isOneOf(statusQuery, REVIEW_STATUSES) ? statusQuery : undefined;
  const severity = isOneOf(severityQuery, REVIEW_SEVERITIES) ? severityQuery : undefined;
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );

  if (scopeEmpty) {
    return c.json({
      groupBy,
      items: [],
      total: 0,
      page,
      pageSize,
      versionSummary: versionId ? await getVersionForecastSummary(versionId) : null,
      contexts: {},
      monthlyForecasts: {},
    });
  }

  if (groupBy === 'sku_platform') {
    const grouped = await listGroupedReviewItems({
      versionId,
      status,
      severity,
      page,
      pageSize,
      projectGroupScope,
    });

    let versionSummary = null;
    let contexts: Awaited<ReturnType<typeof buildSkuForecastContextMap>> = {};
    let monthlyForecasts: Awaited<ReturnType<typeof buildSkuMonthlyForecastMap>> = {};

    const reviewIdentities = grouped.items.map((item) => ({
      skuId: item.skuId,
      station: item.station,
      platform: item.platform,
    }));

    if (versionId && grouped.items.length > 0) {
      [versionSummary, contexts, monthlyForecasts] = await Promise.all([
        getVersionForecastSummary(versionId),
        buildSkuForecastContextMap({
          versionId,
          identities: reviewIdentities,
        }),
        buildSkuMonthlyForecastMap({
          versionId,
          identities: reviewIdentities,
        }),
      ]);
    } else if (versionId) {
      versionSummary = await getVersionForecastSummary(versionId);
    }

    return c.json({
      groupBy: 'sku_platform',
      items: grouped.items,
      total: grouped.total,
      page,
      pageSize,
      versionSummary,
      contexts,
      monthlyForecasts,
    });
  }

  const conditions = [];
  if (versionId) conditions.push(eq(salesForecastReviewItems.versionId, versionId));
  if (status) conditions.push(eq(salesForecastReviewItems.status, status));
  if (severity) conditions.push(eq(salesForecastReviewItems.severity, severity));
  const skuScopeCond = skuProjectGroupCondition(projectGroupScope);
  if (skuScopeCond) conditions.push(skuScopeCond);
  const where = conditions.length ? and(...conditions) : undefined;

  const base = db
    .select({
      id: salesForecastReviewItems.id,
      versionId: salesForecastReviewItems.versionId,
      skuId: salesForecastReviewItems.skuId,
      skuCode: skus.code,
      skuName: skus.name,
      station: salesForecastReviewItems.station,
      platform: salesForecastReviewItems.platform,
      issueType: salesForecastReviewItems.issueType,
      severity: salesForecastReviewItems.severity,
      message: salesForecastReviewItems.message,
      suggestedDailyAvg: salesForecastReviewItems.suggestedDailyAvg,
      reviewedDailyAvg: salesForecastReviewItems.reviewedDailyAvg,
      status: salesForecastReviewItems.status,
      createdAt: salesForecastReviewItems.createdAt,
    })
    .from(salesForecastReviewItems)
    .innerJoin(skus, eq(skus.id, salesForecastReviewItems.skuId))
    .$dynamic();

  const [rows, countRow] = await Promise.all([
    base
      .where(where)
      .orderBy(desc(salesForecastReviewItems.createdAt))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(salesForecastReviewItems)
      .innerJoin(skus, eq(skus.id, salesForecastReviewItems.skuId))
      .where(where),
  ]);

  const items = rows.map(mapReviewItemRow);
  let versionSummary = null;
  let contexts: Awaited<ReturnType<typeof buildSkuForecastContextMap>> = {};
  let monthlyForecasts: Awaited<ReturnType<typeof buildSkuMonthlyForecastMap>> = {};

  const reviewIdentities = items.map((item) => ({
    skuId: item.skuId,
    station: item.station,
    platform: item.platform,
  }));

  if (versionId && items.length > 0) {
    [versionSummary, contexts, monthlyForecasts] = await Promise.all([
      getVersionForecastSummary(versionId),
      buildSkuForecastContextMap({
        versionId,
        identities: reviewIdentities,
      }),
      buildSkuMonthlyForecastMap({
        versionId,
        identities: reviewIdentities,
      }),
    ]);
  } else if (versionId) {
    versionSummary = await getVersionForecastSummary(versionId);
  }

  return c.json({
    groupBy: 'record',
    items,
    total: countRow[0]?.count ?? 0,
    page,
    pageSize,
    versionSummary,
    contexts,
    monthlyForecasts,
  });
});

salesForecastRoutes.get('/sales-forecasts/review-items/stats', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const versionId = c.req.query('versionId')?.trim() || undefined;
  const stats = scopeEmpty
    ? {
        totalRecords: 0,
        total: 0,
        pending: 0,
        pendingSkuCount: 0,
        reviewed: 0,
        ignored: 0,
        pendingBySeverity: { critical: 0, warning: 0, info: 0 },
      }
    : await getReviewItemStats(versionId, projectGroupScope);
  return c.json(stats);
});

salesForecastRoutes.get('/sales-forecasts/version-summary', requireMenu('data.forecast'), async (c) => {
  const versionId = c.req.query('versionId')?.trim();
  if (!versionId) return c.json({ message: 'versionId is required' }, 400);
  const version = await getForecastVersionById(versionId);
  if (!version) return c.json({ message: 'Version not found' }, 404);
  const summary = await getVersionForecastSummary(versionId);
  return c.json(summary);
});

salesForecastRoutes.get('/sales-forecasts/sku-detail', requireMenu('data.forecast'), async (c) => {
  const versionId = c.req.query('versionId')?.trim();
  const skuId = c.req.query('skuId')?.trim();
  const skuCode = c.req.query('skuCode')?.trim();
  const station = c.req.query('station')?.trim() || 'ALL';
  const salesRegion = c.req.query('salesRegion')?.trim().toUpperCase() || undefined;
  const platform = c.req.query('platform')?.trim();
  if (!versionId || !platform) {
    return c.json({ message: 'versionId and platform are required' }, 400);
  }
  if (!skuId && !skuCode) {
    return c.json({ message: 'skuId or skuCode is required' }, 400);
  }

  const [skuRow] = skuId
    ? await db
        .select({
          id: skus.id,
          code: skus.code,
          name: skus.name,
          category: skus.category,
          productCategory: skus.productCategory,
          lifecycle: skus.lifecycle,
          salesCountry: skus.salesCountry,
          ownerName: skus.ownerName,
          developerName: skus.developerName,
          merchantCode: skus.merchantCode,
          merchantName: skus.merchantName,
          specAttrs: skus.specAttrs,
          unit: skus.unit,
          leadTimeDays: skus.leadTimeDays,
          moq: skus.moq,
          projectGroup: skus.projectGroup,
        })
        .from(skus)
        .where(eq(skus.id, skuId))
        .limit(1)
    : await db
        .select({
          id: skus.id,
          code: skus.code,
          name: skus.name,
          category: skus.category,
          productCategory: skus.productCategory,
          lifecycle: skus.lifecycle,
          salesCountry: skus.salesCountry,
          ownerName: skus.ownerName,
          developerName: skus.developerName,
          merchantCode: skus.merchantCode,
          merchantName: skus.merchantName,
          specAttrs: skus.specAttrs,
          unit: skus.unit,
          leadTimeDays: skus.leadTimeDays,
          moq: skus.moq,
          projectGroup: skus.projectGroup,
        })
        .from(skus)
        .where(eq(skus.code, skuCode!.toUpperCase()))
        .limit(1);

  if (!skuRow) {
    return c.json({ message: 'SKU not found' }, 404);
  }

  const { scope: projectGroupScope } = await resolveForecastRouteProjectGroupScope(c);
  if (!skuInProjectGroupScope(skuRow.projectGroup, projectGroupScope)) {
    return c.json({ message: 'SKU not found' }, 404);
  }

  const resolvedSkuId = skuRow.id;
  const identity = { skuId: resolvedSkuId, station, platform };
  const contextKey = `${resolvedSkuId}::${station}::${platform}`;

  const [versionSummary, contexts, reviewRows] = await Promise.all([
    getVersionForecastSummary(versionId),
    buildSkuForecastContextMap({ versionId, identities: [identity] }),
    db
      .select({
        id: salesForecastReviewItems.id,
        versionId: salesForecastReviewItems.versionId,
        skuId: salesForecastReviewItems.skuId,
        skuCode: skus.code,
        skuName: skus.name,
        station: salesForecastReviewItems.station,
        platform: salesForecastReviewItems.platform,
        issueType: salesForecastReviewItems.issueType,
        severity: salesForecastReviewItems.severity,
        message: salesForecastReviewItems.message,
        suggestedDailyAvg: salesForecastReviewItems.suggestedDailyAvg,
        reviewedDailyAvg: salesForecastReviewItems.reviewedDailyAvg,
        status: salesForecastReviewItems.status,
        createdAt: salesForecastReviewItems.createdAt,
      })
      .from(salesForecastReviewItems)
      .innerJoin(skus, eq(skus.id, salesForecastReviewItems.skuId))
      .where(
        and(
          eq(salesForecastReviewItems.versionId, versionId),
          eq(salesForecastReviewItems.skuId, resolvedSkuId),
          salesRegion
            ? eq(salesForecastReviewItems.salesRegion, salesRegion)
            : eq(salesForecastReviewItems.station, station),
          eq(salesForecastReviewItems.platform, platform),
        ),
      )
      .orderBy(desc(salesForecastReviewItems.createdAt)),
  ]);

  const monthsFromQuery = parseMonthsQuery(c.req.query('months'));
  const monthLabels =
    monthsFromQuery.length > 0 ? monthsFromQuery : versionSummary.monthLabels;
  let actualByMonth = buildForecastDrawerActualByMonth({
    monthLabels,
    qtyByMonthLabel: new Map(),
  });

  if (monthLabels.length > 0) {
    const parsedMonths = monthLabels
      .map((label) => ({ label, parsed: parseForecastMonth(label) }))
      .filter(
        (row): row is { label: string; parsed: { year: number; month: number } } =>
          row.parsed != null,
      );

    if (parsedMonths.length > 0) {
      const sorted = [...parsedMonths].sort(
        (a, b) =>
          a.parsed.year - b.parsed.year || a.parsed.month - b.parsed.month,
      );
      const first = sorted[0]!.parsed;
      const last = sorted[sorted.length - 1]!.parsed;
      const monthlyBySku = await loadMonthlySalesBySkuIds({
        skuIds: [resolvedSkuId],
        platform: normalizeSalesPlatform(platform),
        minYear: first.year,
        minMonth: first.month,
        maxYear: last.year,
        maxMonth: last.month,
      });
      const qtyByMonthLabel = new Map<string, number>();
      for (const row of monthlyBySku.get(resolvedSkuId) ?? []) {
        const label = formatForecastMonth(row.saleYear, row.month);
        qtyByMonthLabel.set(label, (qtyByMonthLabel.get(label) ?? 0) + row.qtySold);
      }
      actualByMonth = buildForecastDrawerActualByMonth({
        monthLabels,
        qtyByMonthLabel,
      });
    }
  }

  return c.json({
    versionSummary,
    context: contexts[contextKey] ?? null,
    reviewItems: reviewRows.map(mapReviewItemRow),
    actualByMonth,
    sku: {
      id: skuRow.id,
      code: skuRow.code,
      name: skuRow.name,
      category: skuRow.category,
      productCategory: skuRow.productCategory,
      lifecycle: skuRow.lifecycle,
      salesCountry: skuRow.salesCountry,
      ownerName: skuRow.ownerName,
      developerName: skuRow.developerName,
      merchantCode: skuRow.merchantCode,
      merchantName: skuRow.merchantName,
      specAttrs: skuRow.specAttrs,
      unit: skuRow.unit,
      leadTimeDays: skuRow.leadTimeDays,
      moq: skuRow.moq,
    },
  });
});

salesForecastRoutes.post(
  '/sales-forecasts/review-items/batch-status',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const body = await c.req.json<{
      ids?: string[];
      status?: 'pending' | 'reviewed' | 'ignored';
    }>();
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string' && id.trim()) : [];
    if (ids.length === 0) return c.json({ message: 'ids is required' }, 400);
    if (!body.status || !isOneOf(body.status, REVIEW_STATUSES)) {
      return c.json({ message: 'status must be one of pending, reviewed, ignored' }, 400);
    }
    const updated = await updateReviewItemsStatus(ids, body.status);
    return c.json({ updated });
  },
);

salesForecastRoutes.post(
  '/sales-forecasts/review-items/clear',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{
      versionId?: string;
      scope?: 'all' | 'version' | 'completed';
      confirmAll?: boolean;
    }>();
    const scope = body.scope ?? 'completed';
    if (!isOneOf(scope, ['all', 'version', 'completed'] as const)) {
      return c.json({ message: 'scope must be one of all, version, completed' }, 400);
    }
    if (scope === 'all' && !body.confirmAll) {
      return c.json({ message: 'Clearing all review items requires confirmAll: true' }, 400);
    }

    try {
      const result = await clearReviewItems({ versionId: body.versionId, scope });
      await writeAuditLog(c, {
        action: 'sales_forecast.clear_review_items',
        resourceType: 'sales_forecast_review_items',
        resourceId: body.versionId,
        detail: { scope, deleted: result.deleted },
        user,
      });
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Clear review items failed';
      return c.json({ message }, 400);
    }
  },
);

salesForecastRoutes.post(
  '/sales-forecasts/review-items/batch',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{
      versionId?: string;
      action?: 'accept_suggested' | 'ignore_info' | 'ignore_all_pending';
    }>();
    const versionId = body.versionId?.trim();
    const action = body.action;
    if (!versionId) return c.json({ message: 'versionId is required' }, 400);
    if (!action || !isOneOf(action, ['accept_suggested', 'ignore_info', 'ignore_all_pending'] as const)) {
      return c.json(
        { message: 'action must be one of accept_suggested, ignore_info, ignore_all_pending' },
        400,
      );
    }

    try {
      const result = await batchProcessReviewItems({
        versionId,
        action,
        reviewerId: user.id,
      });
      await writeAuditLog(c, {
        action: 'sales_forecast.batch_review_items',
        resourceType: 'sales_forecast_version',
        resourceId: versionId,
        detail: { action, ...result },
        user,
      });
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Batch review failed';
      return c.json({ message }, 400);
    }
  },
);

salesForecastRoutes.patch('/sales-forecasts/review-items/:id', requireMenu('data.forecast'), requireForecastWrite, async (c) => {
  const user = await getCurrentUser(c);
  const reviewItemId = c.req.param('id');
  if (!reviewItemId) return c.json({ message: 'Review item id required' }, 400);
  const body = await c.req.json<{
    status?: 'pending' | 'reviewed' | 'ignored';
    reviewedDailyAvg?: number;
  }>();
  const requestedStatus = body.status?.trim();
  let nextStatus: (typeof REVIEW_STATUSES)[number] = 'reviewed';
  if (requestedStatus) {
    if (!isOneOf(requestedStatus, REVIEW_STATUSES)) {
      return c.json({ message: 'Invalid review status' }, 400);
    }
    nextStatus = requestedStatus;
  }

  if (body.reviewedDailyAvg != null) {
    return c.json(
      { message: 'reviewedDailyAvg is deprecated; review only marks acknowledgment without changing forecast' },
      400,
    );
  }

  const [existingReview] = await db
    .select()
    .from(salesForecastReviewItems)
    .where(eq(salesForecastReviewItems.id, reviewItemId))
    .limit(1);

  if (!existingReview) return c.json({ message: 'Review item not found' }, 404);

  if (nextStatus === 'reviewed') {
    const version = await getForecastVersionById(existingReview.versionId);
    if (!version) return c.json({ message: 'Forecast version not found' }, 404);
    if (version.status !== 'draft') {
      return c.json({ message: 'Only draft version accepts review updates' }, 400);
    }
  }

  const [updated] = await db
    .update(salesForecastReviewItems)
    .set({
      status: nextStatus,
      reviewerId: user.id,
      reviewedAt: new Date(),
    })
    .where(eq(salesForecastReviewItems.id, reviewItemId))
    .returning();

  if (!updated) return c.json({ message: 'Review item not found' }, 404);

  const [row] = await db
    .select({
      id: salesForecastReviewItems.id,
      versionId: salesForecastReviewItems.versionId,
      skuId: salesForecastReviewItems.skuId,
      skuCode: skus.code,
      skuName: skus.name,
      station: salesForecastReviewItems.station,
      platform: salesForecastReviewItems.platform,
      issueType: salesForecastReviewItems.issueType,
      severity: salesForecastReviewItems.severity,
      message: salesForecastReviewItems.message,
      suggestedDailyAvg: salesForecastReviewItems.suggestedDailyAvg,
      reviewedDailyAvg: salesForecastReviewItems.reviewedDailyAvg,
      status: salesForecastReviewItems.status,
      createdAt: salesForecastReviewItems.createdAt,
    })
    .from(salesForecastReviewItems)
    .innerJoin(skus, eq(skus.id, salesForecastReviewItems.skuId))
    .where(eq(salesForecastReviewItems.id, updated.id))
    .limit(1);

  if (!row) return c.json({ message: 'Review item not found' }, 404);
  return c.json(mapReviewItemRow(row));
});

salesForecastRoutes.get('/sales-forecasts/trends', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const dimensionQuery = c.req.query('dimensionType')?.trim();
  if (dimensionQuery && !isOneOf(dimensionQuery, SEASONALITY_DIMENSION_TYPES)) {
    return c.json({ message: 'dimensionType must be one of category, project_group' }, 400);
  }
  const dimensionType = isOneOf(dimensionQuery, SEASONALITY_DIMENSION_TYPES)
    ? dimensionQuery
    : undefined;
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );

  if (scopeEmpty) {
    return c.json({ items: [], total: 0, page, pageSize });
  }

  const conditions = [];
  if (dimensionType) conditions.push(eq(salesForecastSeasonality.dimensionType, dimensionType));
  const scopeCond = seasonalityProjectGroupScopeCondition(projectGroupScope);
  if (scopeCond) conditions.push(scopeCond);
  const where = conditions.length ? and(...conditions) : undefined;

  const base = db.select().from(salesForecastSeasonality).$dynamic();
  const [rows, countRow] = await Promise.all([
    base
      .where(where)
      .orderBy(salesForecastSeasonality.dimensionValue, salesForecastSeasonality.month)
      .limit(pageSize)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(salesForecastSeasonality)
      .where(where),
  ]);

  return c.json({
    items: rows.map((row) => ({
      ...row,
      seasonalityFactor: numericOrNull(row.seasonalityFactor) ?? 0,
      trendFactor: numericOrNull(row.trendFactor),
    })),
    total: countRow[0]?.count ?? 0,
    page,
    pageSize,
  });
});

salesForecastRoutes.get('/sales-forecasts/trends/horizon', requireMenu('data.forecast'), async (c) => {
  const { scope: projectGroupScope } = await resolveForecastRouteProjectGroupScope(c);
  const dimensionQuery = c.req.query('dimensionType')?.trim();
  if (dimensionQuery && !isOneOf(dimensionQuery, SEASONALITY_DIMENSION_TYPES)) {
    return c.json({ message: 'dimensionType must be one of category, project_group' }, 400);
  }
  const dimensionType = isOneOf(dimensionQuery, SEASONALITY_DIMENSION_TYPES)
    ? dimensionQuery
    : undefined;
  const search = c.req.query('search')?.trim() || undefined;
  const monthCountRaw = Number(c.req.query('monthCount')?.trim());
  const monthCount = Number.isFinite(monthCountRaw) ? monthCountRaw : undefined;
  const historyMonthCountRaw = Number(c.req.query('historyMonthCount')?.trim());
  const historyMonthCount = Number.isFinite(historyMonthCountRaw) ? historyMonthCountRaw : undefined;
  const { page, pageSize } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );

  const result = await listSeasonalityHorizon({
    dimensionType,
    search,
    page,
    pageSize,
    monthCount,
    historyMonthCount,
    projectGroupScope,
  });
  return c.json(result);
});

salesForecastRoutes.get('/sales-forecasts/horizon', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const versionId = c.req.query('versionId')?.trim() || undefined;
  const station = c.req.query('station')?.trim() || undefined;
  const platform = c.req.query('platform')?.trim() || undefined;
  const platforms = readPlatformsQuery(c);
  const channelView = c.req.query('channelView')?.trim() || undefined;
  const salesRegion = c.req.query('salesRegion')?.trim().toUpperCase() || undefined;
  const salesRegions = readSalesRegionsQuery(c);
  const splitByRegion = ['1', 'true'].includes(c.req.query('splitByRegion')?.trim().toLowerCase() ?? '');
  const includeCurrentMonthActual = ['1', 'true'].includes(
    c.req.query('includeCurrentMonthActual')?.trim().toLowerCase() ?? '',
  );
  const paginateBy =
    c.req.query('paginateBy')?.trim().toLowerCase() === 'detail' ? 'detail' : 'identity';
  const skuCode = c.req.query('skuCode')?.trim() || undefined;
  const skuId = c.req.query('skuId')?.trim() || undefined;
  const projectGroupQuery = readProjectGroupQuery(c);
  if ('error' in projectGroupQuery) return c.json({ message: projectGroupQuery.error }, 400);
  const profileSegment = c.req.query('profileSegment')?.trim() || undefined;
  const pendingCalibration = c.req.query('pendingCalibration')?.trim() === 'true';
  const monthCountRaw = Number(c.req.query('monthCount')?.trim());
  const monthCount = Number.isFinite(monthCountRaw) ? monthCountRaw : undefined;
  const historyMonthCountRaw = Number(c.req.query('historyMonthCount')?.trim());
  const historyMonthCount = Number.isFinite(historyMonthCountRaw) ? historyMonthCountRaw : undefined;
  const { page, pageSize } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );

  if (scopeEmpty) {
    return c.json({
      horizon: [],
      historyHorizon: [],
      items: [],
      total: 0,
      page,
      pageSize,
      version: null,
      excludeAccessories: true,
      accessoryEmptyReason: null,
    });
  }

  const result = await listForecastHorizon({
    versionId,
    station,
    platform,
    platforms,
    channelView,
    salesRegion,
    salesRegions,
    splitByRegion,
    includeCurrentMonthActual,
    paginateBy,
    skuId,
    skuCode,
    projectGroups: projectGroupQuery.projectGroups,
    profileSegment,
    pendingCalibration: pendingCalibration || undefined,
    page,
    pageSize,
    monthCount,
    historyMonthCount,
    productScope: parseProductScope(c.req.query('productScope')),
    projectGroupScope,
  });
  return c.json(result);
});

const ROLLUP_VIEWS: readonly ForecastRollupView[] = [
  'region_platform',
  'region_all_platforms',
  'all_regions_platform',
  'all_regions_all_platforms',
];

function parseRollupView(raw: string | undefined): ForecastRollupView | undefined {
  const value = raw?.trim().toLowerCase() as ForecastRollupView | undefined;
  return value && (ROLLUP_VIEWS as readonly string[]).includes(value) ? value : undefined;
}

/**
 * 区域×渠道加总视图：读版本叶子（sales_region <> 'ALL'），按 rollupView 加总。
 * 遗留 sales_region='ALL' 行不参与加总（避免双计）；若版本仅含遗留行，返回 legacy=true 标记。
 */
salesForecastRoutes.get('/sales-forecasts/rollup', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const versionId = c.req.query('versionId')?.trim();
  if (!versionId) return c.json({ message: 'versionId is required' }, 400);
  const view = parseRollupView(c.req.query('rollupView')) ?? 'region_platform';
  const skuCode = c.req.query('skuCode')?.trim() || undefined;
  const platform = c.req.query('platform')?.trim() || undefined;

  const conditions = [
    eq(salesForecastMonthly.versionId, versionId),
    sql`${salesForecastMonthly.salesRegion} <> 'ALL'`,
  ];
  if (!scopeEmpty) {
    const skuScopeCond = skuProjectGroupCondition(projectGroupScope);
    if (skuScopeCond) conditions.push(skuScopeCond);
  }
  if (skuCode) conditions.push(eq(skus.code, skuCode));
  if (platform) {
    const code = await resolveSalesPlatformCode(platform);
    if (code) conditions.push(eq(salesForecastMonthly.platform, code));
  }
  const rows = scopeEmpty
    ? []
    : await db
        .select({
          skuId: salesForecastMonthly.skuId,
          skuCode: skus.code,
          salesRegion: salesForecastMonthly.salesRegion,
          platform: salesForecastMonthly.platform,
          forecastYear: salesForecastMonthly.forecastYear,
          month: salesForecastMonthly.month,
          forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
          manualDailyAvg: salesForecastMonthly.manualDailyAvg,
        })
        .from(salesForecastMonthly)
        .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
        .where(and(...conditions));

  const leaves = rows.map((row) => {
    const daily = mapForecastDailyFields({
      forecastDailyAvg: row.forecastDailyAvg,
      manualDailyAvg: row.manualDailyAvg,
    });
    return {
      skuId: row.skuId,
      salesRegion: row.salesRegion,
      platform: row.platform,
      forecastYear: row.forecastYear,
      month: row.month,
      effectiveDailyAvg: daily.effectiveDailyAvg,
    };
  });

  const rolled = rollupForecastLeaves(leaves, view);

  // 检测是否为遗留版本（无区域叶子）
  const legacyCheck = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(salesForecastMonthly)
    .where(
      and(
        eq(salesForecastMonthly.versionId, versionId),
        eq(salesForecastMonthly.salesRegion, 'ALL'),
      ),
    );

  return c.json({
    view,
    items: rolled,
    legacy: rows.length === 0 && (legacyCheck[0]?.count ?? 0) > 0,
  });
});

salesForecastRoutes.get('/sales-forecasts/horizon/export', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const versionId = c.req.query('versionId')?.trim();
  if (!versionId) {
    return c.json({ message: 'versionId is required' }, 400);
  }

  const modeRaw = c.req.query('mode')?.trim().toLowerCase();
  const mode: ForecastHorizonExportMode =
    modeRaw === 'detail' ? 'detail' : modeRaw === 'calibration' ? 'calibration' : 'wide';
  const version = await getForecastVersionById(versionId);
  if (!version) {
    return c.json({ message: 'Forecast version not found' }, 404);
  }

  if (mode === 'calibration') {
    const channelView = c.req.query('channelView')?.trim().toLowerCase();
    const splitByRegion = ['1', 'true'].includes(
      c.req.query('splitByRegion')?.trim().toLowerCase() ?? '',
    );
    const singleRegion = c.req.query('salesRegion')?.trim().toUpperCase();
    const salesRegions = [
      ...new Set([...readSalesRegionsQuery(c), ...(singleRegion ? [singleRegion] : [])]),
    ];
    const hasRegionLeaves = await db
      .select({ id: salesForecastMonthly.id })
      .from(salesForecastMonthly)
      .where(
        and(eq(salesForecastMonthly.versionId, versionId), ne(salesForecastMonthly.salesRegion, 'ALL')),
      )
      .limit(1);
    if (hasRegionLeaves.length > 0) {
      if (!canExportCalibrationTable({ channelView, splitByRegion, salesRegions })) {
        return c.json(
          {
            message:
              '导出校准表须为「分平台」，且区域为「分区域」或只筛选一个销售区域',
          },
          400,
        );
      }
    } else if (channelView !== 'by_channel') {
      return c.json(
        { message: '导出校准表须使用分平台视图：在矩阵筛选区将「平台展示」切换为「分平台」' },
        400,
      );
    }
  }

  const monthCountRaw = Number(c.req.query('monthCount')?.trim());
  const monthCount = Number.isFinite(monthCountRaw) ? monthCountRaw : undefined;
  const historyMonthCountRaw = Number(c.req.query('historyMonthCount')?.trim());
  const historyMonthCount = Number.isFinite(historyMonthCountRaw) ? historyMonthCountRaw : undefined;
  const pendingCalibration = c.req.query('pendingCalibration')?.trim() === 'true';
  const projectGroupQuery = readProjectGroupQuery(c);
  if ('error' in projectGroupQuery) return c.json({ message: projectGroupQuery.error }, 400);

  const stamp = new Date().toISOString().slice(0, 10);
  const safeName = version.versionNo.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 48);
  const suffix = mode === 'detail' ? 'detail' : mode === 'calibration' ? 'calibration' : 'wide';
  const extension = mode === 'calibration' ? 'xlsx' : 'csv';
  const fileName = `forecast-horizon-${suffix}-${safeName}-${stamp}.${extension}`;
  const modeLabel =
    mode === 'detail' ? '明细' : mode === 'calibration' ? '校准表' : '宽表';
  return enqueueDownloadJob(c, {
    jobType: 'sales_forecast_horizon',
    title: `销量预测矩阵-${modeLabel}-${version.versionNo}`,
    fileName,
    params: {
      mode,
      versionId,
      versionNo: version.versionNo,
      station: c.req.query('station')?.trim() || undefined,
      platform: c.req.query('platform')?.trim() || undefined,
      platforms: readPlatformsQuery(c),
      channelView: c.req.query('channelView')?.trim() || undefined,
      salesRegion: c.req.query('salesRegion')?.trim().toUpperCase() || undefined,
      salesRegions: readSalesRegionsQuery(c),
      splitByRegion: ['1', 'true'].includes(c.req.query('splitByRegion')?.trim().toLowerCase() ?? ''),
      skuCode: c.req.query('skuCode')?.trim() || undefined,
      projectGroups: projectGroupQuery.projectGroups,
      profileSegment: c.req.query('profileSegment')?.trim() || undefined,
      pendingCalibration: pendingCalibration || undefined,
      monthCount,
      historyMonthCount: mode === 'calibration' ? 0 : historyMonthCount,
      projectGroupScope,
      scopeEmpty,
    },
  });
});

async function readCalibrationImportCsvBuffer(c: Context): Promise<Buffer | Response> {
  const contentType = c.req.header('content-type') ?? '';
  if (contentType.includes('multipart/form-data')) {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return c.json({ message: 'file is required' }, 400);
    }
    return Buffer.from(await file.arrayBuffer());
  }
  const body = await c.req.json<{ csv?: string }>().catch(() => ({ csv: undefined }));
  const csv = body.csv?.trim();
  if (!csv) {
    return c.json({ message: 'csv or file is required' }, 400);
  }
  return Buffer.from(csv, 'utf8');
}

async function handleCalibrationImport(c: Context, commit: boolean) {
  const versionId = c.req.param('id')?.trim();
  if (!versionId) return c.json({ message: 'version id required' }, 400);

  const bufferOrResponse = await readCalibrationImportCsvBuffer(c);
  if (bufferOrResponse instanceof Response) return bufferOrResponse;

  try {
    const result = await runForecastCalibrationImport({
      versionId,
      csvBuffer: bufferOrResponse,
      commit,
    });
    if (commit && result.hasBlockingIssues) {
      return c.json(
        { message: '导入存在错误，未写入', ...result },
        400,
      );
    }
    if (commit && result.applied != null && result.applied > 0) {
      const user = await getCurrentUser(c);
      await writeAuditLog(c, {
        action: 'sales_forecast.calibration_import',
        resourceType: 'sales_forecast_version',
        resourceId: versionId,
        detail: {
          updated: result.updated,
          skipped: result.skipped,
          errors: result.errors,
          applied: result.applied,
        },
        user,
      });
    }
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Calibration import failed';
    return c.json({ message }, 400);
  }
}

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/calibration-import/preview',
  requireMenu('data.forecast'),
  requireForecastWrite,
  (c) => handleCalibrationImport(c, false),
);

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/calibration-import/commit',
  requireMenu('data.forecast'),
  requireForecastWrite,
  (c) => handleCalibrationImport(c, true),
);

async function readCalibrationClearFilters(c: Context): Promise<CalibrationClearFilters | undefined> {
  const body = await c.req.json<CalibrationClearFilters>().catch(() => ({}));
  return normalizeCalibrationClearFilters(body);
}

async function handleCalibrationClear(c: Context, commit: boolean) {
  const versionId = c.req.param('id')?.trim();
  if (!versionId) return c.json({ message: 'version id required' }, 400);

  try {
    const filters = await readCalibrationClearFilters(c);
    const result = await clearForecastVersionCalibrations({ versionId, commit, filters });
    if (commit && (result.cleared ?? 0) > 0) {
      const user = await getCurrentUser(c);
      await writeAuditLog(c, {
        action: 'sales_forecast.calibration_clear',
        resourceType: 'sales_forecast_version',
        resourceId: versionId,
        detail: {
          cleared: result.cleared,
          rowsWithManual: result.rowsWithManual,
          filters: filters ?? null,
        },
        user,
      });
    }
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Clear calibration failed';
    return c.json({ message }, 400);
  }
}

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/calibration-clear/preview',
  requireMenu('data.forecast'),
  requireForecastWrite,
  (c) => handleCalibrationClear(c, false),
);

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/calibration-clear/commit',
  requireMenu('data.forecast'),
  requireForecastWrite,
  (c) => handleCalibrationClear(c, true),
);

salesForecastRoutes.post(
  '/sales-forecasts/trends/rebuild',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    try {
      const result = await rebuildSeasonalityFromSalesHistoryMonthly({ createdBy: user.id });
      await writeAuditLog(c, {
        action: 'sales_forecast.rebuild_seasonality',
        resourceType: 'sales_forecast_seasonality',
        detail: result,
        user,
      });
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Seasonality rebuild failed';
      return c.json({ message }, 400);
    }
  },
);

salesForecastRoutes.post(
  '/sales-forecasts/reset-all',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{ confirmAll?: boolean }>().catch(() => ({}));
    if (!body.confirmAll) {
      return c.json({ message: 'Clearing all forecast data requires confirmAll: true' }, 400);
    }

    try {
      const result = await clearAllForecastData();
      await writeAuditLog(c, {
        action: 'sales_forecast.reset_all',
        resourceType: 'sales_forecast',
        detail: result,
        user,
      });
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '清空预测数据失败';
      return c.json({ message }, 500);
    }
  },
);

salesForecastRoutes.get('/sales-forecast-versions', requireMenu('data.forecast'), async (c) => {
  const statusQuery = c.req.query('status')?.trim();
  if (statusQuery && !isOneOf(statusQuery, FORECAST_VERSION_STATUSES)) {
    return c.json({ message: 'status must be one of draft, published, archived' }, 400);
  }
  const includeStats = c.req.query('includeStats')?.trim() === '1';
  const statsScopeRaw = c.req.query('statsScope')?.trim();
  const statsScope = statsScopeRaw === 'full' ? 'full' : 'list';
  const result = await listForecastVersionsPage({
    status: statusQuery as ForecastVersionStatus | undefined,
    q: c.req.query('q')?.trim(),
    startMonth: c.req.query('startMonth')?.trim(),
    page: Number(c.req.query('page') ?? 1),
    pageSize: Number(c.req.query('pageSize') ?? 20),
    includeStats,
    statsScope,
  });
  return c.json(result);
});

salesForecastRoutes.get('/sales-forecast-versions/:id', requireMenu('data.forecast'), async (c) => {
  const row = await getForecastVersionWithStats(c.req.param('id'));
  if (!row) return c.json({ message: 'Version not found' }, 404);
  return c.json(row);
});

salesForecastRoutes.get(
  '/sales-forecast-versions/:id/qty-totals',
  requireMenu('data.forecast'),
  async (c) => {
    const result = await getVersionQtyTotals(c.req.param('id'));
    if (!result) return c.json({ message: 'Version not found' }, 404);
    return c.json(result);
  },
);

salesForecastRoutes.post('/sales-forecast-versions', requireMenu('data.forecast'), requireForecastWrite, async (c) => {
  const user = await getCurrentUser(c);
  const body = await c.req.json<{ versionName?: string; station?: string }>();

  const row = await getOrCreateDraftVersion({
    versionName: body.versionName?.trim() || undefined,
    station: body.station?.trim() ? body.station.trim().toUpperCase() : undefined,
    createdBy: user.id,
  });

  await writeAuditLog(c, {
    action: 'forecast_version.create',
    resourceType: 'sales_forecast_version',
    resourceId: row.id,
    user,
  });

  return c.json(row, 201);
});

salesForecastRoutes.get('/sales-forecast-versions/:id/validate', requireMenu('data.forecast'), async (c) => {
  const versionId = c.req.param('id');
  return c.json(await collectForecastValidation(versionId));
});

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/publish',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const versionId = c.req.param('id');
    const version = await getForecastVersionById(versionId);
    if (!version) return c.json({ message: 'Version not found' }, 404);
    try {
      assertForecastVersionEligibleForReplenishment(version.startMonth);
    } catch (err) {
      const message = err instanceof Error ? err.message : '不可发布';
      const status =
        err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
          ? err.status
          : 400;
      return c.json({ message }, status as 400);
    }
    const body = await c.req.json().catch(() => ({} as { guardOverrideReason?: string }));
    const validation = await collectForecastValidation(versionId, body.guardOverrideReason);
    if (!validation.canPublish) {
      return c.json({ message: 'Validation failed', issues: validation.issues }, 400);
    }

    const published = await publishForecastVersion(versionId, user.id);
    const guardWaivers = validation.issues.filter(
      (issue) => issue.code === AGGREGATE_GUARD_CODE && issue.message.includes('人工放行'),
    );
    await writeAuditLog(c, {
      action: 'forecast_version.publish',
      resourceType: 'sales_forecast_version',
      resourceId: versionId,
      detail: {
        warningCount: validation.issues.filter((i) => i.level === 'warning').length,
        guardOverrideReason: validation.guardOverrideReason,
        guardWaivers: guardWaivers.map((issue) => issue.message),
      },
      user,
    });
    return c.json({ version: published, issues: validation.issues });
  },
);

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/regenerate',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const versionId = c.req.param('id');
    const version = await getForecastVersionById(versionId);
    if (!version) return c.json({ message: '版本不存在' }, 404);
    if (version.status !== 'draft') {
      return c.json({ message: '仅草稿版本可重新全量预测' }, 400);
    }
    if (isForecastPipelineBusy(version.pipelineStatus)) {
      return c.json({ message: '版本正在生成或影子落地中，请稍后再试' }, 409);
    }
    const startMonth = version.startMonth?.trim();
    if (!startMonth) {
      return c.json({ message: '草稿缺少开始月，无法重算' }, 400);
    }
    let effectiveAsOf: Date;
    try {
      effectiveAsOf = parseAndValidateForecastStartMonth(startMonth).asOf;
    } catch {
      effectiveAsOf = resolveForecastStartMonthAsOf(startMonth);
    }
    const withStats = await getForecastVersionWithStats(versionId);
    const monthCount =
      withStats?.stats.monthCount && withStats.stats.monthCount > 0
        ? withStats.stats.monthCount
        : FORECAST_HORIZON_MONTHS;

    const taskInput = {
      platform: 'ALL',
      versionName: version.versionName,
      monthCount,
      startMonth,
      today: effectiveAsOf,
      createdBy: user.id,
      existingVersionId: version.id,
      forceNewVersion: false,
      preserveCalibrations: true,
      excludeAccessories: version.excludeAccessories !== false,
    };

    const run = await startTaskRun('forecast_baseline', user.id);
    void runBaselineForecastTask(run.id, taskInput).catch((err) => {
      console.error('[forecast] background regen task error:', err);
    });

    return c.json(
      {
        async: true,
        taskRunId: run.id,
        status: 'running',
        versionId: version.id,
        monthCount,
      },
      202,
    );
  },
);

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/unpublish',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    try {
      const row = await unpublishForecastVersion(c.req.param('id'), user.id);
      await writeAuditLog(c, {
        action: 'sales_forecast.unpublish',
        resourceType: 'sales_forecast_version',
        resourceId: row.id,
        user,
      });
      return c.json(row);
    } catch (err) {
      const message = err instanceof Error ? err.message : '撤回发布失败';
      const status =
        err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
          ? err.status
          : 500;
      return c.json({ message }, status);
    }
  },
);

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/merge-to-published',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const versionId = c.req.param('id');
    const body = await c.req.json().catch(() => ({} as { guardOverrideReason?: string }));
    const validation = await collectForecastValidation(versionId, body.guardOverrideReason);
    if (!validation.canPublish) {
      return c.json({ message: 'Validation failed', issues: validation.issues }, 400);
    }
    try {
      const draft = await getForecastVersionById(versionId);
      if (!draft) return c.json({ message: '预测版本不存在' }, 404);
      const mergeBlock = formalMonthMergeToPublishedBlockMessage(draft.startMonth);
      if (mergeBlock) return c.json({ message: mergeBlock }, 409);
      const result = await mergeDraftIntoPrimaryPublished(versionId, user.id);
      await writeAuditLog(c, {
        action: 'forecast_version.merge_to_published',
        resourceType: 'sales_forecast_version',
        resourceId: versionId,
        detail: {
          mode: result.mode,
          targetVersionId: result.targetVersionId,
          mergedSkuCount: result.mergedSkuCount,
          mergedForecastRows: result.mergedForecastRows,
          mergedReviewItems: result.mergedReviewItems,
          guardOverrideReason: validation.guardOverrideReason,
        },
        user,
      });
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '合入失败';
      const status =
        err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
          ? err.status
          : 500;
      return c.json({ message }, status as 400 | 404 | 500);
    }
  },
);

salesForecastRoutes.post(
  '/sales-forecast-versions/:id/archive',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const row = await archiveForecastVersion(c.req.param('id'));
    if (!row) return c.json({ message: 'Version not found' }, 404);
    await writeAuditLog(c, {
      action: 'forecast_version.archive',
      resourceType: 'sales_forecast_version',
      resourceId: row.id,
      user,
    });
    return c.json(row);
  },
);

salesForecastRoutes.delete(
  '/sales-forecast-versions/:id',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    try {
      const result = await deleteDraftForecastVersion(c.req.param('id'));
      await writeAuditLog(c, {
        action: 'forecast_version.delete',
        resourceType: 'sales_forecast_version',
        resourceId: result.id,
        detail: { versionNo: result.versionNo, deleted: result.deleted },
        user,
      });
      return c.json(result);
    } catch (err) {
      const status =
        err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
          ? err.status
          : 500;
      const message = err instanceof Error ? err.message : '删除失败';
      if (status === 404 || status === 400 || status === 409) {
        return c.json({ message }, status);
      }
      throw err;
    }
  },
);

salesForecastRoutes.get('/sales-forecast-versions/:id/impact-preview', requireMenu('data.forecast'), async (c) => {
  const versionId = c.req.param('id');
  try {
    const preview = await buildForecastImpactPreview(versionId);
    const publishedId = await getPrimaryPublishedVersionId(preview.station ?? undefined);
    if (publishedId && publishedId !== versionId) {
      const delta = await compareForecastDemandChange({
        versionId,
        baselineVersionId: publishedId,
        station: preview.station ?? undefined,
      });
      preview.summary += `\n相较当前发布版本，${delta.changedSkuCount} 个 SKU 预测日均变化超过 5%。`;
    }
    return c.json(preview);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Impact preview failed';
    return c.json({ message }, 400);
  }
});

salesForecastRoutes.get('/sales-forecast-versions/:id/review-summary', requireMenu('data.forecast'), async (c) => {
  const versionId = c.req.param('id');
  const validation = await collectForecastValidation(versionId);
  const issues = validation.issues;
  const version = await getForecastVersionById(versionId);
  const summary = buildForecastReviewSummary({
    versionName: version?.versionName ?? versionId,
    versionStatus: version?.status ?? 'unknown',
    issues,
    rowCount: validation.rowCount,
  });
  return c.json({ summary, issues });
});

salesForecastRoutes.post(
  '/sales-forecasts/monthly-sales/aggregate',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{ lookbackMonths?: number }>().catch(() => ({}));
    const lookbackMonths = body.lookbackMonths ?? 36;
    if (!Number.isInteger(lookbackMonths) || lookbackMonths < 1 || lookbackMonths > 36) {
      return c.json({ message: 'lookbackMonths must be an integer between 1 and 36' }, 400);
    }

    const aggregate = await aggregateSalesHistoryMonthlyFromDaily({ lookbackMonths });
    const coverage = await getMonthlySalesCoverageStats();

    await writeAuditLog(c, {
      action: 'sales_forecast.aggregate_monthly_sales',
      resourceType: 'sales_history_monthly',
      detail: { ...aggregate, coverage },
      user,
    });

    return c.json({ aggregate, coverage });
  },
);

salesForecastRoutes.post(
  '/sales-forecasts/accuracy/backtest',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{
      monthCount?: number;
      versionId?: string;
      createReviewItems?: boolean;
    }>();

    // 有 versionId 时按版本地平线已结束月回测，忽略客户端 monthCount
    if (!body.versionId) {
      const monthCount = body.monthCount ?? 6;
      if (!Number.isInteger(monthCount) || monthCount < 1 || monthCount > 24) {
        return c.json({ message: 'monthCount must be an integer between 1 and 24' }, 400);
      }
    }

    const run = await startTaskRun('forecast_accuracy_backtest', user.id);
    void runForecastAccuracyBacktestTask(run.id, {
      monthCount: body.monthCount,
      versionId: body.versionId,
      createReviewItems: body.createReviewItems ?? true,
      triggeredByUserId: user.id,
    }).catch((err) => {
      console.error('[forecast] background accuracy backtest task error:', err);
    });

    return c.json(
      {
        async: true,
        taskRunId: run.id,
        status: 'running' as const,
      },
      202,
    );
  },
);

salesForecastRoutes.get(
  '/sales-forecasts/accuracy/backtest/tasks/:taskRunId',
  requireMenu('data.forecast'),
  async (c) => {
    const taskRunId = c.req.param('taskRunId')?.trim();
    if (!taskRunId) {
      return c.json({ message: 'taskRunId is required' }, 400);
    }

    const run = await getTaskRunById(taskRunId);
    if (!run || run.taskName !== 'forecast_accuracy_backtest') {
      return c.json({ message: 'Task run not found' }, 404);
    }

    const result =
      run.status === 'success' ? parseAccuracyBacktestTaskResult(run.resultSummary) : null;
    return c.json({
      taskRunId: run.id,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      errorMessage: run.errorMessage,
      result,
    });
  },
);

/** @deprecated 产品 UI 已下线；保留供脚本/离线诊断。主路径：历史开始月生成 + 当前版本批量回溯 */
salesForecastRoutes.post(
  '/sales-forecasts/accuracy/walkforward',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{
      asOf?: string;
      monthCount?: number;
      station?: string;
      platform?: string;
      skuCode?: string;
      versionName?: string;
      createReviewItems?: boolean;
      exportCsvPath?: string;
      tierFilter?: 'core' | 'mid' | 'tail' | 'all';
      replaceVersion?: boolean;
    }>();

    const asOf = body.asOf?.trim() || computeWalkForwardAsOf(body.monthCount ?? 6);
    const monthCount = body.monthCount ?? 6;
    if (!Number.isInteger(monthCount) || monthCount < 1 || monthCount > 24) {
      return c.json({ message: 'monthCount must be an integer between 1 and 24' }, 400);
    }

    try {
      const result = await runWalkForwardAccuracyBacktest({
        asOf,
        monthCount,
        station: body.station,
        platform: body.platform,
        skuCode: body.skuCode,
        versionName: body.versionName,
        createReviewItems: body.createReviewItems ?? false,
        exportCsvPath: body.exportCsvPath,
        tierFilter: body.tierFilter,
        replaceVersion: body.replaceVersion,
        createdBy: user.id,
      });

      await writeAuditLog(c, {
        action: 'sales_forecast.walkforward_backtest',
        resourceType: 'forecast_accuracy_monthly',
        resourceId: result.version.id,
        detail: {
          asOf: result.asOf,
          monthCount: result.monthCount,
          totalUpserted: result.totalUpserted,
          csvPath: result.csvPath,
        },
        user,
      });

      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Walk-forward backtest failed';
      return c.json({ message }, 400);
    }
  },
);

salesForecastRoutes.get('/sales-forecasts/accuracy/diagnostics', requireMenu('data.forecast'), async (c) => {
  const parsedLimit = parseOptionalIntegerQuery(c.req.query('limitTopErrors')?.trim(), 'limitTopErrors', {
    min: 1,
    max: 200,
  });
  if (parsedLimit.error) return c.json({ message: parsedLimit.error }, 400);

  try {
    const diagnostics = await buildForecastAccuracyDiagnostics({
      versionId: c.req.query('versionId')?.trim(),
      versionName: c.req.query('versionName')?.trim(),
      station: c.req.query('station')?.trim(),
      platform: c.req.query('platform')?.trim(),
      startMonth: c.req.query('startMonth')?.trim(),
      endMonth: c.req.query('endMonth')?.trim(),
      asOf: c.req.query('asOf')?.trim(),
      limitTopErrors: parsedLimit.value,
    });
    return c.json(diagnostics);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Forecast accuracy diagnostics failed';
    return c.json({ message }, 400);
  }
});
salesForecastRoutes.post(
  '/sales-forecasts/accuracy/review-queue',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{
      sourceVersionId?: string;
      sourceVersionName?: string;
      targetVersionId?: string;
      station?: string;
      platform?: string;
      startMonth?: string;
      endMonth?: string;
      limit?: number;
      minWmape?: number;
    }>();

    const targetVersionId = body.targetVersionId?.trim();
    if (!targetVersionId) return c.json({ message: 'targetVersionId is required' }, 400);

    try {
      const result = await createForecastAccuracyReviewQueue({
        sourceVersionId: body.sourceVersionId?.trim(),
        sourceVersionName: body.sourceVersionName?.trim(),
        targetVersionId,
        station: body.station?.trim(),
        platform: body.platform?.trim(),
        startMonth: body.startMonth?.trim(),
        endMonth: body.endMonth?.trim(),
        limit: body.limit,
        minWmape: body.minWmape,
      });

      await writeAuditLog(c, {
        action: 'sales_forecast.accuracy_review_queue',
        resourceType: 'sales_forecast_review_items',
        resourceId: targetVersionId,
        detail: {
          sourceVersionId: result.sourceVersion.id,
          targetVersionId,
          candidates: result.candidates,
          upserted: result.upserted,
          skippedCompleted: result.skippedCompleted,
        },
        user,
      });

      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Forecast accuracy review queue failed';
      return c.json({ message }, 400);
    }
  },
);
salesForecastRoutes.get('/sales-forecasts/accuracy/summary', requireMenu('data.forecast'), async (c) => {
  const { scope: projectGroupScope } = await resolveForecastRouteProjectGroupScope(c);
  const parsedYear = parseOptionalIntegerQuery(c.req.query('year')?.trim(), 'year');
  if (parsedYear.error) return c.json({ message: parsedYear.error }, 400);
  const parsedMonth = parseOptionalIntegerQuery(c.req.query('month')?.trim(), 'month', {
    min: 1,
    max: 12,
  });
  if (parsedMonth.error) return c.json({ message: parsedMonth.error }, 400);

  const summary = await summarizeForecastAccuracy({
    versionId: c.req.query('versionId')?.trim(),
    year: parsedYear.value,
    month: parsedMonth.value,
    station: c.req.query('station')?.trim(),
    platform: c.req.query('platform')?.trim(),
    projectGroupScope,
  });
  return c.json(summary);
});

salesForecastRoutes.get('/sales-forecasts/accuracy', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const parsedYear = parseOptionalIntegerQuery(c.req.query('year')?.trim(), 'year');
  if (parsedYear.error) return c.json({ message: parsedYear.error }, 400);
  const parsedMonth = parseOptionalIntegerQuery(c.req.query('month')?.trim(), 'month', {
    min: 1,
    max: 12,
  });
  if (parsedMonth.error) return c.json({ message: parsedMonth.error }, 400);
  const year = parsedYear.value;
  const month = parsedMonth.value;
  const station = c.req.query('station')?.trim();
  const platform = c.req.query('platform')?.trim();
  const versionId = c.req.query('versionId')?.trim();
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );

  const result = scopeEmpty
    ? { items: [], total: 0, page, pageSize }
    : await listForecastAccuracy({
        year,
        month,
        station,
        platform,
        versionId,
        page,
        pageSize,
        rowKind:
          c.req.query('rowKind')?.trim().toLowerCase() === 'miss' ? 'miss' : 'predicted',
        projectGroupScope,
      });
  const summary = buildForecastAccuracyDigest(result.items, result.total);
  return c.json({
    items: result.items,
    summary,
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
  });
});

salesForecastRoutes.get('/sales-forecasts/accuracy/export', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const parsedYear = parseOptionalIntegerQuery(c.req.query('year')?.trim(), 'year');
  if (parsedYear.error) return c.json({ message: parsedYear.error }, 400);
  const parsedMonth = parseOptionalIntegerQuery(c.req.query('month')?.trim(), 'month', {
    min: 1,
    max: 12,
  });
  if (parsedMonth.error) return c.json({ message: parsedMonth.error }, 400);

  const versionId = c.req.query('versionId')?.trim();
  if (!versionId) {
    return c.json({ message: 'versionId is required' }, 400);
  }

  const version = await getForecastVersionById(versionId);
  if (!version) {
    return c.json({ message: 'Forecast version not found' }, 404);
  }

  const groupBy = c.req.query('groupBy')?.trim().toLowerCase();
  const rowKind =
    c.req.query('rowKind')?.trim().toLowerCase() === 'miss' ? 'miss' : 'predicted';
  const stamp = new Date().toISOString().slice(0, 10);
  const safeName = version.versionNo.replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 48);
  const suffix =
    groupBy === 'sku'
      ? rowKind === 'miss'
        ? 'miss-sku-summary'
        : 'sku-summary'
      : rowKind === 'miss'
        ? 'miss'
        : 'detail';
  const fileName = `forecast-accuracy-${suffix}-${safeName}-${stamp}.csv`;
  return enqueueDownloadJob(c, {
    jobType: 'sales_forecast_accuracy',
    title: `销量预测准确率-${version.versionNo}`,
    fileName,
    params: {
      versionId,
      versionNo: version.versionNo,
      year: parsedYear.value,
      month: parsedMonth.value,
      station: c.req.query('station')?.trim(),
      platform: c.req.query('platform')?.trim(),
      groupBy,
      rowKind,
      projectGroupScope,
      scopeEmpty,
    },
  });
});

salesForecastRoutes.get('/sales-forecasts/effective/options', requireMenu('data.forecast'), async (c) => {
  const userScope = await resolveRequestProjectGroupScope(c);
  const scoped = resolveScopedProjectGroups({
    scope: userScope,
    projectGroup: c.req.query('projectGroup'),
    projectGroups: c.req.queries('projectGroups'),
  });
  if (scoped.empty) return c.json({ regions: [], platforms: [] });
  const options = await listEffectiveForecastOptions({
    productScope: parseProductScope(c.req.query('productScope')),
    scopeCondition: scoped.condition,
  });
  return c.json(options);
});

salesForecastRoutes.get('/sales-forecasts/effective/export', requireMenu('data.forecast'), async (c) => {
  const userScope = await resolveRequestProjectGroupScope(c);
  const projectGroups = c.req.queries('projectGroups');
  const grain = c.req.query('grain') === 'leaf' ? 'leaf' : 'network';
  const stamp = new Date().toISOString().slice(0, 10);
  const label = grain === 'leaf' ? '区域平台' : '全网';
  return enqueueDownloadJob(c, {
    jobType: 'effective_forecast',
    title: `生效预测-${label}`,
    fileName: `effective-forecast-${grain}-${stamp}.csv`,
    params: {
      grain,
      q: c.req.query('q')?.trim() || undefined,
      versionNo: c.req.query('versionNo')?.trim() || undefined,
      region: grain === 'leaf' ? c.req.query('region')?.trim() || undefined : undefined,
      platform: grain === 'leaf' ? c.req.query('platform')?.trim() || undefined : undefined,
      projectGroups,
      productScope: parseProductScope(c.req.query('productScope')),
      projectGroupScope: userScope,
    },
  });
});

salesForecastRoutes.get('/sales-forecasts/effective', requireMenu('data.forecast'), async (c) => {
  const userScope = await resolveRequestProjectGroupScope(c);
  const scoped = resolveScopedProjectGroups({
    scope: userScope,
    projectGroup: c.req.query('projectGroup'),
    projectGroups: c.req.queries('projectGroups'),
  });
  const { page, pageSize } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );
  const grain = c.req.query('grain') === 'leaf' ? 'leaf' : 'network';
  const result = await listEffectiveForecasts({
    grain,
    q: c.req.query('q')?.trim(),
    versionNo: c.req.query('versionNo')?.trim(),
    region: c.req.query('region')?.trim(),
    platform: c.req.query('platform')?.trim(),
    productScope: parseProductScope(c.req.query('productScope')),
    scopeCondition: scoped.empty ? sql`false` : scoped.condition,
    page,
    pageSize,
  });
  return c.json(result);
});

salesForecastRoutes.get('/sales-forecasts', requireMenu('data.forecast'), async (c) => {
  const { empty: scopeEmpty, scope: projectGroupScope } =
    await resolveForecastRouteProjectGroupScope(c);
  const skuCode = c.req.query('skuCode')?.trim();
  const station = c.req.query('station')?.trim();
  const salesRegion = c.req.query('salesRegion')?.trim().toUpperCase() || undefined;
  const platform = c.req.query('platform')?.trim();
  const parsedYear = parseOptionalIntegerQuery(c.req.query('year')?.trim(), 'year');
  if (parsedYear.error) return c.json({ message: parsedYear.error }, 400);
  const year = parsedYear.value;
  const versionId = c.req.query('versionId')?.trim();
  const forecastMonth = c.req.query('forecastMonth')?.trim();
  const { page, pageSize, offset } = parseListPagination(
    c.req.query('page')?.trim(),
    c.req.query('pageSize')?.trim(),
  );

  if (scopeEmpty) {
    return c.json({ items: [], total: 0, page, pageSize });
  }

  const conditions = [];
  if (skuCode) conditions.push(eq(skus.code, skuCode));
  const skuScopeCond = skuProjectGroupCondition(projectGroupScope);
  if (skuScopeCond) conditions.push(skuScopeCond);
  if (station) conditions.push(eq(salesForecastMonthly.station, station));
  if (salesRegion) conditions.push(eq(salesForecastMonthly.salesRegion, salesRegion));
  if (platform) {
    const code = await resolveSalesPlatformCode(platform);
    if (code) conditions.push(eq(salesForecastMonthly.platform, code));
  }
  if (year) conditions.push(eq(salesForecastMonthly.forecastYear, year));
  if (versionId) {
    conditions.push(eq(salesForecastMonthly.versionId, versionId));
  } else {
    const publishedId = await getPrimaryPublishedVersionId(station);
    conditions.push(eq(salesForecastMonthly.versionId, publishedId));
  }
  if (forecastMonth) {
    const parsed = forecastMonth.match(/^(\d{4})-(\d{1,2})$/);
    if (!parsed) {
      return c.json({ message: 'forecastMonth must use YYYY-MM format' }, 400);
    }
    const forecastYear = Number(parsed[1]);
    const month = Number(parsed[2]);
    if (!Number.isInteger(forecastYear) || !Number.isInteger(month) || month < 1 || month > 12) {
      return c.json({ message: 'forecastMonth month must be between 1 and 12' }, 400);
    }
    conditions.push(eq(salesForecastMonthly.forecastYear, forecastYear));
    conditions.push(eq(salesForecastMonthly.month, month));
  }

  const base = db
    .select({
      id: salesForecastMonthly.id,
      skuId: salesForecastMonthly.skuId,
      skuCode: skus.code,
      skuName: skus.name,
      station: salesForecastMonthly.station,
      salesRegion: salesForecastMonthly.salesRegion,
      platform: salesForecastMonthly.platform,
      forecastYear: salesForecastMonthly.forecastYear,
      month: salesForecastMonthly.month,
      forecastDailyAvg: salesForecastMonthly.forecastDailyAvg,
      baselineDailyAvg: salesForecastMonthly.baselineDailyAvg,
      manualDailyAvg: salesForecastMonthly.manualDailyAvg,
      adjustReason: salesForecastMonthly.adjustReason,
      confidenceLevel: salesForecastMonthly.confidenceLevel,
      lifecycle: salesForecastMonthly.lifecycle,
      ownerName: salesForecastMonthly.ownerName,
      source: salesForecastMonthly.source,
      versionId: salesForecastMonthly.versionId,
      updatedAt: salesForecastMonthly.updatedAt,
    })
    .from(salesForecastMonthly)
    .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
    .$dynamic();

  const where = and(...conditions);
  const [rows, countRow] = await Promise.all([
    base
      .where(where)
      .orderBy(skus.code, salesForecastMonthly.forecastYear, salesForecastMonthly.month)
      .limit(pageSize)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(salesForecastMonthly)
      .innerJoin(skus, eq(skus.id, salesForecastMonthly.skuId))
      .where(where),
  ]);

  return c.json({
    items: rows.map(mapForecastRow),
    total: countRow[0]?.count ?? 0,
    page,
    pageSize,
  });
});

salesForecastRoutes.put('/sales-forecasts/:id', requireMenu('data.forecast'), requireForecastWrite, async (c) => {
  const user = await getCurrentUser(c);
  const body = await c.req.json<{
    forecastDailyAvg?: number;
    lifecycle?: string;
    ownerName?: string;
    platform?: string;
    adjustReason?: string | null;
    confidenceLevel?: 'high' | 'medium' | 'low';
    baselineDailyAvg?: number;
    manualDailyAvg?: number | null;
    clearManual?: boolean;
  }>();

  const forecastDailyAvg = parseOptionalPositiveNumber(body.forecastDailyAvg, 'forecastDailyAvg');
  if (forecastDailyAvg.error) return c.json({ message: forecastDailyAvg.error }, 400);
  const baselineDailyAvg = parseOptionalPositiveNumber(body.baselineDailyAvg, 'baselineDailyAvg');
  if (baselineDailyAvg.error) return c.json({ message: baselineDailyAvg.error }, 400);

  let manualPatch: string | null | undefined;
  if (body.clearManual === true || body.manualDailyAvg === null) {
    manualPatch = null;
  } else if (body.manualDailyAvg !== undefined) {
    const manualDailyAvg = parseOptionalPositiveNumber(body.manualDailyAvg, 'manualDailyAvg');
    if (manualDailyAvg.error) return c.json({ message: manualDailyAvg.error }, 400);
    if (manualDailyAvg.value === undefined) {
      return c.json({ message: 'manualDailyAvg must be a finite number' }, 400);
    }
    manualPatch = String(roundDaily(manualDailyAvg.value));
  }

  if (body.confidenceLevel !== undefined && !isOneOf(body.confidenceLevel, CONFIDENCE_LEVELS)) {
    return c.json({ message: 'confidenceLevel must be one of high, medium, low' }, 400);
  }

  const [existing] = await db
    .select()
    .from(salesForecastMonthly)
    .where(eq(salesForecastMonthly.id, c.req.param('id')))
    .limit(1);

  if (!existing) return c.json({ message: 'Forecast row not found' }, 404);
  if (existing.versionId) await assertVersionIsDraft(existing.versionId);

  if (manualPatch !== undefined) {
    const writable = assertCalibrationWritableLeaf({
      platform: existing.platform,
      salesRegion: existing.salesRegion ?? 'ALL',
    });
    if (!writable.ok) {
      return c.json({ message: writable.message }, 400);
    }
  }

  const platformCode = body.platform != null ? await resolveSalesPlatformCode(body.platform) : existing.platform;
  if (body.platform != null && !platformCode) {
    return c.json({ message: `Unknown platform: ${body.platform}` }, 400);
  }

  const patch: Record<string, unknown> = {
    lifecycle: body.lifecycle ?? existing.lifecycle,
    ownerName: body.ownerName ?? existing.ownerName,
    platform: platformCode ?? existing.platform,
    confidenceLevel: body.confidenceLevel ?? existing.confidenceLevel,
    updatedAt: new Date(),
  };

  if (forecastDailyAvg.value !== undefined) {
    patch.forecastDailyAvg = String(roundDaily(forecastDailyAvg.value));
  }
  if (baselineDailyAvg.value !== undefined) {
    patch.baselineDailyAvg = String(roundDaily(baselineDailyAvg.value));
  }
  if (manualPatch !== undefined) {
    patch.manualDailyAvg = manualPatch;
  }
  if (body.adjustReason !== undefined) {
    patch.adjustReason = body.adjustReason;
  }

  const [row] = await db
    .update(salesForecastMonthly)
    .set(patch)
    .where(eq(salesForecastMonthly.id, existing.id))
    .returning();

  await writeAuditLog(c, {
    action: 'sales_forecast.update',
    resourceType: 'sales_forecast_monthly',
    resourceId: existing.id,
    detail: { before: existing, after: row },
    user,
  });

  const [sku] = await db
    .select({ code: skus.code, name: skus.name })
    .from(skus)
    .where(eq(skus.id, row.skuId))
    .limit(1);

  return c.json(
    mapForecastRow({
      ...row,
      skuCode: sku?.code ?? '',
      skuName: sku?.name ?? '',
    }),
  );
});

salesForecastRoutes.get('/sales-forecasts/promo-calendar', requireMenu('data.forecast'), async (c) => {
  const station = c.req.query('station')?.trim();
  const platform = c.req.query('platform')?.trim();
  const conditions = [];
  if (station) conditions.push(eq(forecastPromoCalendar.station, station));
  if (platform) conditions.push(eq(forecastPromoCalendar.platform, platform));
  const where = conditions.length ? and(...conditions) : undefined;
  const rows = await db
    .select()
    .from(forecastPromoCalendar)
    .where(where)
    .orderBy(forecastPromoCalendar.promoYear, forecastPromoCalendar.promoMonth);
  return c.json({
    items: rows.map((r) => ({
      ...r,
      intensity: Number(r.intensity),
    })),
  });
});

salesForecastRoutes.post(
  '/sales-forecasts/promo-calendar',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const body = await c.req.json<{
      station: string;
      platform?: string;
      promoYear: number;
      promoMonth: number;
      intensity?: number;
      label?: string;
    }>();
    if (!body.station?.trim()) return c.json({ message: 'station is required' }, 400);
    if (!Number.isInteger(body.promoYear) || !Number.isInteger(body.promoMonth)) {
      return c.json({ message: 'promoYear and promoMonth are required' }, 400);
    }
    const platform = body.platform?.trim() || 'ALL';
    const intensity = body.intensity ?? 1;
    const [row] = await db
      .insert(forecastPromoCalendar)
      .values({
        station: body.station.trim().toUpperCase(),
        platform,
        promoYear: body.promoYear,
        promoMonth: body.promoMonth,
        intensity: String(intensity),
        label: body.label?.trim() || null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          forecastPromoCalendar.station,
          forecastPromoCalendar.platform,
          forecastPromoCalendar.promoYear,
          forecastPromoCalendar.promoMonth,
        ],
        set: {
          intensity: String(intensity),
          label: body.label?.trim() || null,
          updatedAt: new Date(),
        },
      })
      .returning();
    await writeAuditLog(c, {
      action: 'sales_forecast.promo_calendar_upsert',
      resourceType: 'forecast_promo_calendar',
      resourceId: row.id,
      user,
    });
    return c.json({ item: { ...row, intensity: Number(row.intensity) } });
  },
);


