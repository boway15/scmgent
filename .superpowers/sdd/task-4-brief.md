### Task 4: 概览接口返回 domestic

**Files:**
- Modify: `apps/web/server/lib/inventory-sales-domestic.ts`
- Modify: `apps/web/server/lib/inventory-sales-cube.ts` 的 `InventorySalesAnalyticsOverview` 与 `getInventorySalesAnalyticsOverview`

**Interfaces:**
- Consumes: `DomesticSkuFilter`、`isDomesticOverviewApplicable`、`summarizeDomesticSkuFacts`、`inactiveDomesticOverview`、`inventorySalesDomesticSkus`
- Produces: `queryDomesticOverview(runId, filters) => Promise<DomesticOverviewNumbers>`；`InventorySalesAnalyticsOverview.domestic`

- [ ] **Step 1: Add the query**

在 `inventory-sales-domestic.ts` 增加数据库查询。筛选只实现 Global Constraints 里列出的缩小项。不要读取 `primaryRisk`、`coverBand`、`includeIdle`、仓区、履约区域；后两者由 `isDomesticOverviewApplicable` 提前返回。

```ts
import { and, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { db, inventorySalesDomesticSkus, skus } from '@scm/db';
import { parseForecastSkuQuery } from './forecast-sku-query.js';
import { parseProductScope } from './planning-accessory-filter.js';

const DOMESTIC_FILTER_LIMIT = 50;
const DOMESTIC_NONE = '__none__';

function normalizeDomesticMulti(values: string[] | undefined, label: string): string[] | undefined {
  if (!values?.length) return undefined;
  const next = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (next.length > DOMESTIC_FILTER_LIMIT) throw new Error(`${label}最多选择 ${DOMESTIC_FILTER_LIMIT} 个`);
  return next.length ? next : undefined;
}

function domesticLifecycleSql(values: string[]): SQL | undefined {
  const hasNone = values.includes(DOMESTIC_NONE);
  const concretes = values.filter((value) => value !== DOMESTIC_NONE);
  const parts: SQL[] = [];
  if (hasNone) {
    parts.push(
      sql`(${inventorySalesDomesticSkus.lifecycle} IS NULL OR TRIM(${inventorySalesDomesticSkus.lifecycle}) = '')`,
    );
  }
  if (concretes.length) parts.push(inArray(inventorySalesDomesticSkus.lifecycle, concretes));
  if (!parts.length) return undefined;
  return parts.length === 1 ? parts[0]! : or(...parts);
}

export async function queryDomesticOverview(
  runId: string | null,
  filters: DomesticSkuFilter,
): Promise<DomesticOverviewNumbers> {
  if (!isDomesticOverviewApplicable(filters)) return inactiveDomesticOverview();
  if (!runId) return summarizeDomesticSkuFacts([]);

  const conditions: SQL[] = [eq(inventorySalesDomesticSkus.runId, runId)];
  const skuQuery = parseForecastSkuQuery(filters.q);
  if (skuQuery.kind === 'fuzzy') {
    conditions.push(ilike(inventorySalesDomesticSkus.skuCode, `%${skuQuery.token}%`));
  } else if (skuQuery.kind === 'exact') {
    if (skuQuery.codes.length > DOMESTIC_FILTER_LIMIT) {
      throw new Error(`SKU 最多填写 ${DOMESTIC_FILTER_LIMIT} 个`);
    }
    conditions.push(inArray(sql`upper(${inventorySalesDomesticSkus.skuCode})`, skuQuery.codes));
  }
  const projectGroups = normalizeDomesticMulti(filters.projectGroups, '项目组');
  if (projectGroups?.length) {
    conditions.push(
      inArray(
        inventorySalesDomesticSkus.skuId,
        db.select({ id: skus.id }).from(skus).where(inArray(skus.projectGroup, projectGroups)),
      ),
    );
  }
  const lifecycles = normalizeDomesticMulti(filters.lifecycles, '生命周期');
  if (lifecycles?.length) {
    const lifeCond = domesticLifecycleSql(lifecycles);
    if (lifeCond) conditions.push(lifeCond);
  }
  conditions.push(
    eq(inventorySalesDomesticSkus.productScope, parseProductScope(filters.productScope)),
  );
  if (filters.salesCountry) {
    conditions.push(eq(inventorySalesDomesticSkus.salesCountry, filters.salesCountry));
  }
  const scope = filters.projectGroupScope;
  if (scope && scope.mode === 'restricted') {
    if (scope.categoryKeys.length === 0) {
      conditions.push(sql`false`);
    } else {
      conditions.push(
        inArray(
          inventorySalesDomesticSkus.skuId,
          db
            .select({ id: skus.id })
            .from(skus)
            .where(
              sql`replace(trim(coalesce(${skus.category}, '')), '\\', '/') IN (${sql.join(
                scope.categoryKeys.map((key) => sql`${key}`),
                sql`, `,
              )})`,
            ),
        ),
      );
    }
  }

  const rows = await db
    .select({
      qtyDomesticUnshipped: inventorySalesDomesticSkus.qtyDomesticUnshipped,
      networkSales30d: inventorySalesDomesticSkus.networkSales30d,
    })
    .from(inventorySalesDomesticSkus)
    .where(and(...conditions));
  return summarizeDomesticSkuFacts(rows);
}
```

- [ ] **Step 2: Attach domestic on the overview response**

把 Task 3 加在 `inventory-sales-cube.ts` 的 import 扩成：

```ts
import {
  buildDomesticSkuFact,
  inactiveDomesticOverview,
  isDomesticOverviewApplicable,
  queryDomesticOverview,
  summarizeDomesticSkuFacts,
  type DomesticOverviewNumbers,
  type DomesticSkuFact,
} from './inventory-sales-domestic.js';
```

`InventorySalesAnalyticsOverview` 增加并列字段：

```ts
domestic: DomesticOverviewNumbers;
```

`getInventorySalesAnalyticsOverview` 的 `empty` 增加：

```ts
domestic: {
  applicable: true,
  qtySum: 0,
  skuCount: 0,
  avgCoverDays: null,
  withVelocitySkuCount: 0,
},
```

`if (!runId) return empty` 改为：

```ts
if (!runId) {
  return {
    ...empty,
    domestic: isDomesticOverviewApplicable(filters)
      ? summarizeDomesticSkuFacts([])
      : inactiveDomesticOverview(),
  };
}
```

现有 `Promise.all` 增加一项 `queryDomesticOverview(runId, filters)`，成功返回的对象加上 `domestic`，值为该项结果。不要改 `totals` 各字段的 SQL。

- [ ] **Step 3: Run tests**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts server/lib/inventory-sales-cube.test.ts`

Expected: PASS。本任务没有新的数据库集成测试；筛选是否漏掉仓区，由 `isDomesticOverviewApplicable` 和查询函数里不引用仓区列来保证。

- [ ] **Step 4: Commit**

```bash
git add apps/web/server/lib/inventory-sales-domestic.ts apps/web/server/lib/inventory-sales-cube.ts
git commit -m "feat: return domestic factory totals on sales overview"
```

---

