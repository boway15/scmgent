import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { db, salesForecastVersions } from '@scm/db';
import { isForecastStartMonthBacktest } from './forecast-start-month.js';

export function isFormalForecastStartMonth(startMonth: string, now = new Date()): boolean {
  return !isForecastStartMonthBacktest(startMonth, now);
}

export function decideFormalGenerateAction(input: {
  startMonth: string;
  existing: { id: string; status: string; startMonth: string | null } | null;
}): { action: 'create' | 'open_draft' | 'require_unpublish'; versionId?: string; message?: string } {
  if (!input.existing) return { action: 'create' };
  if (input.existing.status === 'draft') {
    return { action: 'open_draft', versionId: input.existing.id };
  }
  if (input.existing.status === 'published') {
    return {
      action: 'require_unpublish',
      versionId: input.existing.id,
      message: `开始月 ${input.startMonth} 已有已发布正式版，请先撤回后再修改`,
    };
  }
  throw new Error(
    `开始月 ${input.startMonth} 存在状态异常的正式版（status=${input.existing.status}，id=${input.existing.id}），无法继续生成`,
  );
}

export async function findActiveFormalVersionByStartMonth(startMonth: string) {
  const [row] = await db
    .select()
    .from(salesForecastVersions)
    .where(
      and(
        eq(salesForecastVersions.startMonth, startMonth),
        ne(salesForecastVersions.status, 'archived'),
      ),
    )
    .orderBy(
      sql`CASE ${salesForecastVersions.status}
        WHEN 'draft' THEN 0
        WHEN 'published' THEN 1
        ELSE 2
      END`,
      desc(salesForecastVersions.updatedAt),
    )
    .limit(1);
  return row ?? null;
}

export async function resolveFormalGenerateAction(startMonth: string, now = new Date()) {
  if (!isFormalForecastStartMonth(startMonth, now)) {
    return { action: 'create' as const };
  }
  const existing = await findActiveFormalVersionByStartMonth(startMonth);
  return decideFormalGenerateAction({ startMonth, existing });
}

export function assertFormalFullScopeAllowed(input: {
  startMonth: string;
  skuCode?: string | null;
  projectGroups?: string[] | null;
  now?: Date;
}): boolean {
  if (!isFormalForecastStartMonth(input.startMonth, input.now)) return true;
  if (input.skuCode?.trim()) return false;
  if (input.projectGroups?.some((g) => g.trim())) return false;
  return true;
}

/** 新建正式草稿须全量；向已有草稿写入单 SKU（targetVersionId）不受此限 */
export function shouldRejectFormalPartialBaselineGenerate(input: {
  targetVersionId?: string | null;
  startMonth: string;
  skuCode?: string | null;
  projectGroups?: string[] | null;
  now?: Date;
}): boolean {
  if (input.targetVersionId?.trim()) return false;
  return !assertFormalFullScopeAllowed({
    startMonth: input.startMonth,
    skuCode: input.skuCode,
    projectGroups: input.projectGroups,
    now: input.now,
  });
}

/** 正式月开始月不可走 merge-to-published；回测月返回 null（允许沿用原逻辑） */
export function formalMonthMergeToPublishedBlockMessage(
  startMonth: string | null | undefined,
  now = new Date(),
): string | null {
  const month = startMonth?.trim();
  if (!month || !isFormalForecastStartMonth(month, now)) return null;
  return '正式月度草稿请使用撤回后编辑并发布，不支持合入已发布基线';
}