# Deferred: drop `warehouse_stock_facts`

Phase 3（2026-11-24）起日常流水线不再写入 `warehouse_stock_facts`；
查询/全链拆列已作为 `stock_position_daily.role=reference` 行写入事实表。

**保留只读约 30 天**（建议不早于 2026-12-24）后再执行删除迁移：

```sql
DROP TABLE IF EXISTS warehouse_stock_facts;
-- 如有对应 enum / index 一并清理
```

回滚头寸时可临时设 `INVENTORY_POSITION_SOURCE=warehouse_facts`（需表内仍有 selected 行）。
