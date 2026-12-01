### Task 8: 审计补洞 + 验收 + Docker

**Files:**
- 复查：`download-exporters.ts` 全部 inventory_* job
- 复查：overview 详情 / trend；pools 单 SKU lots；unallocated assign（写操作仍要 scope）
- Spec 验收清单 §7

- [ ] **Step 1: 清单勾选** — 六 Tab 列表 + 已有导出均：`resolveRequestProjectGroupScope` + logical filter helper

- [ ] **Step 2: 跑相关测试**

```bash
pnpm --filter @scm/web exec tsx --test server/lib/data-scope.test.ts
pnpm --filter @scm/web exec tsx --test src/lib/inventory-project-groups-url.test.ts
# 若改了 overview/query 测文件一并跑
```

- [ ] **Step 3: 本地 Docker 重建**

```bash
pnpm docker:up
# 或仅 web：docker compose build web && docker compose up -d web
```

确认 `web` healthy 后按 spec §7 手测。

- [ ] **Step 4: 将 spec 状态改为「已实现」**（用户同意改文档时）

- [ ] **Step 5: Commit（可选）**

---

## Spec coverage（自检）

| Spec 要求 | Task |
|-----------|------|
| 全 Tab 筛选 UI | 5–7 |
| URL 共用 + 切签保留 | 3–4 |
| 逻辑组选项 + 权限裁剪 | 1–2、4 |
| 后端 code∩scope→类目 | 1、5–7 |
| 导出同语义 | 5–8 |
| 详情/抽屉越权 | 7–8 |
| TabbedPage 不清空 | 3 |
| Docker 验证 | 8 |
| 不做存销/规划/改权限 UI | 全局约束 |

## Placeholder / 类型一致性

- 统一：`logicalCodes`（query）→ `categoryKeys`（service）→ `projectGroupScope`（权限）
- 禁止再把逻辑 code 塞进 `s.project_group IN (...)`
- `ProjectGroupSearchSelect` 的 `source='forecast'` 保持旧行为，避免预测页回归
