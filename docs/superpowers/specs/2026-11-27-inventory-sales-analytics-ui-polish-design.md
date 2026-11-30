# 存销分析页 UI 布局与对齐打磨

日期：2026-11-27  
状态：已实现  
范围：仅 `apps/web/src/pages/InventorySalesAnalyticsPage.tsx`（及同页内局部子组件）样式与文案密度；**不改** API、筛选语义、Cube 重建、其它分析页。

## 目标

消除页面「不整齐、不统一」：统一区块节奏、筛选控件对齐、KPI 卡等高、表格数字排版与表头样式一致。

## 方案

采用「就地统一样式」（方案 A）：不抽跨页骨架、不大幅改版信息架构。

## 改动清单

### 1. 页面节奏与留白（对齐库存周转 `InventoryTabShell`）

- 根容器 `space-y-6`；`PageHeader` 使用 `mb-0` 避免与区块间距叠厚
- **禁止**明细表 `CardContent p-0` 贴边：保留 `p-6` 两侧留白，表套 `inventoryTableFrameClass` 圆角框内滚动
- 单元格 `px-4 py-2.5`，首列 `pl-5`；分页落在框外、与 Card 左右对齐
- 页头右侧：快照文案与「重建 Cube」按钮垂直居中、间距统一
- 状态条 / 抽屉内容区同样加大左右内边距（`px-4` / `p-6`）

### 2. 筛选栏

- 所有筛选项控件高度统一为 `h-9`
- `FilterMultiSelect` 与 `DataQueryField` 标签行样式一致（`text-sm text-text-sub` + 相同下间距）
- 多选触发器宽度与常见 select（约 `min-w-[9rem]`～`w-36`）对齐，避免忽宽忽窄
- 「查询 / 清除归类筛选 / 导出 CSV」收成一组（末行或 `ml-auto` 操作簇），避免与筛选项高低错落

### 3. KPI 四卡（`CommandTotals`）

- 栅格 `items-stretch`；卡内 flex + 适度 `min-h`，保证四卡等高
- 主标题缩短为可读短标签；长说明仅保留在 `title` 悬停
- 主数字：`text-2xl font-semibold font-numeric tabular-nums text-text-main`
- 副文案：统一 `text-xs text-text-hint`；过长用 `line-clamp-2`，避免把卡高撑乱

建议短标签（悬停保留原 tip）：

| key | 短标签 |
|-----|--------|
| sold | 近 30d 销量 |
| stock | 当前有效供给 |
| cover | 预计可售天数 |
| health | 健康监控 |

### 4. 五维归类 + 明细表

- 数字列：右对齐 + `font-numeric tabular-nums`
- 文本列（SKU、仓区、主风险）：左对齐
- 表头 / 单元格 padding 统一为 `px-3 py-2`（归类表与明细表一致）
- 表头：`text-sm font-medium text-text-sub`（或等价），两表同一套
- 「隐藏无库存且无动销」仍在明细卡标题行右侧，与 `CardTitle` 基线对齐

### 5. SKU 抽屉表

- 与主表明细同一套数字右齐 + `font-numeric`，避免点开后风格断裂

## 明确不做

- 不改查询参数、默认筛选、角色默认主风险
- 不抽公共 KPI/分析表组件到其它页面
- 不改 KPI+归类并排等大改版布局
- 不改业务文案含义（仅缩短展示标签，完整说明进 tip）

## 验收

- [ ] 筛选行控件齐高，操作按钮成组、不「漂」
- [ ] 四张 KPI 卡视觉等高，数字字体一致
- [ ] 归类表与明细表数字右齐、padding 一致
- [ ] 抽屉内数字排版与主表一致
- [ ] 现有筛选 / 点击归类 / 下钻 / 导出 / 重建行为不变
- [ ] 本地 Docker 重建后页面可刷新验证
