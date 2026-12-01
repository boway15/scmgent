import {
  normalizeInventoryHealth,
  type InventoryHealth,
} from '@/components/InventoryHealthBadge';

/** 逻辑仓码在页面上附加中文说明（物理仓仍用主数据名称） */
const LOGIC_WAREHOUSE_CN: Record<string, string> = {
  'IN-PRODUCTION': '国内未发逻辑仓（待入库/部分入库/生产中，不指定物理仓）',
  OVERSEAS: '未定仓合计（逻辑仓：无目的仓在途等，不是某个物理仓）',
  ALL: '全网络汇总（需求计划用仓码）',
};

export function formatPlanningWarehouseLabel(code: string, name?: string | null): string {
  const cn = LOGIC_WAREHOUSE_CN[code];
  if (cn) return `${code} · ${cn}`;
  if (name?.trim()) return `${code} · ${name}`;
  return code;
}

export function formatHealthStatusLabel(raw: string | null | undefined): string {
  const n = normalizeInventoryHealth(raw);
  if (!n) return raw ?? '—';
  const labels: Record<InventoryHealth, string> = {
    red: '红灯（高风险）',
    yellow: '黄灯（风险）',
    green: '绿灯（健康）',
    blue: '蓝灯（超备）',
    gray: '灰灯（暂停补货）',
  };
  return labels[n];
}

const DEMAND_GATE_FLAG_CN: Record<string, string> = {
  reconstruct_capped: '缺货还原需求已按 1.5 倍封顶',
  wmape_fail: '近期加权预测误差过大（需人工确认）',
  wmape_warn: '近期加权预测误差偏高',
};

export function formatDemandGateFlags(flags: string[]): string {
  return flags.map((f) => DEMAND_GATE_FLAG_CN[f] ?? f).join('；');
}

/** 悬停说明：数据源与算法（默认权威=stock_position 三类库存） */
export const PLANNING_FIELD_TIPS = {
  effectiveQty:
    '数据源：库存事实表权威行（默认）。海外库存=库存查询（海外仓+平台仓）；在途=调拨明细（不含已上架）；国内未发=采购跟单（待入库/部分入库/生产中）。网络视图=各物理仓头寸之和 + IN-PRODUCTION 国内未发；分仓视图不含国内未发。算法：可售 + 在产 + 在途 + 已确认开放量 − 已分配 − 欠单。',
  coverageDays:
    '数据源：本页时间轴「确定线」（不是分仓一览的有效供给）。有确定缺货日 = 该日与今天的日历差；否则 = 今日确定余额 ÷ 日均需求。',
  suggestedQty:
    '数据源：时间轴在交期锚点的净缺口。算法：向上取整(累计需求 + 安全库存 − 确定供给 − 预计供给 − 计划供给)，单次最多覆盖从今天起 30 天规划需求，再按最小起订量 MOQ 抬升。缺口为 0 不下单。毛缺口不封顶。供给来自三池开放批次（事实表生成），不来自分仓有效供给。',
  stockoutDate:
    '数据源：时间轴确定余额第一次 ≤ 0 的日期。确定供给 = 海外库存可售 + 有真实预计上架/到仓日的在途。国内未发未完工不计入。',
  avgDaily:
    '从当前周期起连续 6 个周期（当前和其后 5 个）日均的算术平均，0 也计入。已采纳需求计划的生效日均优先，否则用已发布销售预测。分仓再乘销售占比。',
  warehouseEffective:
    '数据源：事实表权威头寸该物理仓行（海外库存可售 + 调拨在途等）。不含 IN-PRODUCTION 国内未发。回滚 turnover_share 时才按占比拆 OVERSEAS。',
  nearestArrival:
    '数据源：三池开放批次表。取该物理仓「可用日」不早于今天的最早一天。不含 IN-PRODUCTION / OVERSEAS / ALL 逻辑仓，所以国内未发的可用日不会出现在这里。',
  warehouseStockout:
    '本列当前没有按仓计算，固定显示「—」。该仓缺货日请点「分仓时间轴」。网络确定缺货日见上方「确定缺货日」，来自时间轴确定线。',
  warehouseHealth:
    '数据源：每日库存流水线写入的「健康快照」该仓最新一条，不是打开本页时重算。',
  availableAt:
    '数据源：开放批次「可用日」= 预计海外可售日。海外库存在库 = 事实表/快照业务日；在途 = 调拨明细预计上架日期（或 ETA）；国内未发 = 跟单货好/交期估算。生产未完成即使有日期，也不进入时间轴。',
  localQty:
    '数据源：三池「国内未发」开放批次合计（跟单白名单：待入库/部分入库/生产中），落 IN-PRODUCTION。与上方网络有效供给中的在产数量同源事实表时可对齐。',
  inTransitQty: '数据源：三池「在途」合计（调拨明细，不含已上架；含未定仓）。',
  overseasQty: '数据源：三池「海外库存」在库合计（库存查询海外仓+平台仓）。',
  dateUnknownQty: '数据源：开放批次中没有可用日或标记为日期未知的数量。这些批次不进入时间轴。',
  safetyBreach:
    '数据源：时间轴确定余额第一次低于安全库存件数的日期。安全库存件数来自安全库存配置，缺省按 14 天 × 日均。',
  reorderDate: '数据源：时间轴。预计缺货日 − 总交期；早于今天则显示今天。',
  leadHorizonBalance:
    '数据源：时间轴交期节点上的预计余额 = 确定供给 + 已到可用日的预计供给 − 累计需求。',
  confirmedEnding:
    '数据源：时间轴。可用日已到的确定批次 − 占用 − 从今天累计到该节点的需求。',
  expectedEnding: '数据源：时间轴。确定供给 + 已到出货交期的国内未发 − 累计需求。',
  cumulativeDemand:
    '数据源：需求计划（按周）或已发布预测（按月），按日累加（含当天）。分仓再乘销售占比。',
  plannedInbound:
    '数据源：三池里已写可用日、但仍属「计划档」的批次（在产未完工、估期在途）。只展示，不进入确定缺货日。',
} as const;

/** 页内可展开的英文术语对照（与业务文档三类库存一致） */
export const PLANNING_TERM_LEGEND: ReadonlyArray<{ term: string; meaning: string }> = [
  { term: 'IN-PRODUCTION', meaning: '国内未发逻辑仓：待入库/部分入库/生产中，不指定物理仓' },
  { term: 'OVERSEAS', meaning: '未定仓合计（逻辑仓，如无目的仓在途）' },
  { term: 'ALL', meaning: '全网络需求汇总仓码' },
  { term: 'local / 国内未发', meaning: '采购跟单未发出（待入库/部分入库/生产中）' },
  { term: 'in_transit / 在途', meaning: '调拨明细在途（不含已上架）' },
  { term: 'overseas / 海外库存', meaning: '库存查询海外仓+平台仓可售' },
  { term: 'open 批次', meaning: '未关闭的三池供给行' },
  { term: 'ETA', meaning: '预计可售/上架日' },
  { term: 'MOQ', meaning: '最小起订量' },
  { term: '确定线 confirmed', meaning: '海外库存可售 + 真实预计上架日的在途' },
  { term: '预计线 expected', meaning: '再加已达出货交期的国内未发' },
  { term: '计划线 planned', meaning: '在产/估期在途，仅展示管道' },
  { term: 'Profile', meaning: '交期模板（六段相加）' },
];
