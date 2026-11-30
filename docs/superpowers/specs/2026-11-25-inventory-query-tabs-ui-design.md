# 库存查询 Tab 统一 UI 设计

日期：2026-11-25  
状态：已实现  
关联：`2026-11-25-inventory-three-type-alignment-design.md`（三类库存口径）

## 目标

将「库存查询」下 7 个 Tab 的页头、间距、筛选与主内容区统一到「库存周转」范本；并将「批次明细」改为按 SKU 列表 + 详情抽屉（三类汇总与批次）。

## 非目标

- 不改三类库存权威口径与事实表构建逻辑
- 本期不内嵌完整库存时间轴 / 渠道预测到抽屉（仅外链规划页）
- 不做统一「SKU 全网大抽屉」（含预测内嵌）；列为后续
- 不改 Tab 顺序与路由 `?tab=` 语义

## 范本：库存周转壳层

所有 Tab 对齐以下结构（`InventoryOverviewPage`）：

1. 外层容器：`space-y-6`
2. `PageHeader`：`title` + `description`（禁止负边距另起说明行）；`children` 仅放主操作（导出 / 同步 / 列设置 / 导入等）
3. 状态条（有则）：快照日期、陈旧回退、飞书不可用等，样式复用周转灰底 / 琥珀提示
4. `ProductScopeSwitch`（该页需要时）：放在主内容 Card 之前
5. 主内容：单个 `Card`
   - `CardHeader`：`CardTitle` + 可选副说明
   - `CardContent`：筛选工具条（同行 flex）→ 可选折叠高级筛选 → 表格 / 列表
6. KPI 摘要卡（仅当前库存、未定仓）：主 Card 上方，`shadow-card` 网格小卡

### Token

- 页标题：`PageHeader` / `text-page-title` / `text-text-main`
- 说明：`text-sm text-text-sub`
- 表格表头：`border-b` + `text-text-sub`
- 数字：`font-mono` / `tabular-nums`
- 主按钮每区至多一个 Solid 活力橙；其余 `outline` / `ghost`

## Tab 改造映射

| Tab id | 页面 | 改动 |
|--------|------|------|
| `turnover` | 库存周转 | 范本；基本不动 |
| `query` | 分仓明细 | 说明并入 `description`；取消独立「筛选」Card，筛选进主 Card 工具条 |
| `current-stock` | 当前库存 | 日期/SKU 从标题右侧挪入主 Card；说明进 `description`；KPI 保留 |
| `transfer-detail` | 调拨明细 | 同上（日期/上架筛选/SKU → 主 Card） |
| `pools` | 批次明细 | 见下节「方案 A」 |
| `unallocated` | 未定仓 | 池筛选进主 Card；KPI 保留；说明用 `description` |
| `procurement-ops` | 全链库存 | 同「分仓明细」 |

## 批次明细（方案 A）

### 列表

- 行粒度：**SKU**（跨仓合计）
- 列：SKU、名称、国内未发、在途、海外库存、**合计**
- 无仓/位置列
- 点击行打开详情抽屉（非整行跳转）

### 详情抽屉

- 顶栏：SKU 编码 + 名称
- 三段（顺序固定，文案用三类展示名）：
  1. 国内未发（`local`）
  2. 在途（`in_transit`）
  3. 海外库存（`overseas`）
- 每段：
  - **汇总**：件数、批次数、最近可用日（有则）
  - **批次表**：数量、仓/位置、生产状态（仅国内未发）、可出货日（仅国内未发）、预计可售日、来源
- 无数据段显示「暂无」
- 抽屉底部或顶栏次要链：「打开库存时间轴」→ `/inventory/planning/:skuId?scope=network`

### 去掉

- 「汇总视图 / 批次明细」`SegmentedControl` 双视图
- 行内 Chevron 展开批次
- 列表级按池 Tab 切换浏览（池维度仅保留在抽屉分段内）

### 筛选 / 同步 / 导出

- 保留关键词、仓/位置筛选（筛的是批次落点；列表按 SKU 聚合后仍展示）
- 保留「有海外 / 有在途 / 有国内未发 / 无期在途 / 在途多批」等快捷条件（语义：该 SKU 聚合后满足）
- 「从事实表同步」保留，页头主按钮
- 导出默认按 **SKU 汇总**口径（与列表一致）；若现有批次导出走独立次要入口，文案标明「导出批次」

### 仓/位置展示

- 仅在抽屉批次行展示码值（`warehouseCode`）
- 逻辑仓可用既有文案辅助：`IN-PRODUCTION`、`OVERSEAS`；物理区码如 `US-WEST`、`PLATFORM-US` 等保持码值，有中文名则 `码 · 名`
- 不强制改筛选下拉为区码目录；选项仍来自开放批次去重

### API

- 优先复用现有汇总接口，按 `skuId` 聚合（同 SKU 多仓行合并三类数量与合计）
- 抽屉内按 `skuId` 拉开放批次，前端按 `pool` 分组；若单次分页不够，抽屉内按池分段请求或提高 `pageSize`（实现计划里定上限，默认 100）
- 若后端暂无「按 SKU 聚合」接口：实现计划中新增轻量汇总（读侧聚合即可，不改写批次表）

## 库存概览 · SKU 全网入口

- `AlertsPage`（`grain=sku`）列表中 SKU 编码改为可点击链接：`/inventory/planning/:skuId?scope=network`
- 不在本期把规划时间轴内嵌进概览抽屉

## 验收

1. 7 个 Tab 页头均为 `PageHeader` + `description`，无负边距说明行；外层均为 `space-y-6`
2. 分仓 / 全链无独立「筛选」Card；筛选在主 Card 工具条
3. 当前库存 / 调拨明细筛选在主 Card，不在标题右侧
4. 批次明细列表为 SKU 行 + 三类数量 + 合计；点行开抽屉，三段汇总+批次，仓/位置仅在批次行
5. 无双视图切换、无行内展开
6. 抽屉可跳转网络供应规划页；概览 SKU 全网 SKU 码可点进同一规划页
7. 视觉 Token 对齐 scm-design（主色、文字色、`shadow-card`）

## 风险与回退

- SKU 聚合后「仓/位置」筛选会过滤批次再汇总，列表行减少属预期；空结果文案需说明
- 抽屉批次过多时只展示前 N 条并提示「查看全部 / 打开时间轴」
- UI 回退：保留按 SKU×仓汇总 API 不删；仅前端默认走 SKU 聚合视图
