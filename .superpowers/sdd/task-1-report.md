# Task 1 报告：国内事实与天数纯函数

## Status

实现与测试已完成；提交因 Git 未配置 `user.name` / `user.email` 失败（两文件已暂存）。

## 实现内容

在 `apps/web/server/lib/inventory-sales-domestic.ts` 中新增纯函数与类型：

| 导出 | 说明 |
|------|------|
| `DomesticSkuFact` | 单 SKU 国内未发运事实 |
| `DomesticOverviewNumbers` | 国内概览汇总数字 |
| `DomesticSkuFilter` | 筛选器类型（供后续任务） |
| `buildDomesticSkuFact` | 构建事实；`qtyDomesticUnshipped <= 0` 返回 `null` |
| `summarizeDomesticSkuFacts` | 汇总数量、SKU 数、有销量 SKU 数、平均覆盖天数 |
| `inactiveDomesticOverview` | 不适用时的空概览 |
| `isDomesticOverviewApplicable` | 仅有非空仓库或履约区域时返回 `false` |

未 import `@scm/db`；未改动 cube、schema、页面或 spec。

## 测试命令与结果

### TDD RED

```bash
pnpm --filter @scm/web exec tsx --test server/lib/inventory-sales-domestic.test.ts
```

- **结果**：失败（exit 1）
- **原因**：`ERR_MODULE_NOT_FOUND`，找不到 `./inventory-sales-domestic.js`（实现文件尚未创建）

### TDD GREEN

同上命令。

- **结果**：通过（exit 0）
- **输出摘要**：3 suites、4 tests、0 fail
  - `buildDomesticSkuFact` — keeps network sales and drops zero qty
  - `summarizeDomesticSkuFacts` — averages per-SKU cover… / returns null days…
  - `isDomesticOverviewApplicable` — turns off only for warehouse or fulfillment region

## 变更文件

| 文件 | 操作 |
|------|------|
| `apps/web/server/lib/inventory-sales-domestic.ts` | 新建 |
| `apps/web/server/lib/inventory-sales-domestic.test.ts` | 新建 |

## 自评

- **完整性**：与 brief 中接口、公式及边界行为一致（零数量丢弃、零销量不参与平均覆盖天数、空白仓库码视为未选）。
- **YAGNI**：无 DB、无额外 helper；`DomesticSkuFilter` 仅作类型占位。
- **测试**：覆盖 fact 构建、汇总两种天数场景、适用性开关与 `inactiveDomesticOverview` 快照。

## Concerns

1. **Git 提交跳过**：`git commit` 因 `Author identity unknown` 失败；未修改 git config，两文件仍处于 staged 状态。需在本机配置 `user.name` / `user.email` 后执行：
   ```bash
   git commit -m "feat: add domestic factory cover-day calculations"
   ```
2. Brief 写「3 个用例」，实际 node:test 为 **4 个 test**（3 个 `describe` suite），与 brief 给出的测试文件一致。

## Commit

- **预期**：`feat: add domestic factory cover-day calculations`
- **实际**：未生成 commit（见 Concerns）