# 数据权限：未分配为空，显式全部

日期：2026-12-09  
状态：已实现

## 目标

项目组数据权限区分三种状态：

- **未分配**：看不到按项目组过滤的业务数据。
- **全部**：不按项目组限制。之后新增的逻辑项目组、类目映射、SKU 不用再改这个人的权限。
- **指定项目组**：只看这些逻辑项目组展开出的类目。组内后来新增的类目和 SKU 自动可见；新的逻辑项目组不可见，直到再次分配。

## 已确认决策

- 「全部」不存成当时的项目组编号清单，存保留值 `*`。查询时不加类目条件。
- 没有任何 `project_group` 行 = 未分配 = 空数据。不再把「没有行」当成全部。
- 上线回填：当前没有权限行、因而能看全部数据的**非超级管理员**，各插入一行 `*`。上线后由管理员再改成指定范围或清空。
- 超级管理员仍按角色旁路，不读这张表，始终不限制。回填不给超级管理员插行。
- 已有指定项目组的人不动。

当前库（回填前）大致是：`pmc_planner` 1 人、`pending` 3 人、`logistics` 1 人、`viewer` 1 人没有权限行；`pmc_planner` 另有 1 人已指定项目组；`super_admin` 2 人不回填。

## 数据

沿用 `user_data_scopes`，`dimension = project_group`。

| 行 | 含义 |
| --- | --- |
| 无行 | 未分配 |
| `value = *` | 全部。`*` 不是 `project_groups.code`，保存时单独放行 |
| 若干逻辑项目组 code | 指定范围。与 `*` 不能同时存在 |

`*` 定义为常量 `DATA_SCOPE_ALL = '*'`。

## 查询

`getUserProjectGroupScope`：

1. 无用户、或角色是 `super_admin`：`{ mode: 'all' }`。
2. 权限值里含 `*`：`{ mode: 'all' }`。忽略同行的其它编号（正常保存不会写出这种组合）。
3. 没有任何行，或展开后没有类目：`{ mode: 'restricted', categoryKeys: [] }`。现有 `skuProjectGroupCondition` 对空类目返回 `false`，列表为空。
4. 其它：维持现在的逻辑编号展开。

缓存键仍是用户 id，保存时继续 `clearDataScopeCache`。权限变更后最多 60 秒生效；回填发生在发布重启时，缓存是空的。

不改各业务 SQL。预测、库存、商品、需求计划已经调用 `getUserProjectGroupScope` / `skuProjectGroupCondition`。

## 用户管理

仅超级管理员，沿用现有接口。

`GET/PUT /api/users/:id/data-scopes` 的 `mode`：

- `unset`：无行
- `all`：只有 `*`
- `restricted`：项目组编号列表

PUT body：`{ mode: 'unset' | 'all' | 'restricted', projectGroups?: string[] }`。

- `all`：删掉该用户的 `project_group` 行，插入 `*`。忽略 `projectGroups`。
- `unset`：删掉该用户的 `project_group` 行，不插入。
- `restricted`：校验编号都是启用中的逻辑项目组，再整表替换。空数组按 `unset` 处理，不按全部。

`replaceUserProjectGroupScopes` 今天把空数组写成「删除所有行 = 全部」。改为空数组 = 未分配。全部走单独分支写 `*`。

页面文案：

- 未分配：看不到项目组数据。
- 全部：含以后新增的项目组。
- 「设为全部」提交 `mode: 'all'`。
- 「清空」提交 `mode: 'unset'`，不再表示看全部。

## 回填

发布步骤里执行一次，可重复跑：

```sql
INSERT INTO user_data_scopes (user_id, dimension, value)
SELECT u.id, 'project_group', '*'
FROM users u
JOIN roles r ON r.id = u.role_id
WHERE r.code <> 'super_admin'
  AND NOT EXISTS (
    SELECT 1 FROM user_data_scopes s
    WHERE s.user_id = u.id AND s.dimension = 'project_group'
  );
```

已有任意 `project_group` 行的用户不会被改成全部。

## 非目标

- 不按角色默认「全部」。管理层靠显式 `*`。
- 不改超级管理员旁路。
- 不把版本页头、准确率诊断、数量合计改成按权限计数。那是另一件事。
- 不改菜单权限。没菜单的人仍然进不了页面。

## 验收

- 回填后的未分配账号（现有那 6 人）仍能看到与现在相同的项目组数据。
- 新注册、且没有数据权限行的账号，预测详情、商品主数据等按项目组过滤的列表为空。
- 将某人设为全部后，新建逻辑项目组并映射类目，无需再改该用户，刷新后可见。
- 将某人从全部改为指定项目组，只能看到这些组；清空后列表为空。
- 超级管理员不配 `*` 也能看全部。
