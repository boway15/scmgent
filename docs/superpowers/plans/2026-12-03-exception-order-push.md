# 异常订单飞书推送 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or executing-plans. Steps use checkbox syntax for tracking.

**Goal:** 按场景识别已同步异常订单，合并推送到飞书群/个人，支持条件编排、按二级团队拆群、测试群灰度。

**Architecture:** 飞书 Base 为订单真相源；scm-agent 取数 → enrich → 规则引擎 → 路由/测试改写 → 合并卡片 → 账本去重。

**Tech Stack:** Hono、Drizzle/Postgres、feishu-bitable、cron→worker、React。

## Global Constraints

- 测试群 chat_id：`oc_f2e840f7dfc2d76f509afada56d3453d`
- Base app_token：`RrAJbqFEPaL4dSsCA4ecJPz6nJc`
- 菜单码：`logistics.exception_push`
- 任务名：`exception_order_push`
- 卡片不得含买家电话/地址/邮箱

## Tasks

详见 Cursor plan「异常订单推送」与设计文档 `docs/superpowers/specs/2026-12-03-exception-order-push-design.md`。
