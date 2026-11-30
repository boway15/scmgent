# 库存查询逻辑项目组筛选 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 库存查询全部 Tab 支持按逻辑项目组多选筛选（URL 共用），下拉仅展示当前用户权限内组，列表/KPI/导出/详情在 data-scope 上再取交过滤。

**Architecture:** 后端在 `data-scope` 增加「逻辑 code → 类目键 ∩ 用户 scope」helper；新增 `GET /api/me/project-groups` 供下拉；各库存查询路由接受 `projectGroups`（逻辑 code）并走 helper。前端修 `TabbedPage` 保参，共享 URL hook + 复用 `ProjectGroupSearchSelect`（选项源改为 me API），六个 Tab 工具条挂筛选。

**Tech Stack:** React、TanStack Query、React Router searchParams、Hono、Drizzle、`node:test` + `tsx --test`、scm-design / 现有 `ChecklistSearchSelect`

**Spec:** `docs/superpowers/specs/2026-11-27-inventory-query-project-group-filter-design.md`

## Global Constraints

- 筛选身份 = 逻辑项目组 `code`（展示 `name`）；过滤键 = 映射展开后的完整类目 `categoryKeys`（`/` 分隔）
- 多选；不选 = 仅用户 data-scope（`all` 则全量）
- URL：`projectGroups=100,101` 逗号分隔；切 Tab 必须保留
- 不改三类库存口径、规划算法、用户权限配置 UI、项目组映射表结构
- 本期不纳入存销分析 / 补货规划菜单
- 用户未明确要求时不要 git commit；计划中的 commit 步可跳过

---

## File Structure

| 文件 | 职责 |
|------|------|
| `apps/web/server/lib/data-scope.ts` | `resolveLogicalProjectGroupCategoryFilter` + 可见逻辑组过滤 |
| `apps/web/server/lib/data-scope.test.ts` | 交集 / 空选 / 越权用例 |
| `apps/web/server/routes/me.ts` | `GET /me/project-groups` |
| `apps/web/server/index.ts` | 挂载 me 路由 |
| `apps/web/server/lib/inventory-overview-service.ts` | projectGroups 改为类目过滤 |
| `apps/web/server/lib/inventory-query-service.ts` | 同上（内存过滤改类目） |
| `apps/web/server/lib/inventory-supply-lot-summary.ts` 等 | 透传 logical filter / categoryKeys |
| `apps/web/server/routes/inventory*.ts` | 读 `projectGroups` + helper |
| `apps/web/server/lib/download-exporters.ts` | 导出与列表同语义 |
| `apps/web/src/components/TabbedPage.tsx` | 切签保留其它 query |
| `apps/web/src/lib/inventory-project-groups-url.ts` | 读/写 URL `projectGroups` |
| `apps/web/src/components/ProjectGroupSearchSelect.tsx` | 支持 `source: 'scoped' \| 'forecast'` |
| `apps/web/src/lib/api.ts` | `getMyProjectGroups` + 各 inventory 请求带参 |
| 六个库存查询页 | 工具条挂筛选并传入 API |

---

### Task 1: data-scope 逻辑 code ∩ 权限 → 类目条件

**Files:**
- Modify: `apps/web/server/lib/data-scope.ts`
- Modify: `apps/web/server/lib/data-scope.test.ts`

**Interfaces:**
- Consumes: `ProjectGroupScope`, `expandLogicalCodesToCategoryKeys`, `skuCategoryNormalizedSql`, `normalizeCategoryKey`
- Produces:

```ts
export type LogicalProjectGroupCategoryFilter = {
  /** 最终用于 SQL/内存过滤的完整类目（已与权限取交） */
  categoryKeys: string[];
  /** 有显式筛选且交集为空，或 restricted 且无权类目 */
  empty: boolean;
};

/** 无 logicalCodes / 空数组：不额外收窄（仅由调用方挂 skuProjectGroupCondition(scope)）。有 codes：展开并与 scope 取交。 */
export async function resolveLogicalProjectGroupCategoryFilter(input: {
  scope: ProjectGroupScope;
  logicalCodes?: string[] | null;
}): Promise<LogicalProjectGroupCategoryFilter>;

/** 下拉：active 逻辑组列表按用户 scope 裁剪（mode=all 原样返回）。 */
export function filterLogicalProjectGroupOptions<T extends { code: string }>(
  options: T[],
  scope: ProjectGroupScope,
): T[];
```

- [ ] **Step 1: 写失败测试**

在 `data-scope.test.ts` 增加（先 import 新符号，预期编译/运行失败）：

```ts
describe('resolveLogicalProjectGroupCategoryFilter', () => {
  it('all + no codes → empty false, categoryKeys []', async () => {
    const r = await resolveLogicalProjectGroupCategoryFilter({ scope: all, logicalCodes: [] });
    assert.equal(r.empty, false);
    assert.deepEqual(r.categoryKeys, []);
  });

  it('all + codes → expanded keys only (mock expand via real DB skip: unit with stub)', async () => {
    // 若测试不便打 DB：改为导出纯函数 intersectCategoryKeys(requested, scope) 测同步逻辑；
    // async expand 留给集成。最低要求测同步交集：
  });
});

describe('filterLogicalProjectGroupOptions', () => {
  it('restricted keeps only scope.groups codes', () => {
    const opts = [
      { code: 'pg_g1', name: '一组' },
      { code: 'pg_other', name: '其他' },
    ];
    assert.deepEqual(
      filterLogicalProjectGroupOptions(opts, restricted).map((o) => o.code),
      ['pg_g1'],
    );
  });

  it('all keeps all', () => {
    const opts = [{ code: 'a', name: 'A' }];
    assert.equal(filterLogicalProjectGroupOptions(opts, all).length, 1);
  });
});
```

同步交集可抽：

```ts
export function intersectCategoryKeysWithScope(
  requestedCategoryKeys: string[],
  scope: ProjectGroupScope,
): string[] {
  const normalized = uniqueTrimmed(requestedCategoryKeys.map(normalizeCategoryKey));
  if (scope.mode === 'all') return normalized;
  const allowed = new Set(scope.categoryKeys);
  return normalized.filter((k) => k && allowed.has(k));
}
```

对 `intersectCategoryKeysWithScope` 写完整断言（含越权丢弃、空请求返回 `[]`）。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/data-scope.test.ts`  
Expected: FAIL（符号不存在或断言失败）

- [ ] **Step 3: 实现**

在 `data-scope.ts`：

```ts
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
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/data-scope.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit（可选）**

```bash
git add apps/web/server/lib/data-scope.ts apps/web/server/lib/data-scope.test.ts
git commit -m "feat(scope): intersect logical project group codes with category keys"
```

---

### Task 2: `GET /api/me/project-groups`

**Files:**
- Create: `apps/web/server/routes/me.ts`
- Modify: `apps/web/server/index.ts`（`app.route('/api', meRoutes)`）

**Interfaces:**
- Consumes: `getCurrentUserOptional` / `resolveRequestProjectGroupScope`, `searchActiveLogicalProjectGroups`, `filterLogicalProjectGroupOptions`
- Produces: `GET /api/me/project-groups?q=` → `{ items: Array<{ code: string; name: string }> }`
- 鉴权：`rbac.ts` 已放行 `path.startsWith('/api/me')`；仍要求已登录用户（无 user → 401）

- [ ] **Step 1: 实现路由**

```ts
// apps/web/server/routes/me.ts
import { Hono } from 'hono';
import { getCurrentUserOptional } from '../lib/auth-context.js';
import {
  filterLogicalProjectGroupOptions,
  resolveRequestProjectGroupScope,
} from '../lib/data-scope.js';
import { searchActiveLogicalProjectGroups } from '../lib/project-groups-service.js';

export const meRoutes = new Hono();

meRoutes.get('/me/project-groups', async (c) => {
  const user = await getCurrentUserOptional(c);
  if (!user) return c.json({ message: 'Unauthorized' }, 401);
  const q = c.req.query('q')?.trim();
  const scope = await resolveRequestProjectGroupScope(c);
  const all = await searchActiveLogicalProjectGroups(q || undefined, 200);
  const items = filterLogicalProjectGroupOptions(all, scope);
  return c.json({ items });
});
```

- [ ] **Step 2: 在 `index.ts` 注册**（紧挨 `menuRoutes` 附近）

```ts
import { meRoutes } from './routes/me.js';
// ...
app.route('/api', meRoutes);
```

- [ ] **Step 3: 手工/ curl 冒烟（有登录 cookie 的环境）或跳过到前端联调**

Expected: 401 未登录；登录后 items 为 `{code,name}[]`

- [ ] **Step 4: Commit（可选）**

---

### Task 3: TabbedPage 切签保留 query

**Files:**
- Modify: `apps/web/src/components/TabbedPage.tsx`
- Create（若仓库前端测例习惯允许）: `apps/web/src/components/TabbedPage.test.ts` — **若无前端单测基建则跳过测文件，靠手工验收**

**Interfaces:**
- Produces: `selectTab` 只改 `tab` 键；默认首 Tab 时 **delete `tab`**，其它键原样保留

- [ ] **Step 1: 改 `selectTab`**

```ts
const selectTab = (id: string) => {
  if (id === active.id) return;
  const next = new URLSearchParams(searchParams);
  if (id === tabs[0]!.id) next.delete('tab');
  else next.set('tab', id);
  setSearchParams(next, { replace: false });
};
```

- [ ] **Step 2: 浏览器或路由冒烟** — 打开 `/inventory/overview?projectGroups=100&tab=query`，切回「库存周转」，URL 仍含 `projectGroups=100` 且无错误清空

- [ ] **Step 3: Commit（可选）**

---

### Task 4: 前端 URL hook + Select 选项源 + api

**Files:**
- Create: `apps/web/src/lib/inventory-project-groups-url.ts`
- Create: `apps/web/src/lib/inventory-project-groups-url.test.ts`（纯函数测解析/序列化）
- Modify: `apps/web/src/components/ProjectGroupSearchSelect.tsx`
- Modify: `apps/web/src/lib/api.ts`

**Interfaces:**

```ts
// inventory-project-groups-url.ts
export function parseProjectGroupsParam(raw: string | null): string[];
export function serializeProjectGroupsParam(codes: string[]): string | null; // 空 → null（表示删 key）

// hook（可同文件）
export function useInventoryProjectGroupsParam(): {
  projectGroups: string[];
  setProjectGroups: (codes: string[]) => void;
};
```

`ProjectGroupSearchSelect` 增加：

```ts
type ProjectGroupSearchSelectProps = {
  // ...existing
  /** forecast=SKU 中间段搜索；scoped=当前用户可见逻辑组 */
  source?: 'forecast' | 'scoped';
};
```

`api.ts`：

```ts
getMyProjectGroups: (q?: string) => {
  const qs = new URLSearchParams();
  if (q) qs.set('q', q);
  const query = qs.toString();
  return request<{ items: Array<{ code: string; name: string }> }>(
    `/api/me/project-groups${query ? `?${query}` : ''}`,
  );
},
```

并为下列方法增加可选 `projectGroups?: string[]`（写入 query：重复 key 或逗号分隔，与后端 `readProjectGroupsQuery` 一致——**优先逗号单参数 `projectGroups=a,b`，同时兼容多值**）：

- `getInventoryOverview` / overview export
- `getInventoryQuery`（若命名不同则对应现有方法）
- pools summary / lots / unallocated / transfer-detail / procurement-ops 及各自 export

- [ ] **Step 1: 纯函数测试 parse/serialize**

```ts
assert.deepEqual(parseProjectGroupsParam('100,101'), ['100', '101']);
assert.deepEqual(parseProjectGroupsParam(''), []);
assert.equal(serializeProjectGroupsParam([]), null);
assert.equal(serializeProjectGroupsParam(['100']), '100');
```

- [ ] **Step 2: 实现 hook** — 读 `projectGroups`；`setProjectGroups` 用 `URLSearchParams` 写/删，保留其它键

- [ ] **Step 3: Select `source='scoped'`** 时：

```ts
queryFn: async () => {
  const res = await api.getMyProjectGroups(debouncedSearch || undefined);
  return res.items.map((i) => i.code); // Checklist 若只支持 string[]：options=code，另存 code→name 映射展示
},
```

若 `ChecklistSearchSelect` 仅支持 `string[]` options：options 用 `name` 会丢 code——**必须扩展为支持 `{ value, label }` 或并行 map**。推荐：options 仍为 code 列表，显示时用 `labelByValue: Record<string,string>`（从 items 构建）。最小改动：Select 内部对 scoped 源缓存 `items`，`ChecklistSearchSelect` 的 option 渲染用 name。

检查 `ChecklistSearchSelect`：若已支持自定义 label，按其现有 API；否则给每个 option 显示 `name (code)` 字符串但 **value 仍为 code**（选中值数组为 code[]）。

- [ ] **Step 4: 跑纯函数测试**

Run: `pnpm --filter @scm/web exec tsx --test src/lib/inventory-project-groups-url.test.ts`  
Expected: PASS

- [ ] **Step 5: Commit（可选）**

---

### Task 5: 库存周转（overview）接筛选

**Files:**
- Modify: `apps/web/server/lib/inventory-overview-service.ts` — `buildSkuFilters` 中 `projectGroups` **不再** `s.project_group IN (codes)`；改为：路由层先 `resolveLogicalProjectGroupCategoryFilter`，把 `categoryKeys` 传入；SQL 用规范化类目 IN
- Modify: `apps/web/server/routes/inventory.ts` — overview 列表/导出/详情在已有 scope 上叠加 filter；`empty` → 直接空页
- Modify: `apps/web/src/pages/InventoryOverviewPage.tsx` — 工具条加 Select；请求带 `projectGroups`
- Modify: `apps/web/src/lib/api.ts`（若 Task 4 未完成 overview 参数）

**Interfaces:**
- `InventoryOverviewQuery` 增加 `categoryKeys?: string[]`（或替换错误语义的 projectGroups 中间段用法）
- 路由仍从 query 读 logical `projectGroups`，服务内只见 `categoryKeys` + `projectGroupScope`

- [ ] **Step 1: 改 overview SQL 过滤**

伪代码：

```ts
if (query.categoryKeys?.length) {
  parts.push(sql`replace(trim(coalesce(s.category, '')), '\\', '/') IN (${sql.join(
    query.categoryKeys.map((k) => sql`${k}`),
    sql`, `,
  )})`);
}
// 删除或停用旧的 s.project_group IN (logical codes)
```

- [ ] **Step 2: 路由**

```ts
const logicalCodes = readProjectGroupsQuery(c);
const scope = await resolveRequestProjectGroupScope(c);
const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
  scope,
  logicalCodes,
});
if (empty) return c.json({ items: [], total: 0, /* 其它字段对齐现有空态 */ });
// pass categoryKeys + projectGroupScope into buildInventoryOverviewRows
```

导出 job params 同步传 `categoryKeys` 或 logical codes（exporter 内同样 resolve）。**推荐 exporters 收 logical codes + scope，内部复用同一 helper**，避免两套语义。

- [ ] **Step 3: 页面工具条**

```tsx
const { projectGroups, setProjectGroups } = useInventoryProjectGroupsParam();
// ...
<label className="w-56 shrink-0 space-y-1 text-sm">
  <span className="text-text-sub">项目组（可多选，不选为全部）</span>
  <ProjectGroupSearchSelect
    source="scoped"
    value={projectGroups}
    onChange={setProjectGroups}
  />
</label>
```

queryKey / fetch 加入 `projectGroups`。

- [ ] **Step 4: 本地验证** — 受限用户选一组只见该组；清空恢复权限内全部

- [ ] **Step 5: Commit（可选）**

---

### Task 6: 分仓明细 + 全链库存

**Files:**
- Modify: `apps/web/server/lib/inventory-query-service.ts` — `filterItemsByProjectGroups` 改为按 **SKU 类目 ∈ categoryKeys**（logical 已在路由展开）；或路由只传 `categoryKeys`
- Modify: `apps/web/server/lib/procurement-ops-service.ts`（及 list 入参）— 同样挂 categoryKeys
- Modify: `apps/web/server/routes/inventory.ts` — query / procurement-ops / export 走 helper
- Modify: `apps/web/server/lib/download-exporters.ts` — 对应 job
- Modify: `apps/web/src/pages/InventoryQueryPage.tsx`
- Modify: `apps/web/src/pages/ProcurementOpsPage.tsx`

- [ ] **Step 1: 改 `filterItemsByProjectGroups`（或重命名）**

```ts
async function filterItemsByCategoryKeys(
  items: InventoryQueryListItem[],
  categoryKeys?: string[],
): Promise<InventoryQueryListItem[]> {
  const wanted = new Set(categoryKeys ?? []);
  if (!wanted.size) return items;
  // load skuId/code → category（规范化 /），保留 category ∈ wanted
}
```

`empty` 时路由直接返回空，不必进 service。

- [ ] **Step 2: 两页 UI** 同 Task 5 挂 Select + 传参

- [ ] **Step 3: 导出带同一 `projectGroups` query**

- [ ] **Step 4: Commit（可选）**

---

### Task 7: 库存明细 / 调拨 / 未定仓

**Files:**
- Modify: `apps/web/server/routes/inventory-pools.ts`
- Modify: `apps/web/server/lib/inventory-supply-lot-summary.ts` / `inventory-supply-lot-sync.ts` — filters 增 `categoryKeys` 或在 SQL 侧 AND 类目条件
- Modify: `apps/web/server/routes/inventory-transfer-detail.ts` + `transfer-detail-snapshot.ts`
- Modify: `apps/web/server/routes/inventory-unallocated.ts` + `inventory-dest-allocation-store.ts`
- Modify: `apps/web/src/pages/InventoryPoolsPage.tsx`
- Modify: `apps/web/src/pages/TransferDetailPage.tsx`
- Modify: `apps/web/src/pages/InventoryUnallocatedPage.tsx`
- Modify: exporters 中 pools / transfer / unallocated（若有）

- [ ] **Step 1: 各路由统一样板**

```ts
const logicalCodes = readProjectGroupsQuery(c); // 抽到 data-scope 或 shared query util 避免复制
const scope = await resolveRequestProjectGroupScope(c);
const { categoryKeys, empty } = await resolveLogicalProjectGroupCategoryFilter({
  scope,
  logicalCodes,
});
if (empty) return c.json({ items: [], total: 0, page, pageSize });
// filters: { ..., projectGroupScope: scope, categoryKeys }
```

将 `readProjectGroupsQuery` 从 `inventory.ts` **抽到** `apps/web/server/lib/project-group-query.ts`（或 `data-scope.ts`）供多路由复用。

- [ ] **Step 2: 详情/抽屉** — 已有 `isSkuIdInProjectGroupScope` 保留；若 URL 带 `projectGroups`，额外要求该 SKU 类目 ∈ categoryKeys，否则 404/空

- [ ] **Step 3: 三页 UI** 挂同一 hook + Select

- [ ] **Step 4: Commit（可选）**

---

### Task 8: 审计补洞 + 验收 + Docker

**Files:**
- 复查：`download-exporters.ts` 全部 inventory_* job
- 复查：overview 详情 / trend；pools 单 SKU lots；unallocated assign（写操作仍要 scope）
- Spec 验收清单 §7

- [ ] **Step 1: 清单勾选** — 六 Tab 列表 + 已有导出均：`resolveRequestProjectGroupScope` + logical filter helper

- [ ] **Step 2: 跑相关测试**

```bash
pnpm --filter @scm/web exec tsx --test server/lib/data-scope.test.ts
pnpm --filter @scm/web exec tsx --test src/lib/inventory-project-groups-url.test.ts
# 若改了 overview/query 测文件一并跑
```

- [ ] **Step 3: 本地 Docker 重建**

```bash
pnpm docker:up
# 或仅 web：docker compose build web && docker compose up -d web
```

确认 `web` healthy 后按 spec §7 手测。

- [ ] **Step 4: 将 spec 状态改为「已实现」**（用户同意改文档时）

- [ ] **Step 5: Commit（可选）**

---

## Spec coverage（自检）

| Spec 要求 | Task |
|-----------|------|
| 全 Tab 筛选 UI | 5–7 |
| URL 共用 + 切签保留 | 3–4 |
| 逻辑组选项 + 权限裁剪 | 1–2、4 |
| 后端 code∩scope→类目 | 1、5–7 |
| 导出同语义 | 5–8 |
| 详情/抽屉越权 | 7–8 |
| TabbedPage 不清空 | 3 |
| Docker 验证 | 8 |
| 不做存销/规划/改权限 UI | 全局约束 |

## Placeholder / 类型一致性

- 统一：`logicalCodes`（query）→ `categoryKeys`（service）→ `projectGroupScope`（权限）
- 禁止再把逻辑 code 塞进 `s.project_group IN (...)`
- `ProjectGroupSearchSelect` 的 `source='forecast'` 保持旧行为，避免预测页回归
