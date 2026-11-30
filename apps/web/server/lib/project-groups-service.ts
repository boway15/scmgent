import { and, asc, eq, ilike, isNotNull, sql } from 'drizzle-orm';
import {
  db,
  projectGroups,
  projectGroupSourceMaps,
  skus,
  userDataScopes,
} from '@scm/db';
import {
  clearDataScopeCache,
  normalizeCategoryKey,
  PROJECT_GROUP_DIMENSION,
} from './data-scope.js';
import { extractProjectGroupFromCategory } from './sku-category.js';

/**
 * 自动关联用中间段：≥3 段取中间；恰 2 段取末段（如 `事业部/通用配件`）。
 * 与项目组 name 精确匹配。
 */
export function middleSegmentForAutoMap(category: string | null | undefined): string | null {
  const fromPath = extractProjectGroupFromCategory(category);
  if (fromPath) return fromPath;
  const normalized = normalizeCategoryKey(category);
  if (!normalized) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 2) return parts[1] ?? null;
  return null;
}

export type ProjectGroupRow = {
  id: string;
  code: string;
  name: string;
  status: string;
  mergedIntoId: string | null;
  sourceKeyCount: number;
  createdAt: Date;
  updatedAt: Date;
};

function trimRequired(value: string | null | undefined, label: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) throw new Error(`${label}不能为空`);
  return trimmed;
}

const CODE_START = 100;

/** 系统自动生成三位编号，自 100 起递增（100、101…）。 */
export async function allocateNextProjectGroupCode(): Promise<string> {
  const rows = await db.select({ code: projectGroups.code }).from(projectGroups);
  let maxNum = CODE_START - 1;
  for (const row of rows) {
    const code = row.code?.trim() ?? '';
    if (!/^\d{3,}$/.test(code)) continue;
    const n = Number(code);
    if (Number.isFinite(n) && n >= CODE_START && n > maxNum) maxNum = n;
  }
  const next = maxNum + 1;
  if (next > 999) throw new Error('项目组编号已用尽（最大 999）');
  return String(next).padStart(3, '0');
}

export async function listProjectGroups(input?: {
  status?: string | null;
  q?: string | null;
  page?: number;
  pageSize?: number;
}): Promise<{ items: ProjectGroupRow[]; total: number; page: number; pageSize: number }> {
  const conditions = [];
  if (input?.status?.trim()) {
    conditions.push(eq(projectGroups.status, input.status.trim()));
  }
  if (input?.q?.trim()) {
    const pattern = `%${input.q.trim()}%`;
    conditions.push(
      sql`(${ilike(projectGroups.code, pattern)} OR ${ilike(projectGroups.name, pattern)})`,
    );
  }
  const where = conditions.length ? and(...conditions) : undefined;

  const page = Math.max(1, Math.trunc(input?.page ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Math.trunc(input?.pageSize ?? 20) || 20));
  const offset = (page - 1) * pageSize;

  const [totalRow] = await db
    .select({ value: sql<number>`cast(count(*) as int)` })
    .from(projectGroups)
    .where(where);
  const total = totalRow?.value ?? 0;

  const rows = await db
    .select({
      id: projectGroups.id,
      code: projectGroups.code,
      name: projectGroups.name,
      status: projectGroups.status,
      mergedIntoId: projectGroups.mergedIntoId,
      createdAt: projectGroups.createdAt,
      updatedAt: projectGroups.updatedAt,
      sourceKeyCount: sql<number>`cast(count(${projectGroupSourceMaps.id}) as int)`,
    })
    .from(projectGroups)
    .leftJoin(
      projectGroupSourceMaps,
      eq(projectGroupSourceMaps.projectGroupId, projectGroups.id),
    )
    .where(where)
    .groupBy(
      projectGroups.id,
      projectGroups.code,
      projectGroups.name,
      projectGroups.status,
      projectGroups.mergedIntoId,
      projectGroups.createdAt,
      projectGroups.updatedAt,
    )
    .orderBy(asc(projectGroups.code))
    .limit(pageSize)
    .offset(offset);

  return { items: rows, total, page, pageSize };
}

export async function createProjectGroup(input: {
  name: string;
  /** 忽略；编号由系统自 100 起自动分配 */
  code?: string;
}): Promise<ProjectGroupRow> {
  const name = trimRequired(input.name, '项目组名称');
  const code = await allocateNextProjectGroupCode();

  const [created] = await db
    .insert(projectGroups)
    .values({ code, name, status: 'active' })
    .returning();

  clearDataScopeCache();
  return {
    ...created,
    sourceKeyCount: 0,
  };
}

/**
 * 删除项目组：去掉其类目映射（类目回到「未分配」），清理用户数据范围中的该编码，再删组。
 * 若有其他组 merged_into 指向本组，先清空指向。
 */
export async function deleteProjectGroup(id: string): Promise<{ releasedCategories: number }> {
  const [current] = await db
    .select()
    .from(projectGroups)
    .where(eq(projectGroups.id, id))
    .limit(1);
  if (!current) throw new Error('项目组不存在');

  const maps = await db
    .select({ id: projectGroupSourceMaps.id })
    .from(projectGroupSourceMaps)
    .where(eq(projectGroupSourceMaps.projectGroupId, id));
  const releasedCategories = maps.length;

  await db
    .delete(projectGroupSourceMaps)
    .where(eq(projectGroupSourceMaps.projectGroupId, id));

  await db
    .delete(userDataScopes)
    .where(
      and(
        eq(userDataScopes.dimension, PROJECT_GROUP_DIMENSION),
        eq(userDataScopes.value, current.code),
      ),
    );

  await db
    .update(projectGroups)
    .set({ mergedIntoId: null, updatedAt: new Date() })
    .where(eq(projectGroups.mergedIntoId, id));

  await db.delete(projectGroups).where(eq(projectGroups.id, id));

  await resetAffectedDataAfterMappingChange({ syncUnmapped: false });
  return { releasedCategories };
}

export async function updateProjectGroup(
  id: string,
  input: { name?: string; code?: string },
): Promise<ProjectGroupRow> {
  const [current] = await db
    .select()
    .from(projectGroups)
    .where(eq(projectGroups.id, id))
    .limit(1);
  if (!current) throw new Error('项目组不存在');
  if (current.status !== 'active') throw new Error('仅启用中的项目组可编辑');

  const patch: { name?: string; code?: string; updatedAt: Date } = {
    updatedAt: new Date(),
  };
  if (input.name !== undefined) patch.name = trimRequired(input.name, '项目组名称');
  // 编号系统生成后不允许手工改

  const [updated] = await db
    .update(projectGroups)
    .set(patch)
    .where(eq(projectGroups.id, id))
    .returning();

  clearDataScopeCache();
  const [countRow] = await db
    .select({
      sourceKeyCount: sql<number>`cast(count(${projectGroupSourceMaps.id}) as int)`,
    })
    .from(projectGroupSourceMaps)
    .where(eq(projectGroupSourceMaps.projectGroupId, id));
  return {
    ...updated,
    sourceKeyCount: countRow?.sourceKeyCount ?? 0,
  };
}

export async function listSourceMaps(projectGroupId?: string) {
  const conditions = projectGroupId
    ? [eq(projectGroupSourceMaps.projectGroupId, projectGroupId)]
    : [];
  return db
    .select({
      id: projectGroupSourceMaps.id,
      sourceKey: projectGroupSourceMaps.sourceKey,
      projectGroupId: projectGroupSourceMaps.projectGroupId,
      note: projectGroupSourceMaps.note,
      groupCode: projectGroups.code,
      groupName: projectGroups.name,
      groupStatus: projectGroups.status,
    })
    .from(projectGroupSourceMaps)
    .innerJoin(projectGroups, eq(projectGroups.id, projectGroupSourceMaps.projectGroupId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(projectGroupSourceMaps.sourceKey));
}

/** 待映射类目：商品主数据 distinct category，尚未写入映射表（规范化比较）。 */
export async function listUnmappedSourceKeys(limit = 200): Promise<string[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 500);
  const mapped = await db
    .select({ sourceKey: projectGroupSourceMaps.sourceKey })
    .from(projectGroupSourceMaps);
  const mappedSet = new Set(
    mapped.map((m) => normalizeCategoryKey(m.sourceKey)).filter((k): k is string => Boolean(k)),
  );

  const rows = await db
    .selectDistinct({ category: skus.category })
    .from(skus)
    .where(and(isNotNull(skus.category), sql`trim(${skus.category}) <> ''`))
    .orderBy(asc(skus.category))
    .limit(safeLimit * 5);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const key = normalizeCategoryKey(row.category);
    if (!key || mappedSet.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= safeLimit) break;
  }
  return out;
}

/**
 * 抽屉多选候选：未分配 ∪ 本组已挂（不含他组）。支持 q 过滤。
 */
export async function listCategoryOptionsForGroup(
  projectGroupId: string,
  q?: string | null,
  limit = 300,
): Promise<string[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 500);
  const [group] = await db
    .select({ id: projectGroups.id })
    .from(projectGroups)
    .where(eq(projectGroups.id, projectGroupId))
    .limit(1);
  if (!group) throw new Error('项目组不存在');

  const ownMaps = await db
    .select({ sourceKey: projectGroupSourceMaps.sourceKey })
    .from(projectGroupSourceMaps)
    .where(eq(projectGroupSourceMaps.projectGroupId, projectGroupId));
  const ownKeys = ownMaps
    .map((m) => normalizeCategoryKey(m.sourceKey))
    .filter((k): k is string => Boolean(k));

  const unmapped = await listUnmappedSourceKeys(500);
  const merged = [...new Set([...ownKeys, ...unmapped])].sort((a, b) => a.localeCompare(b, 'zh'));

  const needle = q?.trim().toLowerCase() ?? '';
  const filtered = needle
    ? merged.filter((key) => key.toLowerCase().includes(needle))
    : merged;
  return filtered.slice(0, safeLimit);
}

/**
 * 整组替换类目映射。仅允许未分配或已属本组的 key；他组占用则报错。
 * 传空数组 = 清空本组全部映射（类目回未分配）。
 */
export async function replaceSourceMaps(
  projectGroupId: string,
  sourceKeys: string[],
): Promise<{ written: number; removed: number }> {
  const [group] = await db
    .select()
    .from(projectGroups)
    .where(eq(projectGroups.id, projectGroupId))
    .limit(1);
  if (!group) throw new Error('项目组不存在');
  if (group.status !== 'active') throw new Error('只能映射到启用中的项目组');

  const desired = [
    ...new Set(
      sourceKeys
        .map((k) => normalizeCategoryKey(k))
        .filter((k): k is string => Boolean(k)),
    ),
  ];

  const existingAll = await db
    .select({
      id: projectGroupSourceMaps.id,
      sourceKey: projectGroupSourceMaps.sourceKey,
      projectGroupId: projectGroupSourceMaps.projectGroupId,
    })
    .from(projectGroupSourceMaps);

  const byKey = new Map(
    existingAll.map((row) => [normalizeCategoryKey(row.sourceKey) ?? row.sourceKey, row]),
  );

  for (const key of desired) {
    const hit = byKey.get(key);
    if (hit && hit.projectGroupId !== projectGroupId) {
      throw new Error(`类目「${key}」已归属其他项目组，不可改挂`);
    }
  }

  const desiredSet = new Set(desired);
  const ownRows = existingAll.filter((row) => row.projectGroupId === projectGroupId);
  const toRemove = ownRows.filter((row) => {
    const key = normalizeCategoryKey(row.sourceKey) ?? row.sourceKey;
    return !desiredSet.has(key);
  });

  if (toRemove.length) {
    for (const row of toRemove) {
      await db.delete(projectGroupSourceMaps).where(eq(projectGroupSourceMaps.id, row.id));
    }
  }

  let written = 0;
  for (const sourceKey of desired) {
    const hit = byKey.get(sourceKey);
    if (hit && hit.projectGroupId === projectGroupId) {
      written += 1;
      continue;
    }
    if (!hit) {
      await db.insert(projectGroupSourceMaps).values({
        sourceKey,
        projectGroupId,
        note: null,
      });
      written += 1;
    }
  }

  await resetAffectedDataAfterMappingChange({ syncUnmapped: false });
  return { written, removed: toRemove.length };
}

export async function upsertSourceMaps(input: {
  projectGroupId: string;
  sourceKeys: string[];
  note?: string | null;
}): Promise<number> {
  const [group] = await db
    .select()
    .from(projectGroups)
    .where(eq(projectGroups.id, input.projectGroupId))
    .limit(1);
  if (!group) throw new Error('项目组不存在');
  if (group.status !== 'active') throw new Error('只能映射到启用中的项目组');

  const keys = [
    ...new Set(
      input.sourceKeys
        .map((k) => normalizeCategoryKey(k))
        .filter((k): k is string => Boolean(k)),
    ),
  ];
  if (keys.length === 0) return 0;

  let written = 0;
  for (const sourceKey of keys) {
    const [existing] = await db
      .select()
      .from(projectGroupSourceMaps)
      .where(eq(projectGroupSourceMaps.sourceKey, sourceKey))
      .limit(1);
    if (existing) {
      await db
        .update(projectGroupSourceMaps)
        .set({
          projectGroupId: input.projectGroupId,
          note: input.note ?? existing.note,
          updatedAt: new Date(),
        })
        .where(eq(projectGroupSourceMaps.id, existing.id));
    } else {
      await db.insert(projectGroupSourceMaps).values({
        sourceKey,
        projectGroupId: input.projectGroupId,
        note: input.note ?? null,
      });
    }
    written += 1;
  }

  await resetAffectedDataAfterMappingChange({ syncUnmapped: false });
  return written;
}

export async function deleteSourceMap(id: string): Promise<void> {
  await db.delete(projectGroupSourceMaps).where(eq(projectGroupSourceMaps.id, id));
  await resetAffectedDataAfterMappingChange({ syncUnmapped: false });
}

export async function mergeProjectGroup(sourceId: string, targetId: string): Promise<void> {
  if (sourceId === targetId) throw new Error('不能合并到自身');

  const [source, target] = await Promise.all([
    db.select().from(projectGroups).where(eq(projectGroups.id, sourceId)).limit(1).then((r) => r[0]),
    db.select().from(projectGroups).where(eq(projectGroups.id, targetId)).limit(1).then((r) => r[0]),
  ]);
  if (!source || !target) throw new Error('项目组不存在');
  if (source.status !== 'active') throw new Error('源项目组必须为启用状态');
  if (target.status !== 'active') throw new Error('目标项目组必须为启用状态');

  await db
    .update(projectGroupSourceMaps)
    .set({ projectGroupId: targetId, updatedAt: new Date() })
    .where(eq(projectGroupSourceMaps.projectGroupId, sourceId));

  await db
    .update(projectGroups)
    .set({
      status: 'merged',
      mergedIntoId: targetId,
      updatedAt: new Date(),
    })
    .where(eq(projectGroups.id, sourceId));

  const scopeRows = await db
    .select()
    .from(userDataScopes)
    .where(
      and(
        eq(userDataScopes.dimension, PROJECT_GROUP_DIMENSION),
        eq(userDataScopes.value, source.code),
      ),
    );

  for (const row of scopeRows) {
    const [dup] = await db
      .select({ id: userDataScopes.id })
      .from(userDataScopes)
      .where(
        and(
          eq(userDataScopes.userId, row.userId),
          eq(userDataScopes.dimension, PROJECT_GROUP_DIMENSION),
          eq(userDataScopes.value, target.code),
        ),
      )
      .limit(1);
    if (dup) {
      await db.delete(userDataScopes).where(eq(userDataScopes.id, row.id));
    } else {
      await db
        .update(userDataScopes)
        .set({ value: target.code })
        .where(eq(userDataScopes.id, row.id));
    }
  }

  await resetAffectedDataAfterMappingChange({ syncUnmapped: false });
}

export async function searchActiveLogicalProjectGroups(
  query?: string,
  limit = 200,
): Promise<Array<{ code: string; name: string }>> {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const conditions = [eq(projectGroups.status, 'active')];
  if (query?.trim()) {
    const pattern = `%${query.trim()}%`;
    conditions.push(
      sql`(${ilike(projectGroups.code, pattern)} OR ${ilike(projectGroups.name, pattern)})`,
    );
  }
  const rows = await db
    .select({ code: projectGroups.code, name: projectGroups.name })
    .from(projectGroups)
    .where(and(...conditions))
    .orderBy(asc(projectGroups.name))
    .limit(safeLimit);
  return rows;
}

/**
 * 对单个类目：若未映射且中间段能匹配到启用中项目组 name，则自动挂载。
 * @returns true 表示新写入映射
 */
export async function tryAutoMapCategoryByMiddleSegment(
  category: string | null | undefined,
): Promise<boolean> {
  const sourceKey = normalizeCategoryKey(category);
  if (!sourceKey) return false;

  const [existing] = await db
    .select({ id: projectGroupSourceMaps.id })
    .from(projectGroupSourceMaps)
    .where(eq(projectGroupSourceMaps.sourceKey, sourceKey))
    .limit(1);
  if (existing) return false;

  const mid = middleSegmentForAutoMap(sourceKey);
  if (!mid) return false;

  const [group] = await db
    .select({ id: projectGroups.id })
    .from(projectGroups)
    .where(and(eq(projectGroups.status, 'active'), eq(projectGroups.name, mid)))
    .limit(1);
  if (!group) return false;

  await db.insert(projectGroupSourceMaps).values({
    sourceKey,
    projectGroupId: group.id,
    note: 'auto:middle-segment',
  });
  clearDataScopeCache();
  return true;
}

/**
 * 批量：未分配类目按中间段自动挂到同名项目组；挂不上的仍留未分配供人工。
 */
export async function autoMapUnmappedCategoriesByMiddleSegment(): Promise<{
  createdMaps: number;
  unmatchedCount: number;
}> {
  const unmapped = await listUnmappedSourceKeys(500);
  if (unmapped.length === 0) {
    return { createdMaps: 0, unmatchedCount: 0 };
  }

  const activeGroups = await db
    .select({ id: projectGroups.id, name: projectGroups.name })
    .from(projectGroups)
    .where(eq(projectGroups.status, 'active'));
  const byName = new Map(activeGroups.map((g) => [g.name, g.id]));

  let createdMaps = 0;
  let unmatchedCount = 0;
  for (const cat of unmapped) {
    const mid = middleSegmentForAutoMap(cat);
    const groupId = mid ? byName.get(mid) : undefined;
    if (!groupId) {
      unmatchedCount += 1;
      continue;
    }
    const [dup] = await db
      .select({ id: projectGroupSourceMaps.id })
      .from(projectGroupSourceMaps)
      .where(eq(projectGroupSourceMaps.sourceKey, cat))
      .limit(1);
    if (dup) continue;
    await db.insert(projectGroupSourceMaps).values({
      sourceKey: cat,
      projectGroupId: groupId,
      note: 'auto:middle-segment',
    });
    createdMaps += 1;
  }

  if (createdMaps > 0) clearDataScopeCache();
  return { createdMaps, unmatchedCount };
}

/**
 * 刷新：按中间段规则自动关联未分配类目，再返回仍未匹配数量（人工处理）。
 * 不自动新建项目组。
 */
export async function syncIdentityMapsFromSkus(): Promise<{
  createdGroups: number;
  createdMaps: number;
  removedLegacyMaps: number;
  unmappedCount: number;
  unmatchedCount: number;
}> {
  const { createdMaps, unmatchedCount } = await autoMapUnmappedCategoriesByMiddleSegment();
  clearDataScopeCache();
  const unmapped = await listUnmappedSourceKeys(500);
  return {
    createdGroups: 0,
    createdMaps,
    removedLegacyMaps: 0,
    unmappedCount: unmapped.length,
    unmatchedCount,
  };
}

/** 映射/合并后重置影响：清权限缓存，并可选从主数据补齐未映射类目。 */
export async function resetAffectedDataAfterMappingChange(options?: {
  syncUnmapped?: boolean;
}): Promise<{ synced?: Awaited<ReturnType<typeof syncIdentityMapsFromSkus>> }> {
  clearDataScopeCache();
  if (options?.syncUnmapped) {
    return { synced: await syncIdentityMapsFromSkus() };
  }
  return {};
}
