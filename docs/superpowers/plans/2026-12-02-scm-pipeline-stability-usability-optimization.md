# 供应链全链路稳定性、合理性与易用性系统优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改变核心业务口径的前提下，消除每日库存流水线的重复重算、统一任务互斥与超时回收、建立前置就绪门禁与全局数据新鲜度提示，并推进库存查询分层减负、基础建设动作闭环与批处理进程解耦。

**Architecture:** 分三阶段推进——Phase 1 聚焦确定性冗余止血与任务稳定性（流水线共享健康度上下文、统一长任务锁与超时回收、日表清理定时化）；Phase 2 建立链路依赖与可观测性（前置源就绪门禁、全局数据新鲜度状态条、飞书 Digest 未映射主动告警）；Phase 3 提升一线易用性与系统演进（库存查询 6 Tab 分层、区域映射与规则中心动作闭环、批处理 Worker 容器拆分与预测生效视图收敛）。

**Tech Stack:** React / TypeScript / Hono / Drizzle / Postgres 16 / Docker Compose / supercronic

---

## 背景与评估结论（2026-12-02 全链路评审）

本次评审覆盖「历史销量拉取 → 销售预测 → 库存同步 → 库存看板/概览 → 补货建议」全链路及「区域/站点映射、规则中心、定时调度」基础建设，结合 `docs/superpowers/plans/2026-12-02-postgres-io-reduction.md` 中已完成的基础止血工作（健康快照 upsert 唯一约束、发版防打断守卫、部分 N+1 查询治理），梳理出以下待治理问题：

| 维度 | 现状问题 | 涉及模块/文件 |
|------|----------|---------------|
| **合理性** | `daily_inventory_pipeline` 中 `supply_lot_sync` 被重复执行 3 次；`replenishment_forecast` 与 `stock_alert` 各自全量算、写约 16.6 万行 `inventory_health_snapshots` | `dailyInventoryPipeline.ts`、`replenishmentForecast.ts`、`stockAlert.ts` |
| **合理性** | 飞书拉取与 `08:50` 流水线仅靠固定分钟硬错峰，无上下游就绪门禁 | `deploy/cron/crontab`、`dailyInventoryPipeline.ts` |
| **合理性** | 月预测与周需求计划双轨并存，且多已发布版本并存导致下游查询扇出高 | `forecast-published-resolve.ts`、`demand-plan-resolve.ts` |
| **稳定性** | 定时任务锁与超时回收策略不统一（如 `inventory_sales_cube_rebuild` 缺超时回收）；`sales-history-maintenance` 未挂入定时调度 | `routes/tasks.ts`、`lib/task-runs.ts`、`deploy/cron/crontab` |
| **稳定性** | 批处理任务与在线 HTTP 共用 `web` 容器与连接池（`DB_POOL_MAX=10`），发版易打断长任务 | `docker-compose.yml`、`packages/db/src/client.ts` |
| **稳定性** | `server/index.ts` 中 `regionMappingRoutes` 存在重复 import 与重复挂载 | `apps/web/server/index.ts` |
| **易用性** | 业务页缺少全局「数据新鲜度与流水线状态条」，无法直观判断当日数据是否就绪或回退昨快照 | `PlanningDashboardPage.tsx`、`InventoryMergedPages.tsx`、`ReorderSuggestionsPage.tsx` |
| **易用性** | 「库存查询」平铺 6 个 Tab，日常视图与底层对账源表混杂；区域映射保存/规则生效后缺一键联动引导 | `InventoryMergedPages.tsx`、`RegionMappingPage.tsx`、`RuleCenterPage.tsx` |

## 量化验收目标

| 指标 | 基线 | 目标 |
|------|------|------|
| 每日流水线耗时与健康快照写入 | 补货与预警各算/写一次 16.6 万行 | 流水线总耗时下降 **40%+**；`inventory_health_snapshots` 每日写入减半 |
| 流水线成功率 | 近 7 天多次中断/失败 | 连续 **14 天 100% 跑完**，零僵尸 `running` 阻塞 |
| 数据可信度可视 | 需进管理员定时任务页排查 | 看板/库存/补货顶部统一显示当日新鲜度与 `partial` 降级提示 |
| 区域映射漏配发现 | 业务看报表异常后被动发现 | 每日飞书 Digest 主动通报未映射站点/仓库数 |

## Global Constraints

- **业务口径零漂移**：Phase 1 流水线去重必须对比改造前后同一批 SKU 的 `inventory_health_snapshots`、`reorder_suggestions`、`stock_alerts` 输出，确认 diff 为 0。
- **生产发版窗口**：每日 `08:50～10:00`（Asia/Shanghai）流水线窗口内不重启 `postgres`、不重建 `web`。
- **增量交付**：每完成一个可交付 Task，补齐对应单测，并在窗口外执行本地 Docker 重建验证。
- **衔接现有计划**：Postgres 24 小时 `pg_stat_statements` TOP SQL 采集与慢 SQL 优化继续沿用 `docs/superpowers/plans/2026-12-02-postgres-io-reduction.md`（Task 0 Step 4 / Task 4）。

---

## File Map

| Phase | Action | Path |
|-------|--------|------|
| Phase 1 | Modify | `apps/web/server/tasks/dailyInventoryPipeline.ts` |
| Phase 1 | Modify | `apps/web/server/tasks/replenishmentForecast.ts` |
| Phase 1 | Modify | `apps/web/server/tasks/stockAlert.ts` |
| Phase 1 | Modify | `apps/web/server/tasks/dailyInventoryPipeline.test.ts` |
| Phase 1 | Modify | `apps/web/server/lib/task-runs.ts` |
| Phase 1 | Modify | `apps/web/server/routes/tasks.ts` |
| Phase 1 | Modify | `apps/web/server/index.ts` |
| Phase 1 | Modify | `deploy/cron/crontab` |
| Phase 2 | Create | `apps/web/server/lib/pipeline-upstream-gate.ts` |
| Phase 2 | Create | `apps/web/server/lib/pipeline-upstream-gate.test.ts` |
| Phase 2 | Create | `apps/web/server/lib/data-freshness.ts` |
| Phase 2 | Modify | `apps/web/server/routes/inventory.ts` |
| Phase 2 | Create | `apps/web/src/components/DataFreshnessBanner.tsx` |
| Phase 2 | Modify | `apps/web/src/pages/PlanningDashboardPage.tsx` |
| Phase 2 | Modify | `apps/web/src/pages/InventoryMergedPages.tsx` |
| Phase 2 | Modify | `apps/web/src/pages/ReorderSuggestionsPage.tsx` |
| Phase 3 | Modify | `apps/web/src/pages/InventoryMergedPages.tsx` |
| Phase 3 | Modify | `apps/web/src/pages/RegionMappingPage.tsx` |
| Phase 3 | Modify | `apps/web/src/pages/RuleCenterPage.tsx` |
| Phase 3 | Modify | `apps/web/server/routes/rules.ts` |
| Phase 3 | Modify | `apps/web/server/lib/region-mapping.ts` |
| Phase 3 | Modify | `docker-compose.yml` |

---

## Phase 1：流水线去重与任务治理（P0，预计 2～3 天）

### Task 1.1: 每日流水线共享计算上下文，消除重复同步与二次重算

**Files:**
- Modify: `apps/web/server/tasks/replenishmentForecast.ts`
- Modify: `apps/web/server/tasks/stockAlert.ts`
- Modify: `apps/web/server/tasks/dailyInventoryPipeline.ts`
- Modify: `apps/web/server/tasks/dailyInventoryPipeline.test.ts`

- [x] **Step 1: 为 `runReplenishmentForecast` 增加流水线复用参数与返回值**
  - 在 `ReplenishmentRunOptions` 中新增 `skipSupplyLotSync?: boolean`（默认 `false`）。当 `skipSupplyLotSync === true` 时，跳过入口处的 `syncInventorySupplyLots()`。
  - 返回值补充 `healthRows`（已计算完成的全量 `SkuHealthRow[]`），独立调用方忽略新增字段即可，保持向后兼容。

- [x] **Step 2: 为 `runStockAlert` 增加共享健康度上下文参数**
  - 新增可选参数 `options?: { skipSupplyLotSync?: boolean; precomputedHealthRows?: SkuHealthRow[]; skipHealthSnapshotWrite?: boolean }`。
  - 当传入 `precomputedHealthRows` 且 `skipHealthSnapshotWrite === true` 时：
    - 跳过入口 `syncInventorySupplyLots()`；
    - 跳过 `computeAllInventoryHealth()`，直接复用上游 `healthRows`；
    - 跳过二次 `saveHealthSnapshots(healthRows)` 与 `syncReplenishLightFromHealth(healthRows)`，仅执行时间线预警判定、覆盖写入 `stock_alerts`、缓存失效与飞书推送。
  - 独立触发 `/api/tasks/stock-alert` 时不传该参数，仍完整自算并写快照。

- [x] **Step 3: 改造 `dailyInventoryPipeline.ts` 串联透传**
  - 在 `replenishment_forecast` 步骤传入 `{ skipSupplyLotSync: true }`，捕获返回的 `healthRows`；
  - 若 `replenishment_forecast` 成功且产出非空 `healthRows`，在 `stock_alert` 步骤传入 `{ skipSupplyLotSync: true, precomputedHealthRows: healthRows, skipHealthSnapshotWrite: true }`；
  - 若 `replenishment_forecast` 失败，则 `stock_alert` 仍以独立模式降级执行，确保预警不中断。

- [x] **Step 4: 单元测试与口径一致性验证**
  - 更新 `dailyInventoryPipeline.test.ts`，覆盖「正常透传去重」与「补货失败时预警独立降级」两条路径（`resolveStockAlertPipelineOptions`）。
  - 跑单测：`pnpm --filter @scm/web exec tsx --test server/tasks/dailyInventoryPipeline.test.ts`（4 pass）
  - 全量口径 diff 待流水线窗口外抽样核对。

---

### Task 1.2: 统一长任务互斥锁与超时回收，补齐日表清理调度

**Files:**
- Modify: `apps/web/server/lib/task-runs.ts`
- Modify: `apps/web/server/routes/tasks.ts`
- Modify: `apps/web/server/index.ts`
- Modify: `deploy/cron/crontab`

- [x] **Step 1: 在 `task-runs.ts` 封装统一互斥执行助手**
  - 新增 `acquireExclusiveTaskRun(taskName, triggeredBy, { staleAfterMs })`：统一执行 `failStaleRunningTaskRuns` → `countRunningTaskRuns` 检查 → `startTaskRun`。
  - 将 `inventory_sales_cube_rebuild`、`stock_position_build`、`supply_lot_sync`、`sales_history_maintenance` 等路由接入统一互斥保护，消除异常中断后卡死 `running` 的风险。

- [x] **Step 2: 定时接入日表滚动裁剪**
  - 在 `deploy/cron/crontab` 中新增低峰期调度：
    ```cron
    # 销量月表重聚合 + 日表超期滚动裁剪（每周日凌晨）
    30 3 * * 0 /usr/local/bin/run-task.sh /api/tasks/sales-history-maintenance
    ```
  - 同步更新 `apps/web/src/lib/scheduled-tasks.ts` 任务计划展示。

- [x] **Step 3: 清理 `server/index.ts` 重复路由挂载**
  - 移除 `apps/web/server/index.ts` 重复的 `import { regionMappingRoutes }` 与重复的 `app.route('/api', regionMappingRoutes)`。

- [x] **Step 4: 验证构建与单测**
  - `dailyInventoryPipeline.test.ts` 4 pass；`pnpm docker:up` 重建 `web`/`cron` 完成且 healthy。

---

### Task 1.3: 完成 Postgres 24h TOP SQL 治理（衔接既有计划）

- [ ] **Step 1**: 在覆盖一次完整 `08:50` 流水线且满 24 小时后，按 `docs/superpowers/plans/2026-12-02-postgres-io-reduction.md`（Task 0 Step 4）采集 `pg_stat_statements` TOP 15（分别按 `shared_blks_read` 与 `temp_blks_written` 排序）。
- [ ] **Step 2**: 针对落盘临时文件最多的 TOP 2～3 SQL，补充索引或改写查询，记录 `EXPLAIN (ANALYZE, BUFFERS)` 前后对比。

---

## Phase 2：调度可靠化与全局可观测性（P1，预计 3～5 天）

### Task 2.1: 流水线前置源表「就绪门禁」

**Files:**
- Create: `apps/web/server/lib/pipeline-upstream-gate.ts`
- Create: `apps/web/server/lib/pipeline-upstream-gate.test.ts`
- Modify: `apps/web/server/tasks/dailyInventoryPipeline.ts`

- [x] **Step 1: 实现上游就绪检查与有限等待**
  - 定义当日（Asia/Shanghai）关键前置任务集合：`inventory_query_pull`、`transfer_detail_pull`、`inventory_turnover_pull`、`sales_daily_feishu_pull`。
  - 查询 `task_runs` 中当日记录：
    - 若全部已 `success` → 立即放行（`status: 'ready'`）；
    - 若存在 `running` → 每 60 秒轮询一次，最多等待 20 分钟；
    - 若超时仍有未完成或存在 `failed` → 放行但返回 `degradedSources: string[]`，不阻塞整条流水线（利用 `stock-position-build` 既有的昨日快照回退能力），同时把降级清单写入步骤摘要与飞书 Digest 顶部警示。

- [x] **Step 2: 编写纯函数单测并接入流水线首步**
  - 在 `dailyInventoryPipeline.ts` 第 0 步增加 `upstream_gate` 步骤记录等待耗时与降级列表。

---

### Task 2.2: 全局「数据新鲜度与流水线状态条」

**Files:**
- Create: `apps/web/server/lib/data-freshness.ts`
- Modify: `apps/web/server/routes/inventory.ts`
- Create: `apps/web/src/components/DataFreshnessBanner.tsx`
- Modify: `apps/web/src/pages/PlanningDashboardPage.tsx`
- Modify: `apps/web/src/pages/InventoryMergedPages.tsx`
- Modify: `apps/web/src/pages/ReorderSuggestionsPage.tsx`

- [x] **Step 1: 新增后端聚合只读接口 `GET /api/inventory/data-freshness`**
  - 返回轻量 JSON（内存缓存 60s，避免刷新页面高频打库）：
    - `salesDaily`: 最新业务日期、最近同步完成时间与状态
    - `stockPosition`: 最新快照日期、状态（`published` / `partial` / `failed`）、`stale` 列表
    - `dailyPipeline`: 最近一次运行状态、完成时间、是否今日已跑完
    - `overall`: `'fresh' | 'partial' | 'stale' | 'running'`

- [x] **Step 2: 实现前端 `<DataFreshnessBanner />` 并嵌入核心页面**
  - 正常态（`fresh`）：单行浅灰紧凑条，展示“今日数据已就绪 · 更新于 HH:mm”，支持展开查看各源明细；
  - 降级/异常态（`partial` / `stale`）：橙色/红色横幅明确指出哪项源表回退昨日快照或流水线失败，管理员角色提供跳转 `/system/tasks` 快捷链接。
  - 接入 `PlanningDashboardPage`、`InventoryMergedPages`、`ReorderSuggestionsPage` 顶部。

---

### Task 2.3: 飞书日 Digest 增强（基础建设主动告警）

**Files:**
- Modify: `apps/web/server/tasks/dailyInventoryPipeline.ts`

- [x] **Step 1**: 在生成 Digest 前调用 `listUnmappedStations()` 与 `listUnmappedWarehouses()`（复用 `apps/web/server/lib/region-unmapped-scan.ts`）。
- [x] **Step 2**: 当未映射站点或仓库数量 > 0 时，在飞书 Digest 中增加「基础映射提醒：未映射站点 X 个、未映射仓库 Y 个，请前往「区域映射」维护」，并附上前 5 个示例名称。

---

## Phase 3：易用性升级与架构演进（P2，预计 1～2 周）

### Task 3.1: 「库存查询」6 Tab 分层减负

**Files:**
- Modify: `apps/web/src/pages/InventoryMergedPages.tsx`

- [x] **Step 1**: 保持所有 URL Query（`?tab=detail|turnover|query|transfer-detail|unallocated|procurement-ops`）及旧路由重定向 100% 兼容。
- [x] **Step 2**: 视觉上将顶部导航分为两组：
  - 主业务视图：`库存明细` / `库存周转` / `未定仓`
  - 源表对账视图（弱化分隔或二级分组标签）：`分仓明细` / `调拨明细` / `全链库存`
- [x] **Step 3**: `TabbedPage` 支持 `group`；URL `?tab=` 与旧重定向保持不变。

---

### Task 3.2: 区域映射与规则中心动作闭环

**Files:**
- Modify: `apps/web/src/pages/RegionMappingPage.tsx`
- Modify: `apps/web/src/pages/RuleCenterPage.tsx`
- Modify: `apps/web/server/routes/rules.ts`

- [x] **Step 1: 区域映射保存后引导回填**
  - 站点/仓库映射保存（及 CSV 导入）成功后，页内展示非阻断提示条并提供「一键回填历史销量」按钮（调用现有 backfill 接口）。
- [x] **Step 2: 规则中心权限收口与生效联动**
  - 将 `routes/rules.ts` 中硬编码的 `EDITOR_ROLES = ['pmc_planner']` 改为 `userHasMenu(user, 'system.rules')`；
  - 在 `RuleCenterPage.tsx` 参数集审批通过激活后，展示引导横幅：“规则已生效…立即重算”（带二次确认，调用 `/api/tasks/replenishment-forecast`）。

---

### Task 3.3: 批处理 Worker 容器拆分与预测生效视图收敛（架构演进）

**Files:**
- Modify: `docker-compose.yml`
- Modify: `apps/web/server/lib/region-mapping.ts`
- Create: 独立 RFC/迁移设计（视前期压测结果推进）

- [x] **Step 1: 区域映射缓存适配多进程**
  - 将 `region-mapping.ts` 的 `regionMappingCache` 改为带 60s TTL（`REGION_MAPPING_CACHE_TTL_MS`）的短缓存，保留本地立即失效，补充 TTL 单测通过。
- [x] **Step 2: Compose 拆分 `worker` 服务**
  - 复用 `scm-agent-web:latest` 镜像新增 `worker` 容器（`mem_limit: 3840m`, `DB_POOL_MAX=6`, `SERVICE_ROLE=worker`, `SKIP_DB_BOOTSTRAP=true`），`web` 调整为 `mem_limit: 2560m`, `DB_POOL_MAX=8`, `SERVICE_ROLE=web`；
  - `server/index.ts` 按 `SERVICE_ROLE` 控制孤儿任务清理（`web` 重启不再误杀 `worker` 正在运行的流水线）；
  - `cron` 的 `CRON_BASE_URL` 指向 `http://worker:8081`；`package.json` 新增 `pnpm docker:up:web` 支持仅发版在线 `web`。
- [ ] **Step 3: 预测双轨与多发布版生效索引评估**
  - 明确「月度预测」与「周度需求计划」的最终主入口定位（需业务口径确认后推进）；
  - 若多发布版本并存模式长期保留，设计 `publishForecastVersion` 同步维护轻量生效索引表（`sku_id × region × platform × month`），降低补货与看板查询扇出。

---

## 进度跟踪汇总

- [x] **Phase 1**: 流水线去重与任务治理（Task 1.1 / 1.2 完成；Task 1.3 待 24h TOP SQL 采集）
- [x] **Phase 2**: 调度可靠化与全局可观测性（Task 2.1 / 2.2 / 2.3）
- [x] **Phase 3**: 易用性升级与架构演进（Task 3.1 / 3.2 / 3.3 Worker 拆分已完成；仅余 3.3 Step 3 预测双轨口径确认）
