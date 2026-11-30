# 库存概览：规划指标 + 加入补货 + 迅捷导出

日期：2026-11-27  
状态：已实现  

页面：`/inventory/alerts`（库存概览）、`/pmc/suggestions`（补货建议）

## 1. 目标

在库存概览行动队列上，让规划同学：

1. 直接看到与规划详情对齐的 **预测日均销量 / 规划日均 / 建议补货数量**；
2. 一键 **加入补货**，进入可编辑的补货建议清单；
3. 将清单按 **迅捷 ERP 导入模板** 导出；
4. **调拨建议**仅占位，算法与「加入调拨」另开设计。

## 2. 已确认决策

| 项 | 选择 |
|----|------|
| 实现路径 | 方案 1：概览按当前页批量算网络规划指标 + 增强补货建议页 |
| 调拨 | 列与按钮灰显「待设计」，不落库、不算量 |
| 加入补货 | 写入/覆盖 `reorder_suggestions`（pending、未 superseded） |
| 预测日均销量 | 已发布销售预测前瞻日均（**不**走需求计划优先） |
| 规划日均 / 建议补货量 | 与规划详情同口径的网络 `avgDaily` / `suggestedQty` |
| 粒度 | 全网与「SKU×区域×平台」均展示；后两列数字一律 **网络口径** 并标注 |
| 加入交互 | 一键按建议量写入；同 SKU 待处理建议 **覆盖刷新** |
| 迅捷平台量 | 默认进「亚马逊备货量」；模板外平台并入亚马逊列并备注平台；区域写入备注 |
| 目的仓 | SKU 主数据默认仓；无则列表手填，导出前必填 |
| 导出默认 | 运输方式=`海运`；是否封样=`是`；是否免费=`否` |
| 标红平台校验 | **亚马逊备货量 / Shopify 填其中一个即可** |

## 3. 范围

### 3.1 做

- `AlertsPage` 新列与「加入补货」
- 告警列表 API enrichment（按页 skuId 批量网络规划）
- `POST` 从概览写入补货建议；打开真实 `PATCH`（取消 analysis-only 挡编辑）
- 补货建议列表可编辑迅捷相关字段
- 迅捷模板导出 + 必填校验
- 调拨 UI 占位

### 3.2 不做（本期）

- 调拨建议算法、`domestic_transfer`、加入调拨写库
- 区域×平台分摊后的独立建议量
- 本系统直连迅捷 API（仅文件导出）
- 夜间物化规划指标旁表（方案 2，可二期）

## 4. 用户流程

```text
库存概览（筛选/场景/grain）
  → 当前页批量 enrichment：预测日均 / 规划日均 / 建议补货量
  → 「加入补货」→ upsert reorder_suggestions（metrics.xunjie 草稿）
  → /pmc/suggestions 编辑平台量、目的仓、备注等
  → 「导出迅捷」→ xlsx/csv（模板列序）→ 人工导入迅捷
```

调拨：「建议调拨」显示「待设计」；「加入调拨」禁用。

## 5. 数据与口径

### 5.1 概览 enrichment 字段

| 字段 | 含义 | 来源 |
|------|------|------|
| `forecastAvgDaily` | 预测日均销量 | 已发布预测前瞻日均（跳过需求计划优先） |
| `planningAvgDaily` | 规划日均 | 网络规划 `avgDaily`（同 `SkuInventoryPlanningPage`） |
| `planningDemandSource` | 规划需求来源 tip | `demand_plan` / `forecast` / … |
| `suggestedQty` | 建议补货数量 | 网络规划 `suggestedQty` |
| `suggestedTransfer` | 建议调拨 | 恒 `null` |

复用：`inventory-planning-service` 网络 scope；预测日均单独走「仅预测」解析，与 `fallbackDaily`（含需求计划优先）区分。

区域×平台行：上述三列数字仍按该行 `skuId` 的 **网络** 结果填充；UI tip：「网络口径」。

### 5.2 性能

- 仅对**当前页**去重 `skuId` 批量计算
- 并发上限约 4～8；进程内短 TTL 按 `skuId` 缓存
- 单 SKU 失败 → 该行「—」，不失败整页

### 5.3 `reorder_suggestions` 写入

现有表字段足够；迅捷可编辑草稿落在 `metrics` jsonb：

```json
{
  "xunjie": {
    "amazonQty": 150,
    "ebayQty": null,
    "wayfairQty": null,
    "walmartQty": null,
    "overstockQty": null,
    "shopifyQty": null,
    "manomanoQty": null,
    "destWarehouse": "",
    "shipMethod": "海运",
    "contractDate": null,
    "sampleSealed": "是",
    "isFree": "否",
    "remark": "区域:美西; 平台:XXX 已并入亚马逊列"
  },
  "source": "inventory_alerts",
  "forecastAvgDaily": 1.0,
  "planningAvgDaily": 1.2
}
```

写入规则：

- 同 `skuId` + `status=pending` + `supersededAt IS NULL` → 更新数量/日期/reason/metrics；否则插入
- `suggestedQty` = 网络建议量；`suggestedDate` = 规划建议下单日（无则今天）
- `fulfillmentRegion` / `platform` 来自行上下文时写入行字段，并进入 `remark`
- 模板已有平台 → 对应 `*Qty`；**列表外平台** → `amazonQty` += 量，备注标明平台
- `warehouseCode` / `destWarehouse`：主数据默认目的仓（有则填）

## 6. API

| 方法 | 路径 | 说明 |
|------|------|------|
| （扩展）GET | `/api/alerts` | 列表项附带 §5.1 字段 |
| POST | `/api/reorder/suggestions/from-alert` | 加入补货 upsert |
| PATCH | `/api/reorder/suggestions/:id` | **真实更新**（替换现 `analysisOnlyResponse`）可改 `suggestedQty`、`warehouseCode`、`metrics.xunjie` |
| GET | `/api/reorder/suggestions/export-xunjie` | 按筛选或 `ids` 导出迅捷模板 |

权限：概览列表沿用 `inventory.alert`；`from-alert` / PATCH / 迅捷导出要求 `pmc.suggestion`。无补货建议菜单权限时，「加入补货」隐藏或点击 403。

## 7. 迅捷导出模板

列序（与业务导入表一致）：

1. 备选sku  
2. 亚马逊备货量  
3. ebay  
4. wayfair  
5. Walmart  
6. overstock  
7. Shopify  
8. manomano  
9. 目的仓  
10. 运输方式  
11. 合同周期  
12. 是否封样  
13. 是否免费  
14. 备注  

固定/默认：运输方式=`海运`；是否封样缺省=`是`；是否免费缺省=`否`。

**导出前校验（逐行）**

- 必填：备选sku、目的仓、运输方式、是否封样、是否免费  
- 平台量：`amazonQty` 与 `shopifyQty` **至少一个 > 0**  
- 失败：不生成文件，返回缺项清单（sku + 字段名）

## 8. UI

### 8.1 库存概览 `AlertsPage`

- 新列：预测日均销量、规划日均、建议补货数量、建议调拨（「待设计」）
- 操作：「加入补货」；「加入调拨」disabled + tip
- 建议量为 0 或「—」：仍可加入，toast/确认提示
- 成功 toast + 链到 `/pmc/suggestions?sku=`

### 8.2 补货建议 `ReorderSuggestionsPage`

- 展示并编辑 `metrics.xunjie` 字段（行内或抽屉）
- 「导出迅捷」按钮；校验失败展示可读列表
- 保留现有筛选 / 分页 / 商品范围

## 9. 错误处理

- enrichment 超时/异常：行级降级，日志记录 skuId
- from-alert / PATCH：409/400 明确文案（如 SKU 不存在）
- 导出校验失败：4xx + `errors: [{ skuCode, fields[] }]`

## 10. 验收

1. 全网与区域×平台均可见三列；后者 tip 标明网络口径  
2. 加入补货后建议列表可见；覆盖同 SKU pending 行  
3. 列表可改数量与目的仓并保存  
4. 导出列序与默认值正确；区域与并入平台出现在备注  
5. 仅亚马逊有量、Shopify 空 → 可导出；两者都空 → 拦截  
6. 调拨无写库、无算法  

## 11. 关键代码锚点

- `apps/web/src/pages/AlertsPage.tsx`
- `apps/web/server/routes/alerts.ts` / alert list services
- `apps/web/server/lib/inventory-planning-service.ts`
- `apps/web/src/pages/ReorderSuggestionsPage.tsx`
- `apps/web/server/routes/reorder.ts`（PATCH 现为 analysis-only）
- `packages/db/src/schema/reorder.ts`（`metrics` jsonb）

## 12. 后续（非本期）

- 调拨建议设计与「加入调拨」
- 区域×平台分摊建议量（原方案粒度 A）
- 规划指标夜间物化（方案 2）
