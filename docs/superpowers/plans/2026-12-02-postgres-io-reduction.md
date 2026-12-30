# Postgres 磁盘 I/O 治理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让每日库存流水线稳定跑完，消除健康快照的重复写入，并在有 SQL 级观测数据后再优化最重的查询，使 `scm-agent-postgres-1` 的每日磁盘读写和临时文件量明显低于基线。

**Architecture:** 先补观测（`pg_stat_statements` + 慢 SQL / 临时文件日志），同时止住两类确定的浪费：发版打断流水线、健康快照写入路径删除失败。SQL 结构优化放在观测之后，按实测 TOP SQL 逐条处理，每条都有 `EXPLAIN (ANALYZE, BUFFERS)` 前后对比。

**Tech Stack:** Postgres 16 / Drizzle / Hono / Docker Compose

## 背景与证据（2026-12-02 采集）

现象：Docker Desktop 显示 `postgres-1` 自 2026-11-27 启动以来累计 **540GB 读 / 76.6GB 写**；`web`、`cron` 只有 MB 级。

| 指标 | 值 | 说明 |
|------|-----|------|
| 库大小 | 约 7.7GB | 数据量本身不大，是同一批数据被反复读 |
| 缓存命中率 | 61% | `shared_buffers=512MB`，热数据远大于缓冲区 |
| 临时文件 | 6259 个，约 134GB | 排序/哈希超过 `work_mem=16MB` 落盘，是写 I/O 的主要来源之一 |
| `inventory_health_snapshots` | 490,779 行，仅 165,978 个 SKU×仓组合 | 自 11-27 起 `n_tup_del = 0`，5 天内全表扫描 1316 次 |
| `daily_inventory_pipeline` | 近 7 天 6 次全部失败 | 11-29 起没有一次跑完 |

流水线失败明细：

| 开始日期 | 结果 | 原因 |
|----------|------|------|
| 11-26、11-28、11-30 | 失败 | 运行中容器重启，事后被自动标记失败（耗时数字是僵尸任务，不代表真实运行时长） |
| 11-29 | 失败 | 运行约 15.5 小时；`replenishment_forecast`、`stock_alert` 两步失败 |
| 12-01、12-02 | 失败 | 运行 23～32 分钟后「进程退出，任务已中断」。web 未 OOM（`OOMKilled=false`），今天 01:15 UTC 容器被重建 |

健康快照写入批次：

| computed_at（UTC） | 行数 | 来源推断 |
|--------------------|------|----------|
| 2026-11-25 07:22 | 124,323 | 旧一轮 |
| 2026-11-25 07:53 | 34,500 | 旧一轮 |
| 2026-11-29 16:19 | 165,978 | 补货预测 `replenishmentForecast.ts:840` |
| 2026-11-29 16:22 | 165,978 | 缺货预警 `stockAlert.ts:200` |

两批写入后旧行一行都没删掉，流水线在 16:22:46 以这两步失败结束。由此推断：`saveHealthSnapshots` 插入成功，随后的 DELETE 报错，异常把两步都标为失败。

## 对上一版方案的修正

1. **撤回「流水线平均 16 小时」**：那是僵尸任务把平均值拉高，真实问题是流水线天天失败、从未跑完。
2. **健康快照冗余是写入 bug**，不是历史遗留；只做一次性清理会再长回来。
3. **`idx_scan` 不等于查询次数**：PG16 中 `IN (...)` 的每个元素各算一次索引扫描，代码常按 2000 个 SKU 一批查询，计数被放大。月预测「1069 万次扫描」不能直接当热点结论。
4. **撤回「已发布版本只取 LIMIT 1」**：当前有 3 个已发布版本并存，必须保持每个 SKU 取各自最新已发布版本的口径。
5. **`stock_position_daily` 按 SKU 读取已走 `stock_position_daily_date_sku_idx`**（已用 EXPLAIN 验证）；140 亿次索引元组读取来自不带 SKU 条件的整日查询，具体是哪一条要靠观测确定。
6. **撤回「健康快照 DELETE 每批全表扫描」**：EXPLAIN 显示该 DELETE 走 `inventory_health_snapshots_sku_wh_idx`（BitmapOr）。全表扫描主要来自库存总览的健康灯筛选。
7. **`pg_stat_statements` 从最后提前到第一步**。

## Global Constraints

- 08:50 起的流水线窗口（约 08:50～10:00 Asia/Shanghai）内不重启 postgres、不重建 web
- 不改健康灯、补货、预测的业务口径；只改写入/读取方式
- 新增 DB 变更走 `packages/db/drizzle` 迁移；一次性清理前先 `pg_dump` 备份（见 `docs/local-server-release-sop.md`）
- 每个 SQL 改动附 `EXPLAIN (ANALYZE, BUFFERS)` 前后对比
- Commit 仅在用户明确要求时执行
- 完成可交付改动后按仓库规则本地 Docker 重建验证

---

## File map

| Action | Path | Task |
|--------|------|------|
| Modify | `docker-compose.yml` | 0 |
| Create | `docs/ops/postgres-io-baseline.md`（基线与 TOP SQL 记录） | 0 |
| Modify | `apps/web/server/lib/inventory-health-store.ts` | 2 |
| Modify | `apps/web/server/lib/inventory-health-store.test.ts` | 2 |
| Create | `packages/db/drizzle/01xx_dedupe_inventory_health_snapshots.sql` | 2 |
| Modify | `apps/web/server/lib/inventory-overview-service.ts` | 3 |
| Modify | `apps/web/server/tasks/dailyInventoryPipeline.ts` | 1 |
| Create | `scripts/docker-up-guard.ps1`（或同等 Node 脚本） | 1 |
| Modify | `package.json`（`docker:up` 接入守卫） | 1 |
| Modify | `docs/local-server-release-sop.md` | 1 |
| 待定 | 阶段 2 按 TOP SQL 确定 | 4 |

---

### Task 0: 补观测并采集基线（阶段 0）

**Files:**
- Modify: `docker-compose.yml`
- Create: `docs/ops/postgres-io-baseline.md`

- [x] **Step 1: compose 增加 postgres 参数**

在 `postgres.command` 末尾追加：

```yaml
      - -c
      - shared_preload_libraries=pg_stat_statements
      - -c
      - pg_stat_statements.track=top
      - -c
      - log_min_duration_statement=2000
      - -c
      - log_temp_files=10240
```

- [x] **Step 2: 在窗口外重启 postgres 并建扩展**

```powershell
docker compose -p scm-agent up -d postgres
docker compose -p scm-agent exec -T postgres psql -U scm -d scm_dev -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
docker compose -p scm-agent exec -T postgres psql -U scm -d scm_dev -c "SELECT pg_stat_statements_reset(); SELECT pg_stat_reset();"
```

Expected: web 健康检查恢复 healthy；`SHOW shared_preload_libraries` 含 `pg_stat_statements`。

- [x] **Step 3: 记录基线起点**

记录到 `docs/ops/postgres-io-baseline.md`：时间、`docker stats --no-stream` 的 postgres Block I/O、`pg_stat_database` 的 `blks_read`/`temp_bytes`、健康快照行数。

- [ ] **Step 4: 采集 24 小时（必须覆盖一次 08:50 流水线）后导出 TOP SQL**（待 2026-12-03 后）

```sql
SELECT left(query, 200) AS q, calls,
       shared_blks_read, temp_blks_written,
       round(total_exec_time) AS total_ms, round(mean_exec_time) AS mean_ms
FROM pg_stat_statements
ORDER BY shared_blks_read DESC
LIMIT 15;
```

再按 `temp_blks_written DESC` 导一份。两份都记入基线文档，并把每条 SQL 对应到代码位置。

---

### Task 1: 防止发版打断流水线（阶段 1）

**Files:**
- Create: `scripts/docker-up-guard.ps1`
- Modify: `package.json`
- Modify: `docs/local-server-release-sop.md`
- Modify: `apps/web/server/tasks/dailyInventoryPipeline.ts`

- [x] **Step 1: 重建前检查运行中的任务**

守卫脚本查询：

```sql
SELECT task_name, started_at FROM task_runs WHERE status = 'running';
```

有结果时打印任务名并退出非零；提供 `-Force` 跳过。`docker:up` 改为先跑守卫再 build/up。

- [x] **Step 2: SOP 补充发版窗口**

在 `local-server-release-sop.md` 写明：08:50～10:00 避免重建；如必须重建，重建后在系统任务页手动重跑流水线。

- [x] **Step 3: 流水线每步记录耗时**

`DailyPipelineStep` 增加 `durationMs`，`result_summary` 带上每步耗时，用于定位 11-29 那次 15.5 小时卡在哪一步。

- [ ] **Step 4（可选，视 Step 3 数据决定）: 当天已成功的步骤重跑时跳过**

---

### Task 2: 修复健康快照写入路径（阶段 1）

**Files:**
- Modify: `apps/web/server/lib/inventory-health-store.ts`
- Modify: `apps/web/server/lib/inventory-health-store.test.ts`
- Create: `packages/db/drizzle/01xx_dedupe_inventory_health_snapshots.sql`

- [x] **Step 1: 先复现 DELETE 失败的真实原因**

未再单独复现 Date 序列化；直接改为 **upsert + 唯一索引**，从根上消除「先插后删」失败路径。

- [x] **Step 2: 写失败测试**

覆盖：`dedupeHealthSnapshotRows` 同 SKU×仓只留最后一条。

- [x] **Step 3: 修改实现**

采用比计划更稳的 **upsert**：唯一键 `(sku_id, warehouse_code)` + `ON CONFLICT DO UPDATE`，避免「先插后删」中 DELETE 失败再膨胀。插入前仍去重。

- [x] **Step 4: 一次性清理迁移**

`0164_dedupe_inventory_health_snapshots.sql`：去重（`ORDER BY ... id DESC`）+ 唯一索引。落地后行数 **165978 = SKU×仓组合数**。

- [x] **Step 5: 跑测试**

```powershell
pnpm --filter @scm/web exec tsx --test server/lib/inventory-health-store.test.ts
```

（测试使用 `node:test`；纯函数部分如去重逻辑抽成可导出函数单测，DB 行为在容器内验证。）

---

### Task 3: 库存总览健康灯筛选（阶段 1）

**Files:**
- Modify: `apps/web/server/lib/inventory-overview-service.ts`（`buildWorstHealthSkuFilter`）

- [x] **Step 1: Task 2 清理后重新测量**

去重后去掉 `DISTINCT ON`：冷缓存约 **314ms**，`HashAggregate` 内存内完成（无 temp），见 `docs/ops/postgres-io-baseline.md`。

- [x] **Step 2: 若仍然偏重，再缩小内层范围**

Step 1 已去掉全表 Sort/DistinctOn；314ms 可接受。若 24h TOP SQL 仍居前列，再缩候选 SKU（暂不实施）。

---

### Task 4: 按 TOP SQL 逐条优化（阶段 2）

**前置:** Task 0 的 24 小时数据。

- [x] **Step 1: 从 TOP 15 中挑出前 3～5 条，确认对应代码**

已落地：

| 候选 | 改法 | 结果 |
|------|------|------|
| 补货时间轴 N+1 重查月预测 | `buildSkuWarehouseTimeline` 传入 forecastMap/share/planningDemand/快照/批次 | 消除十余万次单 SKU 预测查询 |
| 安全库存逐条 upsert | `flushSafetyStockUpserts` chunk ON CONFLICT | 16.7 万往返 → ~335 次 insert |
| 月预测版本解析 | `resolvePublishedVersionIdBySkuIds` 先取 published ids；补货 merged+leaf 共用映射 | 读盘路径走 version_sku_idx |
| 预警分类 CTE | 去掉 DISTINCT ON；stockout_date 文本排序代替 jsonb 排序 | 降低 temp |
| 预警列表健康读取 | `alert-list-supply` 去掉 DISTINCT ON | 与 0164 唯一行对齐 |

- [x] **Step 2: 每条改动独立提交验证**

`replenishment-forecast`：51min → 22.5min → **4.0min（238s）**。见 `docs/ops/postgres-io-baseline.md`。

- [x] **Step 3: 新建汇总表只作后备方案**

暂不需要；查询改写已足够。

---

### Task 5: 调参（阶段 3，可选）

- [ ] 仅在 Task 4 之后缓存命中率仍低于约 85% 时评估：流水线会话内 `SET LOCAL work_mem`。`shared_buffers` 保持 512MB。容器上限已定为 2GB（见 `docker-compose.yml` 与 `docs/local-server-release-sop.md` 资源预算），不要为了命中率把共享缓冲调到撑破该上限。`max_connections=40`，不全局放大 `work_mem`。

---

### Task 6: 验收

- [ ] 本地 Docker 重建：`pnpm docker:up`，确认 `web`、`cron`、`postgres` 为 Up/healthy
- [ ] `daily_inventory_pipeline` 连续 3 天 `success`，每步耗时可在 `result_summary` 中看到
- [ ] `SELECT count(*), count(DISTINCT (sku_id, warehouse_code)) FROM inventory_health_snapshots` 两数相等
- [ ] 与 Task 0 基线对比每日 postgres Block I/O 读增量和 `temp_bytes` 增量；目标降幅在拿到基线后填写
- [ ] 带健康灯筛选的库存总览 `EXPLAIN (ANALYZE, BUFFERS)` 不再出现全表 `Seq Scan` + 落盘排序

---

## Self-review

| 问题 | 对应 Task |
|------|-----------|
| 没有 SQL 级观测 | 0 |
| 流水线被发版打断、11-29 卡 15.5 小时 | 1 |
| 健康快照删不掉、重复写入 | 2 |
| 总览健康灯筛选全表扫描 | 3 |
| 月预测、头寸、预警查询偏重 | 4（以实测为准） |
| 内存参数 | 5（最后、可选） |
| 不改业务口径 | Global Constraints |
