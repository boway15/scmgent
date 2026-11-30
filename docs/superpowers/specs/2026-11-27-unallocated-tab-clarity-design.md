# 未定仓 Tab 可读性与跳转调拨明细

日期：2026-11-27  
状态：已实现  
关联：`2026-11-25-inventory-three-type-alignment-design.md`

## 目标

让「未定仓」页对业务可读：说明用途、展示调拨单号，并支持跳到「调拨明细」按单号/SKU 定位，便于去飞书补目的仓。

## 口径（不变）

- 本页 = 开放供给批次且 `warehouseCode === OVERSEAS`（未定仓哨兵）。
- 常见来源：飞书调拨明细在途、无目的仓（事实表 `locationCode = UNASSIGNED` → 供给批次落 OVERSEAS）。
- 国内未发走 `IN-PRODUCTION`，不属于本页。
- 本页只读排查；不在本系统确认落仓、不写回飞书。

## 展示

| 项 | 约定 |
|----|------|
| Tab 标签 | 保留「未定仓」 |
| 页标题 | 「待补目的仓」 |
| 说明 | 白话：在途尚未指定目的仓；补仓在飞书调拨明细；本页只读 |
| 调拨单号 | 优先 `sourceDocNo`；否则从 `sourceId` 末段解析（排除 UUID / `row:`） |
| 数据来源 | 短文案「调拨明细」（不展示 `stock_position · uuid:…`） |
| 建议落仓 | 按销售占比只读拆分；无占比则提示补目的仓或占比 |

## 跳转

- 有单号：`/inventory/overview?tab=transfer-detail&q={调拨单号}`
- 无单号：同上，`q={skuCode}`，文案「按 SKU 查看调拨」
- 调拨明细页读取 URL `q`；搜索匹配 SKU **或** payload 单据号列（`调拨明细单号` / `单据编号` / `调拨单号` / `明细单号`）

## 非目标

- 不改三类库存权威与事实表构建
- 不做本页落仓写操作
- 不强制改 Tab id `unallocated`
