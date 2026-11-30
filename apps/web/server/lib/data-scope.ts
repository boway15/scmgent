import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { Context } from 'hono';
import {
  db,
  projectGroups,
  projectGroupSourceMaps,
  skus,
  userDataScopes,
} from '@scm/db';
import type { AuthUser } from './auth-context.js';
import { getCurrentUserOptional } from './auth-context.js';
import {
  extractProjectGroupFromCategory,
  normalizeCategoryPath,
  resolveProjectGroupFilters,
} from './sku-category.js';

export const PROJECT_GROUP_DIMENSION = 'project_group';

/**
 * 数据范围。
 * - all：不限制
 * - restricted.groups：逻辑项目组 code
 * - restricted.categoryKeys：映射展开后的完整类目路径（规范化为 /）
 * - restricted.projectGroupKeys：由类目派生的中间段，供页面「项目组」筛选取交
 */
export type ProjectGroupScope =
  | { mode: 'all' }
  | {
      mode: 'restricted';
      groups: string[];
      categoryKeys: string[];
      projectGroupKeys: string[];
      /** @deprecated 同 categoryKeys，兼容旧调用 */
      sourceKeys: string[];
    };

const scopeCache = new Map<string, { scope: ProjectGroupScope; at: number }>();
const CACHE_TTL_MS = 60_000;
const MERGE_RESOLVE_MAX_DEPTH = 16;

export function clearDataScopeCache(userId?: string) {
  if (userId) scopeCache.delete(userId);
  else scopeCache.clear();
}

function uniqueTrimmed(values: Array<string | null | undefined> | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values ?? []) {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function normalizeCategoryKey(value: string | null | undefined): string | null {
  const normalized = normalizeCategoryPath(value);
  return normalized || null;
}

/** SQL：将 skus.category 规范为与 categoryKeys 相同的 `/` 分隔。 */
export function skuCategoryNormalizedSql() {
  return sql`replace(trim(coalesce(${skus.category}, '')), '\\', '/')`;
}

/** 将一组逻辑 code 解析到最终 active code（跟随 merged_into）。 */
export async function resolveActiveProjectGroupCodes(codes: string[]): Promise<string[]> {
  const wanted = uniqueTrimmed(codes);
  if (wanted.length === 0) return [];

  const rows = await db
    .select({
      id: projectGroups.id,
      code: projectGroups.code,
      status: projectGroups.status,
      mergedIntoId: projectGroups.mergedIntoId,
    })
    .from(projectGroups);

  const byId = new Map(rows.map((r) => [r.id, r]));
  const byCode = new Map(rows.map((r) => [r.code, r]));

  const resolved = new Set<string>();
  for (const code of wanted) {
    let current = byCode.get(code);
    if (!current) continue;
    const seen = new Set<string>();
    let depth = 0;
    while (
      current &&
      current.status === 'merged' &&
      current.mergedIntoId &&
      depth < MERGE_RESOLVE_MAX_DEPTH
    ) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
      current = byId.get(current.mergedIntoId);
      depth += 1;
    }
    if (current && current.status === 'active') {
      resolved.add(current.code);
    }
  }
  return [...resolved];
}

/** 逻辑 code → 完整类目路径集合。 */
export async function expandLogicalCodesToCategoryKeys(codes: string[]): Promise<string[]> {
  const activeCodes = await resolveActiveProjectGroupCodes(codes);
  if (activeCodes.length === 0) return [];

  const activeRows = await db
    .select({ id: projectGroups.id, code: projectGroups.code })
    .from(projectGroups)
    .where(and(eq(projectGroups.status, 'active'), inArray(projectGroups.code, activeCodes)));

  const activeIds = new Set(activeRows.map((r) => r.id));
  if (activeIds.size === 0) return [];

  const allGroups = await db
    .select({
      id: projectGroups.id,
      status: projectGroups.status,
      mergedIntoId: projectGroups.mergedIntoId,
    })
    .from(projectGroups);
  const byId = new Map(allGroups.map((g) => [g.id, g]));

  function resolvesToActive(groupId: string): boolean {
    let current = byId.get(groupId);
    const seen = new Set<string>();
    let depth = 0;
    while (current && depth < MERGE_RESOLVE_MAX_DEPTH) {
      if (activeIds.has(current.id)) return true;
      if (current.status !== 'merged' || !current.mergedIntoId) return false;
      if (seen.has(current.id)) return false;
      seen.add(current.id);
      current = byId.get(current.mergedIntoId);
      depth += 1;
    }
    return false;
  }

  const mapRows = await db
    .select({
      sourceKey: projectGroupSourceMaps.sourceKey,
      projectGroupId: projectGroupSourceMaps.projectGroupId,
    })
    .from(projectGroupSourceMaps);

  return uniqueTrimmed(
    mapRows
      .filter((m) => resolvesToActive(m.projectGroupId))
      .map((m) => normalizeCategoryKey(m.sourceKey)),
  );
}

/** @deprecated 使用 expandLogicalCodesToCategoryKeys */
export async function expandLogicalCodesToSourceKeys(codes: string[]): Promise<string[]> {
  return expandLogicalCodesToCategoryKeys(codes);
}

function buildRestrictedScope(
  activeCodes: string[],
  categoryKeys: string[],
): Extract<ProjectGroupScope, { mode: 'restricted' }> {
  const projectGroupKeys = uniqueTrimmed(
    categoryKeys.map((cat) => extractProjectGroupFromCategory(cat)),
  );
  return {
    mode: 'restricted',
    groups: activeCodes,
    categoryKeys,
    projectGroupKeys,
    sourceKeys: categoryKeys,
  };
}

/** 空配置 / super_admin → all；否则返回逻辑 code + 展开类目。 */
export async function getUserProjectGroupScope(
  user: AuthUser | null | undefined,
): Promise<ProjectGroupScope> {
  if (!user) return { mode: 'all' };
  if (user.role.code === 'super_admin') return { mode: 'all' };

  const cached = scopeCache.get(user.id);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.scope;
  }

  const rows = await db
    .select({ value: userDataScopes.value })
    .from(userDataScopes)
    .where(
      and(
        eq(userDataScopes.userId, user.id),
        eq(userDataScopes.dimension, PROJECT_GROUP_DIMENSION),
      ),
    );

  const codes = uniqueTrimmed(rows.map((r) => r.value));
  let scope: ProjectGroupScope;
  if (codes.length === 0) {
    scope = { mode: 'all' };
  } else {
    const activeCodes = await resolveActiveProjectGroupCodes(codes);
    const categoryKeys = await expandLogicalCodesToCategoryKeys(activeCodes);
    scope = buildRestrictedScope(activeCodes, categoryKeys);
  }

  scopeCache.set(user.id, { scope, at: Date.now() });
  return scope;
}

export async function resolveRequestProjectGroupScope(c: Context): Promise<ProjectGroupScope> {
  const user = (c.get('user') as AuthUser | undefined) ?? (await getCurrentUserOptional(c));
  return getUserProjectGroupScope(user);
}

/**
 * 将页面请求的「项目组」筛选（中间段）与用户数据范围取交集。
 * restricted 时用 projectGroupKeys（由可见类目派生）。
 */
export function applyProjectGroupFilter(
  requested: Array<string | null | undefined> | string | null | undefined,
  scope: ProjectGroupScope,
): string[] {
  const requestedList = Array.isArray(requested)
    ? resolveProjectGroupFilters({ projectGroups: requested })
    : resolveProjectGroupFilters({ projectGroup: requested });

  if (scope.mode === 'all') return requestedList;

  const allowed = new Set(scope.projectGroupKeys);
  if (requestedList.length === 0) return [...scope.projectGroupKeys];
  return requestedList.filter((g) => allowed.has(g));
}

/** 行级权限：按完整类目路径过滤。 */
export function skuProjectGroupCondition(scope: ProjectGroupScope): SQL | undefined {
  if (scope.mode === 'all') return undefined;
  if (scope.categoryKeys.length === 0) return sql`false`;
  return sql`${skuCategoryNormalizedSql()} IN (${sql.join(
    scope.categoryKeys.map((key) => sql`${key}`),
    sql`, `,
  )})`;
}

function assertSqlAlias(alias: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error(`invalid sku alias: ${alias}`);
  }
}

/** 原始 SQL 别名上的规范化类目表达式。表被写成 `s` 时不能再引用 `skus.category`。 */
function skuCategoryExprOnAlias(alias: string): SQL {
  assertSqlAlias(alias);
  return sql`replace(trim(coalesce(${sql.raw(alias)}.category, '')), '\\', '/')`;
}

/**
 * 原始 SQL 里 skus 使用别名时的行级权限片段（含前导 AND）。
 * all / 未传 scope 返回空片段；restricted 且无可见类目时为 AND false。
 */
export function skuProjectGroupScopeClause(
  scope: ProjectGroupScope | undefined,
  alias: string,
): SQL {
  if (!scope || scope.mode === 'all') return sql``;
  if (scope.categoryKeys.length === 0) return sql`AND false`;
  return sql`AND ${skuCategoryExprOnAlias(alias)} IN (${sql.join(
    scope.categoryKeys.map((key) => sql`${key}`),
    sql`, `,
  )})`;
}

/** 页面类目筛选，打在原始 SQL 别名上。空数组勿调用。 */
export function skuCategoryKeysOnAlias(categoryKeys: string[], alias: string): SQL {
  return sql`${skuCategoryExprOnAlias(alias)} IN (${sql.join(
    categoryKeys.map((key) => sql`${key}`),
    sql`, `,
  )})`;
}

/** 内存行按 skuId 批量落到类目权限内。restricted 且无可见类目时直接为空。 */
export async function filterRowsByProjectGroupScope<T extends { skuId: string }>(
  rows: T[],
  scope: ProjectGroupScope,
): Promise<T[]> {
  if (scope.mode === 'all') return rows;
  if (scope.categoryKeys.length === 0) return [];
  const skuIds = [...new Set(rows.map((row) => row.skuId))];
  if (!skuIds.length) return [];
  const allowed = new Set(
    (
      await db
        .select({ id: skus.id })
        .from(skus)
        .where(and(inArray(skus.id, skuIds), skuProjectGroupCondition(scope)!))
    ).map((row) => row.id),
  );
  return rows.filter((row) => allowed.has(row.skuId));
}

export type LogicalProjectGroupCategoryFilter = {
  /** 最终用于 SQL/内存过滤的完整类目（已与权限取交） */
  categoryKeys: string[];
  /** 有显式筛选且交集为空，或 restricted 且无权类目 */
  empty: boolean;
};

export function intersectCategoryKeysWithScope(
  requestedCategoryKeys: string[],
  scope: ProjectGroupScope,
): string[] {
  const normalized = uniqueTrimmed(
    requestedCategoryKeys.map((k) => normalizeCategoryKey(k) ?? '').filter(Boolean),
  );
  if (scope.mode === 'all') return normalized;
  const allowed = new Set(scope.categoryKeys);
  return normalized.filter((k) => allowed.has(k));
}

/** 无 logicalCodes / 空数组：不额外收窄（仅由调用方挂 skuProjectGroupCondition(scope)）。有 codes：展开并与 scope 取交。 */
export async function resolveLogicalProjectGroupCategoryFilter(input: {
  scope: ProjectGroupScope;
  logicalCodes?: string[] | null;
}): Promise<LogicalProjectGroupCategoryFilter> {
  const codes = uniqueTrimmed(input.logicalCodes ?? []);
  if (codes.length === 0) {
    return { categoryKeys: [], empty: false };
  }
  const expanded = await expandLogicalCodesToCategoryKeys(codes);
  const categoryKeys = intersectCategoryKeysWithScope(expanded, input.scope);
  return { categoryKeys, empty: categoryKeys.length === 0 };
}

/** 下拉：active 逻辑组列表按用户 scope 裁剪（mode=all 原样返回）。 */
export function filterLogicalProjectGroupOptions<T extends { code: string }>(
  options: T[],
  scope: ProjectGroupScope,
): T[] {
  if (scope.mode === 'all') return options;
  const allowed = new Set(scope.groups);
  return options.filter((o) => allowed.has(o.code));
}

/** SQL 片段：完整类目 IN (...)。空数组勿调用。 */
export function skuCategoryKeysInCondition(categoryKeys: string[]): SQL {
  return sql`${skuCategoryNormalizedSql()} IN (${sql.join(
    categoryKeys.map((key) => sql`${key}`),
    sql`, `,
  )})`;
}

/**
 * 页面项目组筛选 + 数据范围。
 * groups 仍为中间段（供 inArray(skus.projectGroup)）；权限另用 skuProjectGroupCondition。
 */
export function resolveScopedProjectGroups(input: {
  scope: ProjectGroupScope;
  projectGroup?: string | null;
  projectGroups?: Array<string | null | undefined> | null;
}): { groups: string[]; empty: boolean; condition: SQL | undefined } {
  const groups = applyProjectGroupFilter(
    input.projectGroups?.length ? input.projectGroups : input.projectGroup,
    input.scope,
  );

  if (input.scope.mode === 'restricted') {
    if (input.scope.categoryKeys.length === 0 || groups.length === 0) {
      // 受限且无可见类目，或筛选交集为空
      if (input.scope.categoryKeys.length === 0) {
        return { groups: [], empty: true, condition: sql`false` };
      }
      if (groups.length === 0 && (input.projectGroups?.length || input.projectGroup)) {
        return { groups: [], empty: true, condition: sql`false` };
      }
    }
  }

  if (input.scope.mode === 'restricted' && groups.length === 0) {
    // 无显式筛选：用类目权限条件，不额外加 project_group IN
    return {
      groups: input.scope.projectGroupKeys,
      empty: input.scope.categoryKeys.length === 0,
      condition: skuProjectGroupCondition(input.scope),
    };
  }

  if (groups.length === 0) {
    return { groups: [], empty: false, condition: undefined };
  }

  if (input.scope.mode === 'restricted') {
    return {
      groups,
      empty: false,
      condition: and(skuProjectGroupCondition(input.scope), inArray(skus.projectGroup, groups)),
    };
  }

  return { groups, empty: false, condition: inArray(skus.projectGroup, groups) };
}

/** 内存过滤：完整类目是否在范围内。 */
export function skuCategoryInProjectGroupScope(
  skuCategory: string | null | undefined,
  scope: ProjectGroupScope,
): boolean {
  if (scope.mode === 'all') return true;
  const key = normalizeCategoryKey(skuCategory);
  if (!key) return false;
  return scope.categoryKeys.includes(key);
}

/**
 * 兼容旧名：入参应为完整类目；若传入中间段则按 projectGroupKeys 判断（规则试算等）。
 */
export function skuInProjectGroupScope(
  skuCategoryOrProjectGroup: string | null | undefined,
  scope: ProjectGroupScope,
): boolean {
  if (scope.mode === 'all') return true;
  const value = skuCategoryOrProjectGroup?.trim();
  if (!value) return false;
  const asCategory = normalizeCategoryKey(value);
  if (asCategory && scope.categoryKeys.includes(asCategory)) return true;
  return scope.projectGroupKeys.includes(value);
}

/** 按 skuId 校验是否在数据范围内（读类目）。 */
export async function isSkuIdInProjectGroupScope(
  skuId: string | null | undefined,
  scope: ProjectGroupScope,
): Promise<boolean> {
  if (scope.mode === 'all') return true;
  if (!skuId) return false;
  const [row] = await db
    .select({ category: skus.category })
    .from(skus)
    .where(eq(skus.id, skuId))
    .limit(1);
  return skuCategoryInProjectGroupScope(row?.category, scope);
}

/** 逻辑项目组类目交集（URL 多选）是否包含该 SKU 类目。 */
export function skuCategoryMatchesCategoryKeys(
  skuCategory: string | null | undefined,
  categoryKeys: string[] | undefined,
): boolean {
  if (!categoryKeys?.length) return true;
  const key = normalizeCategoryKey(skuCategory);
  return Boolean(key && categoryKeys.includes(key));
}

/** 数据范围 + 可选逻辑项目组类目筛选。 */
export async function isSkuIdInProjectGroupCategoryFilter(
  skuId: string,
  scope: ProjectGroupScope,
  categoryKeys: string[] | undefined,
): Promise<boolean> {
  if (!(await isSkuIdInProjectGroupScope(skuId, scope))) return false;
  if (!categoryKeys?.length) return true;
  const [row] = await db
    .select({ category: skus.category })
    .from(skus)
    .where(eq(skus.id, skuId))
    .limit(1);
  return skuCategoryMatchesCategoryKeys(row?.category, categoryKeys);
}

/** 过滤项目组候选下拉（中间段）。 */
export function filterProjectGroupOptions(
  options: string[],
  scope: ProjectGroupScope,
): string[] {
  if (scope.mode === 'all') return options;
  const allowed = new Set(scope.projectGroupKeys);
  return options.filter((g) => allowed.has(g));
}

export async function listUserProjectGroupScopes(userId: string): Promise<string[]> {
  const rows = await db
    .select({ value: userDataScopes.value })
    .from(userDataScopes)
    .where(
      and(
        eq(userDataScopes.userId, userId),
        eq(userDataScopes.dimension, PROJECT_GROUP_DIMENSION),
      ),
    );
  return uniqueTrimmed(rows.map((r) => r.value)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/** 全量替换项目组范围（逻辑 code）；空数组表示全部（删除所有行）。 */
export async function replaceUserProjectGroupScopes(
  userId: string,
  projectGroupsInput: string[],
): Promise<string[]> {
  const next = uniqueTrimmed(projectGroupsInput);

  if (next.length > 0) {
    const existing = await db
      .select({ code: projectGroups.code })
      .from(projectGroups)
      .where(and(eq(projectGroups.status, 'active'), inArray(projectGroups.code, next)));
    const valid = new Set(existing.map((r) => r.code));
    const invalid = next.filter((c) => !valid.has(c));
    if (invalid.length > 0) {
      throw new Error(`无效或未启用的逻辑项目组: ${invalid.join(', ')}`);
    }
  }

  await db
    .delete(userDataScopes)
    .where(
      and(
        eq(userDataScopes.userId, userId),
        eq(userDataScopes.dimension, PROJECT_GROUP_DIMENSION),
      ),
    );

  if (next.length > 0) {
    await db.insert(userDataScopes).values(
      next.map((value) => ({
        userId,
        dimension: PROJECT_GROUP_DIMENSION,
        value,
      })),
    );
  }

  clearDataScopeCache(userId);
  return next.sort((a, b) => a.localeCompare(b, 'zh-CN'));
}
