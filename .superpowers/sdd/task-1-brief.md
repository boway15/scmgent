### Task 1: 正式月查找与创建门禁

**Files:**
- Create: `apps/web/server/lib/forecast-formal-month.ts`
- Create: `apps/web/server/lib/forecast-formal-month.test.ts`
- Modify: `apps/web/server/lib/forecast-start-month.ts`（复用 `isForecastStartMonthBacktest` / `formatForecastStartMonth`）

**Interfaces:**
- Consumes: `isForecastStartMonthBacktest(startMonth, now?)`, `formatForecastStartMonth(now?)`
- Produces:
  - `isFormalForecastStartMonth(startMonth: string, now?: Date): boolean`
  - `findActiveFormalVersionByStartMonth(startMonth: string): Promise<VersionRow | null>`（非 archived）
  - `resolveFormalGenerateAction(input: { startMonth: string; now?: Date }): Promise<{ action: 'create' | 'open_draft' | 'require_unpublish'; version?: VersionRow; message?: string }>`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isFormalForecastStartMonth,
  decideFormalGenerateAction,
} from './forecast-formal-month.js';

describe('isFormalForecastStartMonth', () => {
  it('treats current and future start months as formal', () => {
    const now = new Date('2026-12-03T04:00:00.000Z');
    assert.equal(isFormalForecastStartMonth('2026-12', now), true);
    assert.equal(isFormalForecastStartMonth('2026-11', now), false);
  });
});

describe('decideFormalGenerateAction', () => {
  it('creates when none exists', () => {
    assert.deepEqual(
      decideFormalGenerateAction({ startMonth: '2026-12', existing: null }),
      { action: 'create' },
    );
  });

  it('opens existing draft', () => {
    assert.deepEqual(
      decideFormalGenerateAction({
        startMonth: '2026-12',
        existing: { id: 'v1', status: 'draft', startMonth: '2026-12' },
      }),
      { action: 'open_draft', versionId: 'v1' },
    );
  });

  it('requires unpublish when published exists', () => {
    const result = decideFormalGenerateAction({
      startMonth: '2026-12',
      existing: { id: 'v1', status: 'published', startMonth: '2026-12' },
    });
    assert.equal(result.action, 'require_unpublish');
    assert.equal(result.versionId, 'v1');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-formal-month.test.ts`  
Expected: FAIL module/export missing

- [ ] **Step 3: Write minimal implementation**

```ts
import { and, eq, ne } from 'drizzle-orm';
import { db, salesForecastVersions } from '@scm/db';
import { formatForecastStartMonth, isForecastStartMonthBacktest } from './forecast-start-month.js';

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
    return { action: 'create' as const }; // 回测走原新建逻辑，不走正式唯一门禁
  }
  const existing = await findActiveFormalVersionByStartMonth(startMonth);
  return decideFormalGenerateAction({ startMonth, existing });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-formal-month.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-formal-month.ts apps/web/server/lib/forecast-formal-month.test.ts
git commit -m "feat: gate formal forecast to one active version per start month"
```

---

