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

