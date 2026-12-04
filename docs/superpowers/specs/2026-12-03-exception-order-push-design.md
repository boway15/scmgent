# 异常订单飞书推送

日期：2026-12-03  
状态：实现中  

页面：`/logistics/exception-push`  
任务：`POST /api/tasks/exception-order-push`

## 1. 目标

从飞书 Base「异常订单跟进」已同步的场景表读取异常订单，按可配置条件编排识别场景，合并推送到飞书群或个人；测试阶段统一改写到「迅捷订单&时效测试」群，正式上线后按规则逐条切真实群。

结案仍在飞书多维表格（「处理中 / 已处理」按钮 + `订单处理情况`），scm-agent 不重建订单系统。

## 2. 已确认决策

| 项 | 选择 |
|----|------|
| 路径 | 自建 cron→worker 读飞书表发 IM，不用 aily / 多维表格自动化主路径 |
| 测试群 | `迅捷订单&时效测试` / `oc_f2e840f7dfc2d76f509afada56d3453d`；全局测试模式默认开 |
| 一期启用 | 未匹配物流、其他异常、新包裹、海外包裹推送失败、负毛利 |
| 一期停用预置 | 未匹配仓库、尺寸异常（规则 seed，`run_mode=disabled`） |
| 负毛利拆群 | 按 `二级团队` **精确匹配**；未匹配不发送，记未匹配清单 |
| 通讯录 | 同步机器人所在群 + `users.feishu_user_id` + 手动补录 open_id |
| 消息 | 飞书交互卡片；脱敏（无买家电话/地址/邮箱） |
| Base | `RrAJbqFEPaL4dSsCA4ecJPz6nJc` |

## 3. 数据流

```
cron */15 → POST /api/tasks/exception-order-push
  → 筛选到期规则
  → 按表拉取飞书（同轮同表只拉一次）
  → 派生字段 enrich
  → Filter AST + first_match / independent
  → 静态或 by_field 路由
  → 测试模式改写 receive_id
  → ledger 冷却去重
  → 合并卡片发送
  → 写 ledger + logs
```

## 4. 数据模型

- `exception_push_settings`：全局配置
- `feishu_push_targets`：群/人缓存
- `exception_push_rules`：规则与编排
- `exception_push_ledger`：去重冷却
- `exception_push_logs`：发送审计

## 5. 派生字段

| 字段 | 口径 |
|------|------|
| `_processing_status` | 空 → `待处理` |
| `_is_locked` | true/是/1 → true |
| `_qty_num` 等 | 文本转数值 |
| `_has_in_transit` | 在途海外仓非空或含「在途-海外仓」 |
| `_other_warehouse_has_stock` | 同 SKU 同区域他仓可用 ≥ 数量（新包裹） |
| `_self_clear_mismatch` | 自清账号清单不一致（新包裹） |
| `_row_url` | 飞书表记录链接 |

## 6. 一期规则摘要

1. **未匹配物流** `first_match`：TEMU → 面单；东莞 → 客服；其余 → 物流；interval 30m  
2. **其他异常** `first_match`：偏远三类 → 物流；其余 → 客服  
3. **新包裹** `first_match`：锁定有库→客服；他仓有货→物流；自清不一致→物流；有在途→客服；无货→客服  
4. **海外包裹失败** `first_match`：缺面单/Wayfair → 运营；其余 → 物流  
5. **负毛利** `by_field=二级团队`；每天 10:00 / 16:00  

全部默认 `run_mode=test`。

## 7. 非目标

- 不在 scm-agent 内改迅捷订单状态  
- 不把整张异常订单镜像进 Postgres（仅 settings/rules/ledger/logs）  
- 不做邮箱/手机号批量查 open_id API  
