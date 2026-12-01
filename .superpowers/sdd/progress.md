# SDD Progress - inventory-sales-domestic-factory-kpi

Branch: main (in-place; same mode as prior inventory SDD)
Plan: docs/superpowers/plans/2026-12-01-inventory-sales-domestic-factory-kpi.md
Spec: docs/superpowers/specs/2026-12-01-inventory-sales-domestic-factory-kpi-design.md
Started: 2026-12-01
Base: 9bc2f95079a4827d61607447cd1a0a95cde24c2a

Prior ledger was the completed 2026-11-27 project-group filter plan. This file now tracks the domestic factory KPI plan only.

Uncommitted page labels to preserve: 当前有效供给（在途+海外仓）, 预计可售天数（在途+海外仓）. Do not revert them.

Task 1: complete (no commit; author identity missing; files staged; review Approved)
Minors for final review: EOF newline on the two new files; no test for summarizeDomesticSkuFacts([]); commit skipped.

Task 2: complete (no commit; schema+0161+journal idx 163 unstaged; review Approved)

Task 3: complete (no commit; assemble+rebuild insert unstaged; review Approved)
Minors: sourceStats still counts warehouse rows only; no rebuild-insert contract test.

Task 4: complete (no commit; queryDomesticOverview + overview.domestic; review Approved)
Minors: EOF newline; no dedicated query unit test.

Task 5: complete (no commit; two cards; review Approved)
Browser: no warehouse filter shows 国内未发 0 / 可售天数 — (cube not rebuilt, expected). With 美东 applied, both cards show — and 「已选仓区或履约区域，国内工厂不按仓统计，本次不显示」. Warehouse cards still update.
Minors: missing domestic on failed overview shows 0 instead of —; no component test.

---

# SDD Progress - sidebar-collapse

Branch: main (in-place; do not commit; do not touch the inventory files above)
Plan: docs/superpowers/plans/2026-12-01-sidebar-collapse.md
Spec: docs/superpowers/specs/2026-12-01-sidebar-collapse-design.md
Started: 2026-12-01
Base: 9bc2f95079a4827d61607447cd1a0a95cde24c2a

Task 1: complete (no commit; review Approved)
Task 2: complete (no commit; review Approved)
Minors for final review: FlyoutRect.left and .bottom are unused by the placement math; plan algorithm uses right and top only.
Task 3: complete (no commit; review Approved)
Page checks by controller: collapse 64px and storage "1", expand 256px logo AJ-Agent and storage "0", refresh stays collapsed, flyout opens and switches, Escape and outside click close flyout without expanding the rail, child link navigates and closes flyout, wide menu group toggle and current group auto-expand work, active ancestor uses bg-accent text-primary.
Not clicked: nav scroll close, window resize close, brand-new tab default.
Minors for final review: Sidebar.tsx missing trailing newline; flyout title does not truncate; FlyoutRect.left/bottom unused (plan algorithm); writeSidebarCollapsed inside setState updater (plan text).
Final review: Ready to merge. No critical or important issues. Minors left unfixed.
Tests re-run: 10 pass, 0 fail.
