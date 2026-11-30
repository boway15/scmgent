# 逻辑项目组 + 类目源键映射权限

日期：2026-11-27  
状态：已实现

## 目标

引入独立的**逻辑项目组**主数据，以及「商品主数据完整类目 `skus.category` → 逻辑项目组」映射。合并/改号时**不改**商品类目；权限与行级过滤按逻辑组解析（展开为类目路径）。

## 三层模型

| 层 | 存储 | 合并时 |
|----|------|--------|
| 类目 | `skus.category`（完整路径，映射键规范化为 `/`） | 不变 |
| 逻辑项目组 | `project_groups`（名称可维护） | 二组 `merged` → 一组；映射改指目标 |
| 权限 | `user_data_scopes.value` = 逻辑组 `code` | 配一组即可看见原二组类目下 SKU |

```text
skus.category (完整类目，主数据)
        ↓
project_group_source_maps.source_key
        ↓
project_groups (逻辑项目组，可增删改合并)
        ↓
user_data_scopes / 行级过滤
```

映射/合并/删除后自动清理权限缓存；「刷新未分配类目」仅重算未挂组类目列表，不再自动建组。

## 数据模型

### `project_groups`

- `code` varchar(200) UNIQUE — 权限键；**系统自动生成**三位编号，自 `100` 起递增（不可手工改）
- `name` varchar(200) — 展示名（新建时必填）
- `status`：`active` | `merged` | `disabled`
- `merged_into_id` — 合并后指向目标组
- **删除**：去掉该类目映射（类目回到「未分配」），清理 `user_data_scopes` 中该 code，再删组

### `project_group_source_maps`

- `source_key` UNIQUE = 规范化后的完整 `skus.category`（`/` 分隔）
- `project_group_id` → 逻辑组
- 一源键一组；一组可多源键；无映射类目展示为「未分配项目组」

### 权限语义（不变）

- `super_admin` / 无 `user_data_scopes` 行 → 全可见
- 有配置 → restricted；空交集 → 空结果
- 未映射源键对 restricted 用户不可见

## 解析

1. 用户 scope → 逻辑 `code[]`
2. 展开：maps 指向该组（含已 merge 链解析到 active）的全部 `source_key`
3. SQL：`skus.project_group IN (source_keys)`

## 合并 API

`POST /api/project-groups/:id/merge` `{ targetId }`：

1. 源 maps 改指目标
2. 源 `status=merged`，`merged_into_id=target`
3. scopes 中源 code 改为目标 code（去重）
4. 清 data-scope 缓存

## 管理 UI

- `/system/project-groups`：新建（仅名称，编号自动）、删除、类目映射、合并、「未分配项目组」列表
- `/system/users` 数据范围：选 active 逻辑组 code（不再直接勾选 SKU 源键）

## Bootstrap

迁移对 `DISTINCT skus.project_group` 建 active 组（`code=name=source_key`）+ identity map；已有 scopes 若已是源键字面量则无需改写即可继续生效。

## 非目标

- 不改品类解析；无 SKU 行级 override
- 不强制统一季节表维度候选
- 历史快照仍可保留源键维度；权限以逻辑组为准

## 验收

1. 源键 A、B → 逻辑 G1；用户仅 G1 → 两源键 SKU 可见
2. G2 并入 G1 后类目与 `skus.project_group` 不变；G1 权限可见原 G2 源键；G2 不在权限候选
3. 未映射源键对 restricted 不可见
4. super_admin / 无 scope 行全可见
