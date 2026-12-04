import type { ExceptionPushRule, ExceptionSourceMeta } from '@/lib/api';

export const OP_LABELS: Record<string, string> = {
  eq: '等于',
  neq: '不等于',
  contains: '包含',
  not_contains: '不包含',
  in: '属于其中之一',
  empty: '为空',
  not_empty: '不为空',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  gte_field: '大于等于字段',
  gt_field: '大于字段',
  lte_field: '小于等于字段',
  lt_field: '小于字段',
  eq_field: '等于字段',
};

export const DERIVED_LABELS: Record<string, string> = {
  _processing_status: '处理状态',
  _is_locked: '是否锁定',
  _avail_stock_num: '区域可用库存',
  _region_total_stock_num: '区域总库存',
  _qty_num: '订单数量',
  _self_clear_stock_num: '自清可用库存',
  _self_clear_total_stock_num: '自清总库存',
  _gross_margin_num: '毛利',
  _has_in_transit: '有在途海外仓',
  _other_warehouse_has_stock: '同区域他仓有货',
  _self_clear_mismatch: '自清账号与库存不一致',
};

export const AGGREGATION_LABELS: Record<string, string> = {
  detail_list: '明细清单',
  summary_by_field: '按字段汇总条数',
  summary_plus_top: '汇总 + Top 明细',
};

export function fieldDisplayName(field: string): string {
  return DERIVED_LABELS[field] ?? field;
}

export function formatFilterLeaf(leaf: { field?: string; op?: string; value?: unknown }): string {
  const field = fieldDisplayName(String(leaf.field ?? ''));
  const op = String(leaf.op ?? 'eq');
  const opLabel = OP_LABELS[op] ?? op;
  if (op === 'empty' || op === 'not_empty') return `${field} ${opLabel}`;
  if (op.endsWith('_field')) {
    return `${field} ${opLabel} ${fieldDisplayName(String(leaf.value ?? ''))}`;
  }
  if (typeof leaf.value === 'boolean') {
    return `${field} ${opLabel} ${leaf.value ? '是' : '否'}`;
  }
  const val = Array.isArray(leaf.value) ? leaf.value.join(' / ') : String(leaf.value ?? '');
  return `${field} ${opLabel} ${val || '""'}`;
}

export function describeFilterAst(ast: Record<string, unknown> | null | undefined): string[] {
  if (!ast || typeof ast !== 'object') return [];
  const op = ast.op;
  if (op === 'and' || op === 'or') {
    const children = Array.isArray(ast.children) ? (ast.children as Record<string, unknown>[]) : [];
    const out: string[] = [];
    for (const child of children) {
      if (child.op === 'and' || child.op === 'or') {
        const sub = describeFilterAst(child);
        if (sub.length) {
          out.push(`(${sub.join(child.op === 'or' ? ' 或 ' : ' 且 ')})`);
        }
      } else {
        out.push(formatFilterLeaf(child));
      }
    }
    return out;
  }
  if ('field' in ast) return [formatFilterLeaf(ast)];
  return [];
}

/** 解析 HH:mm；非法返回 null */
export function parseScheduleHm(hm: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** 后台 exception-order-push 为每 15 分钟一轮，定点分钟需落在 00/15/30/45 */
export function isCronQuarterMinute(minute: number): boolean {
  return minute === 0 || minute === 15 || minute === 30 || minute === 45;
}

export function listMisalignedDailyTimes(timesTextOrList: string | string[]): string[] {
  const times = Array.isArray(timesTextOrList)
    ? timesTextOrList
    : timesTextOrList
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
  const bad: string[] = [];
  for (const t of times) {
    const parsed = parseScheduleHm(t);
    if (!parsed) {
      bad.push(t);
      continue;
    }
    if (!isCronQuarterMinute(parsed.minute)) bad.push(t);
  }
  return bad;
}

/** 把时间点对齐到最近的 :00/:15/:30/:45（优先不晚于原时间的一刻；如 16:48→16:45） */
export function snapToCronQuarter(hm: string): string {
  const parsed = parseScheduleHm(hm);
  if (!parsed) return hm.trim();
  const total = parsed.hour * 60 + parsed.minute;
  const snapped = Math.floor(total / 15) * 15;
  const hour = Math.floor(snapped / 60) % 24;
  const minute = snapped % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function describeSchedule(
  scheduleType: string,
  scheduleConfig: Record<string, unknown> | null | undefined,
): string {
  const cfg = scheduleConfig ?? {};
  const wd = cfg.weekdaysOnly ? '（仅工作日）' : '';
  if (scheduleType === 'cron') {
    const expr = String(cfg.cron ?? '').trim();
    return expr ? `Cron：${expr}${wd}` : '未配置 Cron';
  }
  if (scheduleType === 'daily_times') {
    const times = Array.isArray(cfg.times) ? cfg.times.map(String).filter(Boolean) : [];
    if (!times.length) return '未配置时间点';
    const bad = listMisalignedDailyTimes(times);
    const base = `每天 ${times.join('、')}${wd}（由 15 分钟巡检触发）`;
    if (!bad.length) return base;
    return `${base} · ⚠ ${bad.join('、')} 未对齐 :00/:15/:30/:45，可能错过预期整点`;
  }
  const mins = Number(cfg.minutes ?? 30);
  const freq = mins >= 60 && mins % 60 === 0 ? `每 ${mins / 60} 小时` : `每 ${mins} 分钟`;
  const active = cfg.activeHours as { start?: string; end?: string } | undefined;
  const range = active?.start && active?.end ? `（${active.start}-${active.end}）` : '';
  return `${freq}${range}${wd}（15 分钟巡检内判断是否到期）`;
}

export function describeAggregation(rule: ExceptionPushRule): string {
  const mode = rule.aggregationMode ?? 'detail_list';
  const cfg = (rule.aggregationConfig ?? {}) as { groupByField?: string; topN?: number };
  if (mode === 'summary_by_field') {
    return `按「${cfg.groupByField || '二级团队'}」汇总条数`;
  }
  if (mode === 'summary_plus_top') {
    return `按「${cfg.groupByField || '二级团队'}」汇总 + Top ${cfg.topN ?? 15} 明细`;
  }
  return '合并明细清单';
}

export function sourceLabelByKey(
  key: string,
  sources: ExceptionSourceMeta[],
): string {
  return sources.find((s) => s.key === key)?.label ?? key;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '尚未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
