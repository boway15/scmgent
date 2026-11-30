# 库存查询：逻辑项目组筛选 + 权限裁剪

日期：2026-11-27  
状态：已实现  
范围：菜单「库存查询」全部 Tab（`/inventory/overview`）及相关列表 / 导出 / 详情 / 抽屉 API

## 1. 目标

1. 库存查询相关数据（含库存概览/周转）**支持按项目组查询**。
2. 项目组下拉**只展示当前用户权限范围内**的逻辑项目组。
3. 列表、KPI、导出、详情/抽屉在「用户 data-scope」之上，再叠加所选项目组筛选；越权不可见。

## 2. 决策摘要（已确认）

| 项 | 选择 |
|----|------|
| 范围 | 库存查询全部 Tab（B）+ 补齐相关 API data-scope（C） |
| 筛选共用 | URL 共用（`projectGroups`），切 Tab 保留 |
| 选项身份 | 逻辑项目组（`project_groups.code` / `name`），与用户数据范围配置一致 |
| 多选语义 | 可多选；不选 = 权限内全部 |
| 实现路径 | 壳层/各 Tab 读同一 URL + 后端统一「逻辑 code ∩ 权限」 |

关联：`2026-11-27-logical-project-group-mapping-design.md`（逻辑组 + 类目映射 + `user_data_scopes`）。

## 3. 整体架构

```text
URL ?projectGroups=100,101&tab=turnover
        │
        ├─ 前端：各 Tab 读同一 projectGroups；下拉仅可见逻辑组
        │
        └─ 各库存 API
             1) resolveRequestProjectGroupScope（权限）
             2) 逻辑 code → expandLogicalCodesToCategoryKeys
             3) 与 scope.categoryKeys 取交 → 过滤列表/KPI/导出/详情
```

### 不做

- 不改三类库存权威口径与规划算法
- 不改「系统设置 → 用户」权限配置入口
- 本期不纳入存销分析、补货规划等非「库存查询」菜单页
- 不改项目组映射表结构

## 4. URL 与 UI

### 4.1 URL

- 参数：`projectGroups`，逗号分隔逻辑 code（例：`?projectGroups=100,101`）
- 与现有 `tab=`、各 Tab 自有查询参数并存
- **修正 `TabbedPage`**：切页签时保留非 `tab` 的 query（至少保留 `projectGroups`）；禁止再 `setSearchParams({ tab })` / `{}` 清空其它参数

### 4.2 选项 API

- `GET /api/me/project-groups?q=`（需登录；具备库存查询相关菜单即可）
- 响应：`{ items: Array<{ code: string; name: string }> }`
- 行为：
  - `scope.mode === 'all'`（含超管 / 无配置）：全部 active 逻辑组（支持 `q` 搜索）
  - `restricted`：仅 `scope.groups` 对应的 active 逻辑组

### 4.3 控件

- 位置：各 Tab 主内容工具条（与关键词等同行），不单独占页头大卡
- 组件：复用 `ProjectGroupSearchSelect`，库存查询场景选项源改为 `/api/me/project-groups`（展示 name，值用 code）
- 文案：`项目组（可多选，不选为全部）`
- 变更 → 写 URL → 触发列表/KPI/导出重查；清空则移除 `projectGroups`
- 与 `ProductScopeSwitch`（正配件）正交，互不覆盖

### 4.4 越权 URL

- 前端选项不展示无权组
- 后端对请求 code 与权限取交；无法识别或无权 code 丢弃；交集为空 → 空结果（不 500）

## 5. 后端过滤

### 5.1 统一语义

在 `data-scope`（或紧邻模块）提供「逻辑 code 筛选 ∩ 用户 scope → 类目条件」helper：

1. `resolveRequestProjectGroupScope`
2. 解析 `projectGroups` 为逻辑 code[]（可空）
3. `expandLogicalCodesToCategoryKeys(codes)` → 类目集合
4. 与 `scope.categoryKeys` 取交（`mode=all` 不裁权限侧）
5. 无显式筛选 → 仅权限条件；有筛选且交集空 → `empty`

现有按 `skus.project_group` **中间段字面量**直比、且假定请求已是中间段的路径（如 overview / `applyProjectGroupFilter` 部分用法）在本期改为：**请求为逻辑 code，过滤键为完整类目（映射展开）**，避免 code 对不上中间段。

分仓明细等已支持 `projectGroups` 查询参数的接口：参数语义切换为逻辑 code（与 URL 一致）。

### 5.2 Tab × API 覆盖

| Tab | 列表/KPI | 导出 | 详情/抽屉 |
|-----|----------|------|-----------|
| 库存周转 | overview | overview export | SKU 详情同 scope+筛选 |
| 分仓明细 | inventory query | 对应导出 | 行级 SKU 校验 |
| 库存明细 | pools 汇总/批次 | 导出 | 抽屉按 skuId 校验 |
| 调拨明细 | transfer-detail | 若有导出一并 | — |
| 未定仓 | unallocated | 若有 | — |
| 全链库存 | procurement-ops | export | — |

每条路径：权限 scope 必挂；有 `projectGroups` 时再叠筛选。

### 5.3 审计补洞（C）

- 扫上述路由 + `download-exporters` 中对应导出：缺 `resolveRequestProjectGroupScope` 的补齐
- 单测：`restricted` 越权 code → 空；空选 → 仅权限内；`all` + 选组 → 只按选中组

## 6. 落地文件（实现时可微调）

| 层 | 文件 |
|----|------|
| 壳层/URL | `TabbedPage.tsx`；共享读 URL 的 hook（可选）；`InventoryMergedPages.tsx` 若需壳层控件 |
| UI | 六个库存查询页 + `ProjectGroupSearchSelect` |
| API client | `api.ts`：`/api/me/project-groups`；各 inventory 请求带 `projectGroups` |
| 后端 | `data-scope.ts`、me/project-groups 路由、overview/query/pools/transfer/unallocated/procurement-ops 及 exporters |
| 测试 | data-scope / overview / 至少一个列表路由的交集用例 |

## 7. 验收

1. 受限用户：下拉只有权限内逻辑组；列表/KPI/导出不含他组 SKU  
2. 多选后仅所选组（映射类目）数据；切 Tab 参数仍在  
3. 清空筛选 = 权限内全部；URL 去掉 `projectGroups`  
4. URL 掺无权 code：不报错，按有效交集（可为空）  
5. 超管/无限制：下拉全部 active；筛选与空选符合 §4  
6. `TabbedPage` 切签不再清空 `projectGroups`  
7. 六 Tab 列表与已有导出均过 scope+筛选；直链越权 SKU 详情/抽屉 404 或空  

## 8. 实现后

- 本地 Docker 重建（`pnpm docker:up` 或仅 `web`）后刷新验证
