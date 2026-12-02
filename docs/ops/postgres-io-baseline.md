# Postgres I/O 基线

用于 `docs/superpowers/plans/2026-12-02-postgres-io-reduction.md` 的观测记录。

## 基线起点

| 字段 | 值 |
|------|-----|
| 记录时间 | 2026-12-02 10:28 Asia/Shanghai（postgres 已启用 `pg_stat_statements` 并 reset） |
| postgres Block I/O | `8.19kB / 229kB`（容器刚 recreate，累计从零附近起算） |
| `blks_read`（scm_dev，reset 后） | 76991（含健康筛选 EXPLAIN 冷读） |
| `temp_bytes` | 0 |
| `inventory_health_snapshots` 行数 | **165978**（迁移 0164 去重后） |
| SKU×仓去重行数 | **165978**（两数相等） |

### 健康灯筛选（Task 3 测量）

去重后、去掉 `DISTINCT ON` 的聚合（`healthStatuses=red` 形态）：

- Execution Time ≈ **314 ms**（冷缓存）
- `Seq Scan` 165978 行；`HashAggregate` **Batches: 1 Memory Usage: 2833kB**（**无临时文件落盘**）
- 对比去重前：全表约 49 万行 + Sort + DistinctOn，易触发 temp_files

结论：暂不强制再缩候选 SKU；若 24h TOP SQL 仍把该语句顶到前列，再做 Task 3 Step 2。

## 手工重跑验证（2026-12-02 10:33～11:30 Asia/Shanghai）

| 项 | 结果 |
|----|------|
| task_run | `884d1d03-…` **success**（约 56.6 分钟） |
| result_summary | `supply_lot_sync:ok:6s; stock_position_build:ok:21s; stock_position_compare:ok:38s; inventory_sales_cube:ok:10s; replenishment_forecast:ok:3079s; stock_alert:ok:242s; purchase_follow_up:ok:0s` |
| 健康快照 | **167823 = 167823**（upsert 未再叠历史；行数略增因新增 SKU×仓） |
| 本轮 postgres Block I/O | 约 **606MB 读 / 7.67GB 写** |
| 库内 temp_bytes（reset 后累计） | 约 **1.8GB** |
| 缓存命中率 | **89.0%**（优化前长期约 61%） |

瓶颈：**`replenishment_forecast` 占 ~51 分钟**（3079s）。

## TOP SQL（按 shared_blks_read，本轮后快照）

```sql
SELECT left(query, 200) AS q, calls,
       shared_blks_read, temp_blks_written,
       round(total_exec_time) AS total_ms, round(mean_exec_time) AS mean_ms
FROM pg_stat_statements
ORDER BY shared_blks_read DESC
LIMIT 15;
```

| # | query 摘要 | calls | shared_blks_read | temp_blks_written | 代码位置 |
|---|------------|-------|------------------|-------------------|----------|
| 1 | `resolvePublishedVersionId` 形态：`sales_forecast_monthly` × `published` versions DISTINCT | 55 | 624740 | 0 | `forecast-published-resolve.ts` |
| 2 | `open_alert_skus` + health/lots CTE（预警分类） | 5 | 596518 | **192970** | `alert-action-index.ts` |
| 3 | `INSERT … inventory_health_snapshots` upsert | 670 | 216640 | 0 | `inventory-health-store.ts` |
| 4 | `DISTINCT ON` health + metrics（列表供给） | 2～3 | ~190k～204k | ~13k～18k | `alert-list-supply.ts` / 同类 |

## TOP SQL（按 temp_blks_written）

| # | query 摘要 | calls | temp_blks_written | 代码位置 |
|---|------------|-------|-------------------|----------|
| 1 | 预警分类 `WITH open_alert_skus …` | 5 | **192970** | `alert-action-index.ts` |
| 2 | `DISTINCT ON` health + metrics | 3 | 17755 | 健康快照取最新 |
| 3 | 同上另一形态 | 2 | 13271 | 同上 |

→ 下一刀优先：**预警分类 CTE 临时文件** + **月预测 published 版本解析读盘**（Task 4）。

## Task 4 验证（2026-12-02 下午）

| 轮次 | 任务 | 耗时 | 说明 |
|------|------|------|------|
| 优化前（流水线内） | replenishment_forecast | **3079s（~51min）** | 时间轴未复用 forecast；安全库存逐条 upsert |
| Task4 半程 | replenishment-forecast 单独 | **22.5min** | 已复用 forecast/快照/批次；安全库存仍约 16.7 万次往返 |
| Task4 完成 | replenishment-forecast 单独 | **238s（4.0min）** | + 安全库存 chunk upsert（335 次 insert 替代 16.7 万） |

相对优化前：**约 13×**（51min → 4min）。

## Task 4 验证（2026-12-02）

| 轮次 | 任务 | 结果 | 耗时 | 说明 |
|------|------|------|------|------|
| 改造前（全流水线内） | replenishment_forecast | ok | **3079s (~51min)** | 时间轴未传 forecastMap，SKU×仓 N+1 |
| Task4-1 后 | replenishment_forecast 单独重跑 `ffe94289` | success | **22.5 min** | 时间轴复用预加载；月预测刷屏消失 |
| Task4-2 | safety_stock 批量 upsert `5057f787` | success | **4.0 min** | manual 预加载 37 次 + upsert 335 次（原约 6.5 万×2） |

## 验收对比

| 指标 | 本轮实测 | 备注 |
|------|----------|------|
| 流水线成功 | 是（近 7 天首次） | 此前连续 failed |
| 健康快照无冗余 | 是 | total == sku_wh |
| Block I/O 读 | ~606MB / 轮 | 旧容器曾累计 540GB / 5 天，口径不同不可直接相除 |
| `temp_bytes` | ~1.8GB / 轮 | 主要来自预警分类 CTE |
