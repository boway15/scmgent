### Task 5: 上方两张卡

**Files:**
- Modify: `apps/web/src/lib/api.ts` 的 `InventorySalesAnalyticsOverview`
- Modify: `apps/web/src/pages/InventorySalesAnalyticsPage.tsx`
- Modify: `docs/superpowers/specs/2026-12-01-inventory-sales-domestic-factory-kpi-design.md` 状态行

**Interfaces:**
- Consumes: `InventorySalesAnalyticsOverview.domestic`
- Produces: 页面上四张仓区卡下面的两张国内卡

- [ ] **Step 1: Extend the client type**

在 `apps/web/src/lib/api.ts` 的 `InventorySalesAnalyticsOverview` 上，与 `totals` 并列增加：

```ts
domestic: {
  applicable: boolean;
  qtySum: number | null;
  skuCount: number | null;
  avgCoverDays: number | null;
  withVelocitySkuCount: number | null;
};
```

- [ ] **Step 2: Render the cards**

在 `InventorySalesAnalyticsPage` 里，`<CommandTotals ... />` 正下方插入：

```tsx
<DomesticFactoryCards overview={overview} loading={overviewQuery.isLoading} />
```

在 `CommandTotals` 函数之后追加。不改 `CommandTotals` 的四张卡，不改 `TABLE_COLUMNS`。

```tsx
const DOMESTIC_INACTIVE_SUB = '已选仓区或履约区域，国内工厂不按仓统计，本次不显示';

function DomesticFactoryCards({
  overview,
  loading,
}: {
  overview?: InventorySalesAnalyticsOverview;
  loading: boolean;
}) {
  const domestic = overview?.domestic;
  const inactive = !loading && domestic?.applicable === false;
  const cards = [
    {
      key: 'domestic-qty',
      label: '国内未发',
      tip: '采购跟单国内未发（待入库 / 部分入库 / 生产中），按 SKU 计一次。不按仓区拆。选了仓区或履约区域时本卡不显示数字。',
      value: loading ? '…' : inactive ? '—' : fmtInt(domestic?.qtySum ?? 0),
      sub: loading ? '' : inactive ? DOMESTIC_INACTIVE_SUB : `${fmtInt(domestic?.skuCount ?? 0)} 个 SKU`,
    },
    {
      key: 'domestic-cover',
      label: '国内可售天数',
      tip: '有国内未发且近 30 日全网有销量的 SKU，各自用国内未发 ÷（近 30 日总销量 ÷ 30），再取算术平均。全网销量含英国、加拿大。选了仓区或履约区域时本卡不显示数字。',
      value: loading ? '…' : inactive ? '—' : fmtNum(domestic?.avgCoverDays ?? null, ' 天'),
      sub: loading
        ? ''
        : inactive
          ? DOMESTIC_INACTIVE_SUB
          : `有动销 ${fmtInt(domestic?.withVelocitySkuCount ?? 0)}/${fmtInt(domestic?.skuCount ?? 0)} 个 SKU`,
    },
  ];
  return (
    <div className="grid items-stretch gap-4 sm:grid-cols-2">
      {cards.map((kpi) => (
        <Card key={kpi.key} title={kpi.tip} className="cursor-help">
          <CardContent className="flex min-h-[8rem] flex-col px-6 pb-5 pt-6">
            <p className={inventoryKpiLabelClass}>{kpi.label}</p>
            <p className={cn(inventoryKpiValueClass, 'mt-2')}>{kpi.value}</p>
            {kpi.sub ? (
              <p className="mt-auto pt-2 text-sm leading-snug text-text-hint line-clamp-2">{kpi.sub}</p>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
```

把规格文件状态从「待实现」改为「已实现」。

- [ ] **Step 3: Run tests and rebuild the local web container**

Run: `pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts server/lib/inventory-sales-cube.test.ts`

Expected: PASS。

然后在仓库根目录执行 `pnpm docker:up`。确认 `web` 为 Up。刷新存销分析：未选仓区时能看到两张新卡；选一个仓区后两张卡主数字为「—」，副文案为「已选仓区或履约区域，国内工厂不按仓统计，本次不显示」。未重建立方前，未选仓区的件数是 0、天数是「—」。明细列不新增、不删除。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/lib/api.ts apps/web/src/pages/InventorySalesAnalyticsPage.tsx docs/superpowers/specs/2026-12-01-inventory-sales-domestic-factory-kpi-design.md
git commit -m "feat: show domestic factory qty and cover days on sales analytics"
```

