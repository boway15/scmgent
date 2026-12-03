import { and, eq, ne } from 'drizzle-orm';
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
  return { action: 'create' };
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