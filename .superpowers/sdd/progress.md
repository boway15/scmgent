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

---

# SDD Progress - forecast-monthly-single-version

Branch: main (in-place; same mode as prior SDD)
Plan: docs/superpowers/plans/2026-12-03-forecast-monthly-single-version.md
Spec: docs/superpowers/specs/2026-12-03-forecast-monthly-single-version-design.md
Started: 2026-12-03
Base: 93a912b99c3ffb32483df0758b3f861901190dc4

Task 1: complete (commits 93a912b..6bc7612, review clean)
Task 2: complete (commits 6bc7612..e93fad3, review clean)
Minors for final: no startMonth legacy skip archive; archive+publish not transactional; audit naming; unused userId
Task 3: complete (commits e93fad3..d8af189, review clean after api.ts scope fix)
Task 4: complete (commits d8af189..ab7abf0, review Approved; Minor: HelpCenter extra stocking copy in same commit)
Task 5: complete (commits ab7abf0..745e01e, review clean after versionId fix)
Task 6: complete (commits 745e01e..6b2bb8c, review clean)
Task 7: complete (commits 6b2bb8c..3d1217b, review clean)
Task 8: complete (commits 3d1217b..c647b15, review clean)
Task 9: complete (commits c647b15..550e858, review clean)
Task 10: complete (commit e0b52aa, pending light review)
Task 11: complete (tests 50/50, docker web healthy, smoke open_existing ok)
Minors rollup: Task2 legacy startMonth; Task4 HelpCenter extra stocking copy; Task6 toast vs summary; Task8 missing EOF newlines / monthLabels; Task3 was fixed api scope
Final Important fixes: fd7ac5b (I1-I4 + publish txn)
I2 residual accepted for now: profileSegment clear still leaf-row vs list SKU-anchor; pendingCalibration→T99 fixed. Treat as follow-up.
SDD forecast-monthly-single-version: implementation complete through fd7ac5b
