# SKU 库存规划页信息架构重排 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按 `docs/superpowers/specs/2026-11-27-sku-inventory-planning-ia-design.md` 重排 SKU 库存规划页：决策条 + 需求/供给双栏 + 时间轴挂事件 + 批次溯源，并增补 `demandEvidence` API 字段。

**Architecture:** 纯函数 `buildDemandEvidence` 从日销与规划日均生成近窗证据；挂入 `buildSkuPlanningView`；前端重组 `SkuInventoryPlanningPage` 布局。不改补货/时间轴算法。供给事件来源单号优先用开放批次表 `sourceDocNo` 客户端匹配（pool+qty+availableAt），本轮不强制扩展 timeline lot 管道。

**Tech Stack:** Hono、React、TanStack Query、Node `node --test` / `tsx --test`

## Global Constraints

- 不改三类库存口径、建议量/断货日公式
- 中文 UI；标识符英文
- 对齐 scm-design Token
- 用户未要求则不主动 git commit（本会话按用户「实现」执行代码，commit 另候指令）

## File map

| 文件 | 职责 |
|------|------|
| `apps/web/server/lib/planning-demand-evidence.ts` | `buildDemandEvidence` 纯函数 |
| `apps/web/server/lib/planning-demand-evidence.test.ts` | 单测 |
| `apps/web/server/lib/inventory-planning-service.ts` | 类型 + 接线 network/warehouse |
| `apps/web/server/lib/inventory-planning-service.test.ts` | view 含 demandEvidence |
| `apps/web/src/lib/api.ts` | `SkuPlanningView.demandEvidence` 类型 |
| `apps/web/src/pages/SkuInventoryPlanningPage.tsx` | IA 重排 |

---

### Task 1: buildDemandEvidence 纯函数

**Files:**
- Create: `apps/web/server/lib/planning-demand-evidence.ts`
- Test: `apps/web/server/lib/planning-demand-evidence.test.ts`

**Interfaces:**
- Produces: `buildDemandEvidence(input): PlanningDemandEvidence`

```ts
export type PlanningDemandEvidence = {
  recentAvgDaily7: number | null;
  recentAvgDaily14: number | null;
  recentAvgDaily30: number | null;
  recentDailySeries: Array<{ date: string; qty: number }>;
  planningDemandSeries: Array<{ date: string; qty: number }>;
  recentWmape?: number | null;
};

export function buildDemandEvidence(input: {
  today: string; // YYYY-MM-DD
  salesRows: Array<{ saleDate: string; qtySold: number }>;
  planningAvgDaily: number;
  planningHorizonDays?: number; // default 14
  recentSeriesDays?: number; // default 30
  recentWmape?: number | null;
}): PlanningDemandEvidence;
```

- [ ] **Step 1: 写失败单测** — 固定 today=`2026-11-27`，构造 30 天内若干日销，断言 7/14/30 日均与 series 长度
- [ ] **Step 2: 跑测确认失败**
- [ ] **Step 3: 实现 `buildDemandEvidence`**（按日历窗求平均：窗口内总销量/窗天数；无销量则 avg 为 0 或 null——约定：**窗口内无任何销售行则对应 avg 为 `null`，有行则用总量/窗天数**；series 按日聚合后填 0 缺日）
- [ ] **Step 4: 跑测通过**

Run: `cd apps/web && pnpm exec tsx --test server/lib/planning-demand-evidence.test.ts`

---

### Task 2: 接入规划 API

**Files:**
- Modify: `apps/web/server/lib/inventory-planning-service.ts`
- Modify: `apps/web/server/lib/inventory-planning-service.test.ts`
- Modify: `apps/web/src/lib/api.ts`（`SkuPlanningView`）

- [ ] **Step 1: 扩展 `SkuPlanningView` 与 `buildSkuPlanningView` 接受 `demandEvidence?`**
- [ ] **Step 2: warehouse 路径用已有 `salesBySkuId` + `accuracySummary.wmape` 构建并传入**
- [ ] **Step 3: network 路径增加 `loadDailySalesBySkuIds`，同样构建**
- [ ] **Step 4: 更新 `buildSkuPlanningView` 单测断言透传**
- [ ] **Step 5: 前端 `api.ts` 类型对齐**

---

### Task 3: 前端 IA 重排

**Files:**
- Modify: `apps/web/src/pages/SkuInventoryPlanningPage.tsx`

- [ ] **Step 1: 决策条** — 结论、建议量、最晚下单、断货日、覆盖天数；次要行有效供给/日均等
- [ ] **Step 2: 双栏** — 需求证据（含迷你图）| 供给摘要（三池+提前期合计）
- [ ] **Step 3: 时间轴上移** — 增加本节点供给事件列（`availableAt === asOf` 过滤累计事件）；页脚破安全库存日/交期余额
- [ ] **Step 4: 批次表加深来源列**；pageSize 50；事件点击滚动定位
- [ ] **Step 5: 位置/六段提前期/分仓一览收入 `<details>` 默认折叠**；分仓缺货日列改为「见分仓时间轴」或删除

---

### Task 4: 验证与 Docker

- [ ] **Step 1: 跑相关单测**
- [ ] **Step 2: `pnpm docker:up`（或仅 web）并确认 healthy**

---

## Spec coverage

| Spec | Task |
|------|------|
| §3.1 决策条 | T3 |
| §3.2 需求证据 | T1–T3 |
| §3.3 供给摘要 | T3 |
| §3.4 时间轴事件 | T3 |
| §3.5 批次溯源 | T3 |
| §3.6 次要折叠 | T3 |
| §4.1 demandEvidence API | T1–T2 |
| §4.2 sourceDocNo | T3 客户端匹配 |
| §7 验收 / Docker | T4 |
