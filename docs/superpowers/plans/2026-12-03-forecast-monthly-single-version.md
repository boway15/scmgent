# 销量预测每月一版正式全量 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 正式月度预测按 `start_month` 只维护一版全量草稿/发布；重新全量预测只更新系统值并保留校准；发布前可整版或按筛选批量清校准；已发布可撤回再改。

**Architecture:** 在现有 `sales_forecast_versions` / `sales_forecast_monthly` 上就地演进。应用层保证「正式月唯一」；重算关闭整版 purge，改为 upsert 系统列 + 落选清理；撤回发布把 `published → draft`；补货读取优先取当月正式 published，旧拼图兜底。

**Tech Stack:** TypeScript、Hono、Drizzle、React、TanStack Query、node:test（`pnpm --filter @scm/web exec tsx --test <file>`，cwd=`apps/web`）

## Global Constraints

- 正式月：`start_month >=` 上海业务日当月；每个 `start_month` 最多 1 个非 `archived` 正式版。
- 正式生成范围：全平台 · 全量 SKU（`exclude_accessories` 沿用版本字段）；正式入口不再走「部分 SKU 合入已发布」。
- 回测：`start_month` 早于当月可多份；禁止发布 / 合入补货；不占正式月名额。
- 重算：只改系统列，不改 `manual_daily_avg` / `adjust_reason`；有校准且落选 → 保留行且系统值置 `0`；无校准且落选 → 删除。
- 清校准：仅草稿；整版或缺省筛选 = 全部分平台叶子；可按项目组/平台/区域/SKU/绝对月/分层筛。
- 本期不加 DB 部分唯一索引；应用层强校验即可。
- 不改 V4.1 算法公式；不改周需求计划校准模型。

## 文件职责

| 文件 | 职责 |
|------|------|
| `apps/web/server/lib/forecast-formal-month.ts` | 正式月判定、按开始月查找、打开/创建草稿门禁 |
| `apps/web/server/lib/forecast-formal-month.test.ts` | 正式月唯一与回测豁免单测 |
| `apps/web/server/lib/forecast-version.ts` | `unpublishForecastVersion`；`publishForecastVersion` 发布前归档同月其他 published |
| `apps/web/server/lib/forecast-version-lifecycle.test.ts` | 发布/撤回纯逻辑与状态断言（可 mock 少依赖时用集成友好拆分） |
| `apps/web/server/lib/forecast-collaboration.ts` | 重算跳过 purge；落选清理；重算摘要计数 |
| `apps/web/server/lib/forecast-regen-preserve.test.ts` | 落选保留/删除与 upsert 不碰校准的纯函数测 |
| `apps/web/server/lib/forecast-calibration-import.ts` | `clearForecastVersionCalibrations` 增加筛选条件 |
| `apps/web/server/lib/forecast-calibration-import.test.ts` | 筛选 where 构造与 preview 计数 |
| `apps/web/server/lib/forecast-published-resolve.ts` | 优先正式月 published 整版，再拼图兜底 |
| `apps/web/server/lib/forecast-published-resolve.test.ts` | 优先路径单测 |
| `apps/web/server/routes/sales-forecast.ts` | generate / unpublish / regen / clear 入参 |
| `apps/web/src/lib/api.ts` | 前端 API 封装 |
| `apps/web/src/pages/SalesForecastListPage.tsx` | 正式生成文案与打开已有草稿 |
| `apps/web/src/pages/SalesForecastVersionDetailPage.tsx` | 撤回、重算、去掉合入、清校准入口 |
| `apps/web/src/components/ForecastHorizonPanel.tsx` / `ForecastCalibrationImportDialog.tsx` | 主工具栏清校准（可抽筛选参数） |
| `apps/web/src/pages/HelpCenterPage.tsx` / `apps/web/src/lib/forecast-methodology.ts` | 文案同步 |

---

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

### Task 2: 发布归档同月碎片 + 撤回发布

**Files:**
- Modify: `apps/web/server/lib/forecast-version.ts`
- Create: `apps/web/server/lib/forecast-version-unpublish.test.ts`（纯函数抽出可测部分）
- Modify: `apps/web/server/routes/sales-forecast.ts`（`POST /sales-forecast-versions/:id/unpublish`）

**Interfaces:**
- Consumes: `assertForecastVersionEligibleForReplenishment`, `isFormalForecastStartMonth`
- Produces:
  - `unpublishForecastVersion(versionId: string, userId: string)`
  - `publishForecastVersion` 在设 published 前调用 `archiveOtherPublishedForStartMonth(startMonth, exceptId)`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildUnpublishPatch, assertCanUnpublish } from './forecast-version.js';

describe('unpublish helpers', () => {
  it('clears publish metadata', () => {
    const patch = buildUnpublishPatch(new Date('2026-12-03T00:00:00.000Z'));
    assert.equal(patch.status, 'draft');
    assert.equal(patch.publishedAt, null);
    assert.equal(patch.publishedBy, null);
  });

  it('rejects backtest versions', () => {
    assert.throws(
      () =>
        assertCanUnpublish({
          status: 'published',
          startMonth: '2026-11',
          now: new Date('2026-12-03T00:00:00.000Z'),
        }),
      /正式/,
    );
  });

  it('rejects non-published', () => {
    assert.throws(
      () =>
        assertCanUnpublish({
          status: 'draft',
          startMonth: '2026-12',
          now: new Date('2026-12-03T00:00:00.000Z'),
        }),
      /已发布/,
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-version-unpublish.test.ts`  
Expected: FAIL missing exports

- [ ] **Step 3: Implement helpers + unpublish + publish archive peers**

在 `forecast-version.ts`：

```ts
export function buildUnpublishPatch(now = new Date()) {
  return {
    status: 'draft' as const,
    publishedAt: null,
    publishedBy: null,
    updatedAt: now,
  };
}

export function assertCanUnpublish(input: {
  status: string;
  startMonth: string | null | undefined;
  now?: Date;
}) {
  if (input.status !== 'published') {
    throw Object.assign(new Error('仅已发布正式版可撤回为草稿'), { status: 400 as const });
  }
  const month = input.startMonth?.trim();
  if (!month || isForecastStartMonthBacktest(month, input.now)) {
    throw Object.assign(new Error('仅正式月度版可撤回发布'), { status: 400 as const });
  }
}

export async function archiveOtherPublishedForStartMonth(
  startMonth: string,
  exceptVersionId: string,
) {
  await db
    .update(salesForecastVersions)
    .set({ status: 'archived', updatedAt: new Date() })
    .where(
      and(
        eq(salesForecastVersions.startMonth, startMonth),
        eq(salesForecastVersions.status, 'published'),
        ne(salesForecastVersions.id, exceptVersionId),
      ),
    );
}

export async function unpublishForecastVersion(versionId: string, _userId: string) {
  const [version] = await db
    .select()
    .from(salesForecastVersions)
    .where(eq(salesForecastVersions.id, versionId))
    .limit(1);
  if (!version) throw Object.assign(new Error('Forecast version not found'), { status: 404 as const });
  assertCanUnpublish({ status: version.status, startMonth: version.startMonth });
  const [row] = await db
    .update(salesForecastVersions)
    .set(buildUnpublishPatch())
    .where(eq(salesForecastVersions.id, versionId))
    .returning();
  invalidateForecastDownstreamCaches();
  return row;
}
```

在 `publishForecastVersion` 成功更新前：若 `version.startMonth` 存在，先 `await archiveOtherPublishedForStartMonth(version.startMonth, versionId)`。

Route：

```ts
salesForecastRoutes.post(
  '/sales-forecast-versions/:id/unpublish',
  requireMenu('data.forecast'),
  requireForecastWrite,
  async (c) => {
    const user = await getCurrentUser(c);
    const row = await unpublishForecastVersion(c.req.param('id'), user.id);
    await writeAuditLog(c, {
      action: 'sales_forecast.unpublish',
      resourceType: 'sales_forecast_version',
      resourceId: row.id,
      user,
    });
    return c.json(row);
  },
);
```

- [ ] **Step 4: Run tests**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/forecast-version-unpublish.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/server/lib/forecast-version.ts apps/web/server/lib/forecast-version-unpublish.test.ts apps/web/server/routes/sales-forecast.ts
git commit -m "feat: unpublish formal forecast and archive same-month published peers"
```

---

### Task 3: 生成 API 走正式月打开/创建；禁止正式部分 SKU 路径

**Files:**
- Modify: `apps/web/server/routes/sales-forecast.ts`（baseline generate handler ~490–570）
- Modify: `apps/web/src/lib/api.ts`
- Modify: `apps/web/src/pages/SalesForecastListPage.tsx`

**Interfaces:**
- Consumes: `resolveFormalGenerateAction`
- Produces: generate 响应可带 `{ action: 'open_existing', version }` 且不启动任务；正式月若带 `skuCode`/`projectGroups` → 400

- [ ] **Step 1: Write failing route-level expectation as unit around decision wiring**

在 `forecast-formal-month.test.ts` 追加：

```ts
it('formal month rejects partial sku scope at policy layer', () => {
  assert.equal(
    assertFormalFullScopeAllowed({ startMonth: '2026-12', skuCode: 'DJ1', now: new Date('2026-12-03T00:00:00Z') }),
    false,
  );
  assert.equal(
    assertFormalFullScopeAllowed({ startMonth: '2026-12', projectGroups: ['G1'], now: new Date('2026-12-03T00:00:00Z') }),
    false,
  );
  assert.equal(
    assertFormalFullScopeAllowed({ startMonth: '2026-12', now: new Date('2026-12-03T00:00:00Z') }),
    true,
  );
});
```

实现：

```ts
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
```

- [ ] **Step 2: Run test — fail then implement helper — pass**

- [ ] **Step 3: Wire generate handler**

伪代码顺序：

```ts
const startMonth = effectiveStartMonth;
if (!assertFormalFullScopeAllowed({ startMonth, skuCode, projectGroups })) {
  return c.json({ message: '正式月度预测仅支持全平台全量商品；部分 SKU/项目组请用回测月或后续实验入口' }, 400);
}
if (isFormalForecastStartMonth(startMonth)) {
  const decision = await resolveFormalGenerateAction(startMonth);
  if (decision.action === 'open_draft') {
    const version = await getForecastVersionById(decision.versionId!);
    return c.json({ async: false, action: 'open_existing', version });
  }
  if (decision.action === 'require_unpublish') {
    return c.json({ message: decision.message, versionId: decision.versionId }, 409);
  }
  // create: forceNewVersion=true, existingVersionId=undefined, 不传 sku/project
}
```

列表页：若响应 `action === 'open_existing'`，导航到 `/data/forecast/${version.id}`；409 时提示先撤回。

去掉 / 隐藏列表页对正式月的 SKU、项目组输入（回测月仍可保留过滤以便实验；若 UI 简化成本高，至少正式月提交时前端禁用并提示）。

- [ ] **Step 4: Commit**

```bash
git add apps/web/server/lib/forecast-formal-month.ts apps/web/server/lib/forecast-formal-month.test.ts apps/web/server/routes/sales-forecast.ts apps/web/src/lib/api.ts apps/web/src/pages/SalesForecastListPage.tsx
git commit -m "feat: open existing formal draft instead of creating duplicates"
```

---

### Task 4: 详情页撤回 + 下线合入入口

**Files:**
- Modify: `apps/web/src/pages/SalesForecastVersionDetailPage.tsx`
- Modify: `apps/web/src/lib/api.ts`（`unpublishSalesForecastVersion`）
- Modify: `apps/web/src/pages/HelpCenterPage.tsx`（去掉合入主路径说明）

- [ ] **Step 1: Add API client**

```ts
unpublishSalesForecastVersion: (id: string) =>
  request(`/api/sales-forecast-versions/${id}/unpublish`, { method: 'POST', body: '{}' }),
```

- [ ] **Step 2: UI**

- 已发布正式版显示「撤回为草稿」按钮；确认文案：`撤回后补货将不再使用本版，确认？`
- 删除 / 隐藏「合入当前生效预测」及 `mergeToPublished` 主按钮；护栏分支里的 merge 同步去掉。
- 回测草稿保持「不可发布」提示，并注明「不占用正式月名额」。

- [ ] **Step 3: Manual check list in commit message / QA note** — 无前端单测框架则用手工：草稿有发布、已发布有撤回、回测无撤回。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/pages/SalesForecastVersionDetailPage.tsx apps/web/src/lib/api.ts apps/web/src/pages/HelpCenterPage.tsx
git commit -m "feat: add forecast unpublish and remove merge-into-published entry"
```

---

### Task 5: 重算保校准 — 落选清理纯函数 + 跳过 purge

**Files:**
- Create: `apps/web/server/lib/forecast-regen-preserve.ts`
- Create: `apps/web/server/lib/forecast-regen-preserve.test.ts`
- Modify: `apps/web/server/lib/forecast-collaboration.ts`

**Interfaces:**
- Produces:
  - `classifyRegenStaleRow(row: { hasManual: boolean }): 'keep_zero_system' | 'delete'`
  - `buildSystemOnlyForecastUpdate(values)` — 断言 keys 不含 manual/adjustReason
  - `generateBaseline...` 增加 `preserveCalibrations?: boolean`（正式草稿重算默认 true）

- [ ] **Step 1: Failing tests**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyRegenStaleRow,
  SYSTEM_FORECAST_UPDATE_KEYS,
} from './forecast-regen-preserve.js';

describe('classifyRegenStaleRow', () => {
  it('keeps calibrated rows', () => {
    assert.equal(classifyRegenStaleRow({ hasManual: true }), 'keep_zero_system');
  });
  it('deletes uncalibrated stale rows', () => {
    assert.equal(classifyRegenStaleRow({ hasManual: false }), 'delete');
  });
});

describe('SYSTEM_FORECAST_UPDATE_KEYS', () => {
  it('never includes calibration fields', () => {
    assert.equal(SYSTEM_FORECAST_UPDATE_KEYS.includes('manualDailyAvg'), false);
    assert.equal(SYSTEM_FORECAST_UPDATE_KEYS.includes('adjustReason'), false);
  });
});
```

- [ ] **Step 2: Implement**

```ts
export type RegenStaleAction = 'keep_zero_system' | 'delete';

export function classifyRegenStaleRow(input: { hasManual: boolean }): RegenStaleAction {
  return input.hasManual ? 'keep_zero_system' : 'delete';
}

export const SYSTEM_FORECAST_UPDATE_KEYS = [
  'forecastDailyAvg',
  'baselineDailyAvg',
  'lifecycle',
  'confidenceLevel',
  'horizonFactors',
  'forecastProfileClass',
  'profileSegment',
  'horizonBand',
  'continuity12m',
  'cv12m',
  'forecastDailyP10',
  'forecastDailyP90',
  'forecastModel',
  'source',
  'updatedAt',
] as const;
```

- [ ] **Step 3: Collaboration changes**

1. `upsertForecastMonthlyRow` 已只 set 系统列 — 保持；加注释引用 `SYSTEM_FORECAST_UPDATE_KEYS`。
2. 当 `input.preserveCalibrations === true`（或 `existingVersionId` 且全量正式重算）：
   - **跳过** `purgeForecastVersionScope` / `purgeSkuForecastScopeForVersion`。
   - 生成过程收集 `touchedKeys: Set<string>`（`skuId::region::platform::year-month`）。
   - 结束后扫描版本内叶子行：不在 touched 且 `classify === delete` → DELETE；`keep_zero_system` → UPDATE `forecast_daily_avg='0'`（及 baseline 等系统列置 0），**保留 manual**。
3. 返回摘要字段：

```ts
regenSummary?: {
  updated: number;
  inserted: number;
  keptCalibratedStale: number;
  deletedStale: number;
  largeCalibrationGapSamples: number; // |sys-manual|/manual >= 0.5 且 manual>0
}
```

4. SI reshape 路径确认不写 `manual_daily_avg`（若有写入则改为系统列 only）。

- [ ] **Step 4: Run tests + Commit**

```bash
git add apps/web/server/lib/forecast-regen-preserve.ts apps/web/server/lib/forecast-regen-preserve.test.ts apps/web/server/lib/forecast-collaboration.ts
git commit -m "feat: regenerate forecast system values without clearing calibrations"
```

---

### Task 6: 「重新全量预测」API + 详情按钮

**Files:**
- Modify: `apps/web/server/routes/sales-forecast.ts`
- Modify: `apps/web/server/lib/forecast-baseline-task.ts`（透传 `preserveCalibrations` / `existingVersionId`）
- Modify: `apps/web/src/lib/api.ts`
- Modify: `apps/web/src/pages/SalesForecastVersionDetailPage.tsx`

- [ ] **Step 1: Route `POST /sales-forecast-versions/:id/regenerate`**

校验：version 存在、`status==='draft'`、正式月（回测可另议：允许同草稿重算也 preserve）、非 pipeline busy。

```ts
const taskInput = {
  existingVersionId: version.id,
  forceNewVersion: false,
  preserveCalibrations: true,
  monthCount: /* 从现有行或默认地平线 */,
  startMonth: version.startMonth,
  excludeAccessories: version.excludeAccessories,
  createdBy: user.id,
  versionName: version.versionName,
};
```

审计 `sales_forecast.generate_baseline` detail 含 `mode: 'regen'`。

- [ ] **Step 2: UI「重新全量预测」**

仅草稿显示；确认文案：`将按最新销量重算系统预测，保留已有校准值。确定？`  
成功后 toast/摘要展示 `regenSummary`。

- [ ] **Step 3: Commit**

```bash
git add apps/web/server/routes/sales-forecast.ts apps/web/server/lib/forecast-baseline-task.ts apps/web/src/lib/api.ts apps/web/src/pages/SalesForecastVersionDetailPage.tsx
git commit -m "feat: add regenerate-full forecast action on draft versions"
```

---

### Task 7: 按筛选批量清校准

**Files:**
- Modify: `apps/web/server/lib/forecast-calibration-import.ts`
- Modify: `apps/web/server/lib/forecast-calibration-import.test.ts`
- Modify: `apps/web/server/routes/sales-forecast.ts`

**Interfaces:**
- Extends `clearForecastVersionCalibrations(input: { versionId; commit; filters?: CalibrationClearFilters })`
- `CalibrationClearFilters = { skuCode?; platforms?; salesRegions?; projectGroups?; profileSegment?; monthLabels? }`

- [ ] **Step 1: Failing test for filter predicate**

```ts
it('builds AND filters for platform and month', () => {
  const where = buildCalibrationClearConditions('v1', {
    platforms: ['AMAZON'],
    monthLabels: ['2026-12'],
  });
  // 用 sql 字符串或导出的 normalizeFilters 断言
  assert.deepEqual(normalizeCalibrationClearFilters({ platforms: ['amazon'], monthLabels: ['2026-12'] }), {
    platforms: ['AMAZON'],
    monthLabels: ['2026-12'],
  });
});
```

- [ ] **Step 2: Implement filter where**

在原 `calibrationClearWhere` 上追加：

- `platforms` → `inArray(platform, ...)` 且仍 `ne(platform,'ALL')`
- `salesRegions` → `inArray(salesRegion, ...)`
- `monthLabels` → `(year,month) in ...`
- `skuCode` → join skus + ilike/eq code
- `projectGroups` → join skus + project_group 过滤（复用现有 project group filter helper）
- `profileSegment` → `eq(profileSegment, ...)`

preview/commit 共用 where；审计 detail 写入 `filters` 与 `cleared`。

- [ ] **Step 3: Route body 解析 filters JSON**

- [ ] **Step 4: Commit**

```bash
git add apps/web/server/lib/forecast-calibration-import.ts apps/web/server/lib/forecast-calibration-import.test.ts apps/web/server/routes/sales-forecast.ts
git commit -m "feat: support filtered forecast calibration clear"
```

---

### Task 8: 主工具栏清除校准 UI

**Files:**
- Modify: `apps/web/src/components/ForecastHorizonPanel.tsx`（或详情页工具条）
- Modify: `apps/web/src/components/ForecastCalibrationImportDialog.tsx`（保留弹窗内整版撤销，或改为调用同一 hook）
- Modify: `apps/web/src/pages/SalesForecastVersionDetailPage.tsx`

- [ ] **Step 1: 草稿详情主工具栏增加「清除校准」**

两种确认：

1. 清除本版全部  
2. 清除当前筛选结果（把 horizon 当前 filters 传给 API）

流程同现有 preview → confirm → commit。

已发布：不渲染。

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/components/ForecastHorizonPanel.tsx apps/web/src/components/ForecastCalibrationImportDialog.tsx apps/web/src/pages/SalesForecastVersionDetailPage.tsx apps/web/src/lib/api.ts
git commit -m "feat: expose scoped calibration clear on forecast draft toolbar"
```

---

### Task 9: 补货读取优先正式月 published 整版

**Files:**
- Modify: `apps/web/server/lib/forecast-published-resolve.ts`
- Modify: `apps/web/server/lib/forecast-published-resolve.test.ts`

**Interfaces:**
- Produces: `resolvePublishedVersionIdBySkuIds` 开头：若存在「最新正式月（或指定月）唯一 published」，则所有命中 SKU 映射到该 `versionId`；否则走原拼图。

- [ ] **Step 1: Failing test**

```ts
it('prefers single formal published version for all skus when present', () => {
  const map = pickPublishedVersionStrategy({
    formalPublishedVersionId: 'formal-dec',
    mosaicBySku: new Map([['s1', 'old-a'], ['s2', 'old-b']]),
  });
  assert.equal(map.get('s1'), 'formal-dec');
  assert.equal(map.get('s2'), 'formal-dec');
});

it('falls back to mosaic when no formal published', () => {
  const map = pickPublishedVersionStrategy({
    formalPublishedVersionId: null,
    mosaicBySku: new Map([['s1', 'old-a']]),
  });
  assert.equal(map.get('s1'), 'old-a');
});
```

- [ ] **Step 2: Implement helper + wire resolve**

`findLatestFormalPublishedVersionId()`：`status=published` 且 `start_month` 非回测（`start_month >= formatForecastStartMonth(now)` 或取 `start_month` 最大的正式 published）。规格含义是「按月唯一正式版」——补货通常要**当前生效月**，实现取：所有 published 中 `start_month` 最大且非回测者；若并列（不应发生）取 `published_at` 最新。

若该 version 存在，则对请求的 skuIds：在该 version 有行的 SKU 映射到它；**没有行的 SKU** 仍可 mosaic 兜底（避免新 SKU 断供）。

- [ ] **Step 3: Commit**

```bash
git add apps/web/server/lib/forecast-published-resolve.ts apps/web/server/lib/forecast-published-resolve.test.ts
git commit -m "feat: prefer formal monthly published forecast over SKU mosaic"
```

---

### Task 10: 文案与方法论

**Files:**
- Modify: `apps/web/src/pages/SalesForecastListPage.tsx`
- Modify: `apps/web/src/pages/HelpCenterPage.tsx`
- Modify: `apps/web/src/lib/forecast-methodology.ts`

- [ ] **Step 1: Copy updates**

固定文案要点：

- 正式月度：每月一版全量；打开已有草稿或先撤回再改。
- 重新全量预测只更新系统值，保留校准。
- 发布前可整版/按筛选清校准。
- 回测不占用正式月名额，不可进补货。

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/pages/SalesForecastListPage.tsx apps/web/src/pages/HelpCenterPage.tsx apps/web/src/lib/forecast-methodology.ts
git commit -m "docs: explain monthly single-version forecast operating model"
```

---

### Task 11: 本地验证与 Docker 重建

- [ ] **Step 1: Run focused tests**

```bash
pnpm --filter @scm/web exec tsx --test server/lib/forecast-formal-month.test.ts server/lib/forecast-version-unpublish.test.ts server/lib/forecast-regen-preserve.test.ts server/lib/forecast-calibration-import.test.ts server/lib/forecast-published-resolve.test.ts
```

Expected: all PASS

- [ ] **Step 2: Rebuild web**

```powershell
docker compose build web; if ($LASTEXITCODE -eq 0) { docker compose up -d web }
```

- [ ] **Step 3: Smoke**

1. 正式月生成两次 → 第二次打开同一草稿。  
2. 草稿校准后重算 → 校准仍在。  
3. 发布 → 撤回 → 再发布。  
4. 筛选清校准 preview 条数正确。

---

## Spec coverage self-check

| Spec 要求 | Task |
|-----------|------|
| 正式月唯一 / 打开已有草稿 / 已发布需先撤回 | 1, 3, 4 |
| 撤回发布 B | 2, 4 |
| 回测保留且禁发 | 1（豁免门禁）, 4 文案；既有 publish assert 保留 |
| 下线合入主路径 | 4 |
| 重算只更系统值、保校准、落选规则、摘要 | 5, 6 |
| 整版+筛选清校准 + 主工具栏 | 7, 8 |
| 补货优先正式月整版、拼图兜底 | 9 |
| 帮助/方法论文案 | 10 |
| Docker 验证 | 11 |

## Placeholder scan

无 TBD/TODO；落选系统值默认置 `0` 已写死；正式月部分范围 400 已写死。
