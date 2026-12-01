# Task 5 Report: 上方两张卡

**Status:** DONE_WITH_CONCERNS

## What changed

- `apps/web/src/lib/api.ts`: `InventorySalesAnalyticsOverview` 与 `totals` 并列增加 `domestic`（`applicable`, `qtySum`, `skuCount`, `avgCoverDays`, `withVelocitySkuCount`）。
- `apps/web/src/pages/InventorySalesAnalyticsPage.tsx`: 在 `<CommandTotals />` 正下方渲染 `<DomesticFactoryCards />`；`CommandTotals` 之后追加组件实现。未改四张仓区卡逻辑；保留已有未提交文案「当前有效供给（在途+海外仓）」「预计可售天数（在途+海外仓）」。未改 `TABLE_COLUMNS`、明细表、导出、归类面板。
- `docs/superpowers/specs/2026-12-01-inventory-sales-domestic-factory-kpi-design.md`: 状态「待实现」→「已实现」。

## Tests

Command:

```
pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts server/lib/inventory-sales-cube.test.ts
```

Exit code: **0**

```
▶ buildCubeRowsForSku
  ✔ with share: splits rows and sales30d sums to SKU total (9.9807ms)
  ✔ native warehouse takes priority over share allocation (0.2626ms)
  ✔ no share + overseas>0: single OVERSEAS row with unallocated risk (0.1761ms)
  ✔ no share + native physical warehouses: emit warehouse rows instead of only OVERSEAS (0.2555ms)
  ✔ no sales: sales30d/coverDays null (0.184ms)
  ✔ stockout risk when coverDays <= totalLeadDays (0.1891ms)
  ✔ imbalance: peer cover low and high within same SKU (0.1809ms)
  ✔ allocates Europe sales only onto DE and leaves inventory share unchanged (0.3373ms)
✔ buildCubeRowsForSku (12.497ms)
▶ assembleCubeSkuOutputs
  ✔ keeps domestic qty when the SKU has no warehouse row (0.1985ms)
  ✔ drops a zero domestic qty even when warehouse rows exist (0.1714ms)
✔ assembleCubeSkuOutputs (0.4848ms)
▶ assertNoRunningCube
  ✔ throws when a running run exists (0.4342ms)
  ✔ does not throw when force=true (0.1306ms)
  ✔ does not throw when no running (0.0631ms)
✔ assertNoRunningCube (0.7015ms)
▶ resolveSalesWindowAsOf
  ✔ ends sales windows 2 days before business date (sync lag) (0.9491ms)
✔ resolveSalesWindowAsOf (1.0026ms)
▶ buildDomesticSkuFact
  ✔ keeps network sales and drops zero qty (1.271ms)
✔ buildDomesticSkuFact (2.041ms)
▶ summarizeDomesticSkuFacts
  ✔ averages per-SKU cover and skips zero-velocity SKUs (0.2039ms)
  ✔ returns null days when every domestic SKU has no sales (0.099ms)
✔ summarizeDomesticSkuFacts (0.4282ms)
▶ isDomesticOverviewApplicable
  ✔ turns off only for warehouse or fulfillment region (0.1816ms)
✔ isDomesticOverviewApplicable (0.2563ms)
ℹ tests 18
ℹ suites 7
ℹ pass 18
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2375.8256
```

**Result:** 18 pass, 0 fail.

## Docker

Command: `pnpm docker:up` (repo root)

Exit code: **0**

- Images `scm-agent-web:latest` and `scm-agent-cron:latest` built.
- `scm-agent-web-1` Recreated → Started → **Healthy**.

`docker compose ps web`:

```
NAME              IMAGE                  COMMAND            SERVICE   CREATED          STATUS                    PORTS
scm-agent-web-1   scm-agent-web:latest   "/entrypoint.sh"   web       22 seconds ago   Up 18 seconds (healthy)   0.0.0.0:8081->8081/tcp
```

**Result:** web 容器 **Up (healthy)**，端口 `8081`。页面可刷新验证：未选仓区可见两张国内卡；选仓区后主数字「—」、副文案「已选仓区或履约区域，国内工厂不按仓统计，本次不显示」。立方未重建时件数 0、天数为「—」。

## Commit

**Skipped.** Git author identity is not configured. Did not change git config, did not use `--no-verify`, did not run `git commit`. Edits left unstaged.

Intended (not run):

```
git add apps/web/src/lib/api.ts apps/web/src/pages/InventorySalesAnalyticsPage.tsx docs/superpowers/specs/2026-12-01-inventory-sales-domestic-factory-kpi-design.md
git commit -m "feat: show domestic factory qty and cover days on sales analytics"
```

## Concerns

1. Commit skipped → DONE_WITH_CONCERNS.
2. 未在浏览器端到端点选仓区验证（按任务：容器 Up 即可；未重建立方时期望数字为 0 / —）。
