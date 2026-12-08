/**
 * 同平台换号识别与月销拼接。
 * 只根据调用方给定的历史窗口判断关系，不读取预测月之后的销量。
 */

export type LineageRole = 'successor' | 'predecessor' | 'parallel' | 'other_platform';

export type LineageSaleRow = {
  skuId: string;
  code: string;
  name: string;
  channel: string;
  saleYear: number;
  month: number;
  qtySold: number;
};

export type LineageRelated = {
  skuId: string;
  code: string;
  qtyBefore: number;
};

export type LineageNote = {
  role: Exclude<LineageRole, 'other_platform'>;
  related: LineageRelated[];
  otherPlatforms: Array<{ channel: string; code: string }>;
};

export type SkuLineageIndex = {
  noteFor(input: { skuId: string; channel: string }): LineageNote | null;
};

export type StitchedMonthlyRow = {
  saleYear: number;
  month: number;
  qtySold: number;
  countAsActive?: boolean;
};

/** 补进 12 个月日均时，d12 不得超过本编码近 6 个月日均的这个倍数。 */
export const LEVEL_BACKFILL_D12_TO_D6_CAP = 1.15;
const LEVEL_D6_DAYS = 182;
const LEVEL_D12_DAYS = 365;

export type LineageBacktestGateMetrics = {
  mainWmapePct: number;
  mainBiasPct: number;
  successorT4bBiasPct: number | null;
  successorT99BiasPct: number | null;
};

export type LineageBacktestGate = {
  pass: boolean;
  reasons: string[];
};

type Span = {
  skuId: string;
  code: string;
  name: string;
  channel: string;
  firstIdx: number;
  lastIdx: number;
  qtyBefore: number;
  qtyWindow: number;
};

const HANDOFF_MIN_BEFORE = 60;
const HANDOFF_MIN_WINDOW = 30;
const PARALLEL_MIN_WINDOW = 30;
const GAP_MIN = -6;
const GAP_MAX = 4;

export function monthIndex(year: number, month: number): number {
  return year * 12 + month;
}

function capMonthIndex(historyCapEnd: Date): number {
  return monthIndex(historyCapEnd.getUTCFullYear(), historyCapEnd.getUTCMonth() + 1);
}

function roundQty(value: number): number {
  return Math.round(value);
}

export function buildSkuLineage(input: {
  rows: LineageSaleRow[];
  historyCapEnd: Date;
  windowStart: { year: number; month: number };
  windowEnd: { year: number; month: number };
}): SkuLineageIndex {
  const windowStart = monthIndex(input.windowStart.year, input.windowStart.month);
  const windowEnd = monthIndex(input.windowEnd.year, input.windowEnd.month);
  const capIdx = capMonthIndex(input.historyCapEnd);
  const spans = new Map<string, Span>();

  for (const row of input.rows) {
    const qty = Number(row.qtySold) || 0;
    if (qty <= 0) continue;
    const idx = monthIndex(row.saleYear, row.month);
    if (idx > capIdx && idx > windowEnd) continue;
    const channel = row.channel.trim().toUpperCase();
    const key = `${row.skuId}|${channel}`;
    const name = row.name.trim();
    const existing = spans.get(key) ?? {
      skuId: row.skuId,
      code: row.code,
      name,
      channel,
      firstIdx: idx,
      lastIdx: idx,
      qtyBefore: 0,
      qtyWindow: 0,
    };
    existing.firstIdx = Math.min(existing.firstIdx, idx);
    if (idx <= capIdx) existing.lastIdx = Math.max(existing.lastIdx, idx);
    if (idx < windowStart) existing.qtyBefore += qty;
    if (idx >= windowStart && idx <= windowEnd && idx <= capIdx) existing.qtyWindow += qty;
    spans.set(key, existing);
  }

  const groups = new Map<string, Span[]>();
  const byName = new Map<string, Span[]>();
  for (const span of spans.values()) {
    const groupKey = `${span.name}||${span.channel}`;
    const group = groups.get(groupKey) ?? [];
    group.push(span);
    groups.set(groupKey, group);
    const named = byName.get(span.name) ?? [];
    named.push(span);
    byName.set(span.name, named);
  }

  const notes = new Map<string, LineageNote>();
  const ensure = (span: Span): LineageNote => {
    const key = `${span.skuId}|${span.channel}`;
    const note = notes.get(key) ?? { role: 'parallel', related: [], otherPlatforms: [] };
    notes.set(key, note);
    return note;
  };

  for (const group of groups.values()) {
    const candidates: Array<{ predecessor: Span; successor: Span }> = [];
    for (const predecessor of group) {
      for (const successor of group) {
        if (predecessor.skuId === successor.skuId) continue;
        const gap = successor.firstIdx - predecessor.lastIdx;
        if (
          predecessor.qtyBefore >= HANDOFF_MIN_BEFORE &&
          successor.qtyWindow >= HANDOFF_MIN_WINDOW &&
          predecessor.qtyWindow * 2 < successor.qtyWindow &&
          successor.firstIdx > predecessor.firstIdx &&
          gap >= GAP_MIN &&
          gap <= GAP_MAX
        ) {
          candidates.push({ predecessor, successor });
        }
      }
    }
    const bestBySuccessor = new Map<string, { predecessor: Span; successor: Span }>();
    for (const pair of candidates) {
      const key = pair.successor.skuId;
      const current = bestBySuccessor.get(key);
      if (!current || pair.predecessor.qtyBefore > current.predecessor.qtyBefore) {
        bestBySuccessor.set(key, pair);
      }
    }
    const linked = new Set<string>();
    for (const pair of bestBySuccessor.values()) {
      linked.add(pair.predecessor.skuId);
      linked.add(pair.successor.skuId);
      const successorNote = ensure(pair.successor);
      successorNote.role = 'successor';
      successorNote.related = [
        {
          skuId: pair.predecessor.skuId,
          code: pair.predecessor.code,
          qtyBefore: pair.predecessor.qtyBefore,
        },
      ];
      const predecessorNote = ensure(pair.predecessor);
      if (predecessorNote.role !== 'successor') predecessorNote.role = 'predecessor';
      if (!predecessorNote.related.some((item) => item.skuId === pair.successor.skuId)) {
        predecessorNote.related.push({
          skuId: pair.successor.skuId,
          code: pair.successor.code,
          qtyBefore: pair.successor.qtyBefore,
        });
      }
    }
    const parallel = group.filter(
      (span) => !linked.has(span.skuId) && span.qtyWindow >= PARALLEL_MIN_WINDOW,
    );
    if (parallel.length >= 2) {
      for (const span of parallel) {
        const note = ensure(span);
        note.role = 'parallel';
        note.related = parallel
          .filter((other) => other.skuId !== span.skuId)
          .map((other) => ({ skuId: other.skuId, code: other.code, qtyBefore: other.qtyBefore }));
      }
    }
  }

  for (const [key, note] of notes) {
    const span = spans.get(key);
    if (!span) continue;
    const platforms = byName.get(span.name) ?? [];
    note.otherPlatforms = platforms
      .filter((other) => other.channel !== span.channel)
      .map((other) => ({ channel: other.channel, code: other.code }));
  }

  return {
    noteFor(input) {
      return notes.get(`${input.skuId}|${input.channel.trim().toUpperCase()}`) ?? null;
    },
  };
}

export function stitchMonthlyRows(input: {
  ownRows: StitchedMonthlyRow[];
  donorRows: Array<StitchedMonthlyRow & { skuId: string; code: string }>;
  historyCapEnd: Date;
  regionShare: number;
}): {
  rows: StitchedMonthlyRow[];
  donors: Array<{ code: string; qtyStitched: number }>;
} {
  const capIdx = capMonthIndex(input.historyCapEnd);
  const share = Number.isFinite(input.regionShare) ? input.regionShare : 0;
  const totals = new Map<string, StitchedMonthlyRow>();
  const add = (saleYear: number, month: number, qtySold: number) => {
    if (monthIndex(saleYear, month) > capIdx || qtySold === 0) return;
    const key = `${saleYear}-${month}`;
    const existing = totals.get(key);
    if (existing) existing.qtySold += qtySold;
    else totals.set(key, { saleYear, month, qtySold });
  };

  for (const row of input.ownRows) add(row.saleYear, row.month, row.qtySold);
  const donorQty = new Map<string, number>();
  for (const row of input.donorRows) {
    if (monthIndex(row.saleYear, row.month) > capIdx) continue;
    const qty = roundQty(row.qtySold * share);
    if (qty === 0) continue;
    add(row.saleYear, row.month, qty);
    donorQty.set(row.code, (donorQty.get(row.code) ?? 0) + qty);
  }

  return {
    rows: [...totals.values()].sort((a, b) => monthIndex(a.saleYear, a.month) - monthIndex(b.saleYear, b.month)),
    donors: [...donorQty.entries()].map(([code, qtyStitched]) => ({ code, qtyStitched })),
  };
}

/**
 * 近 6 个月只用本编码销量，并计入有销月数。
 * 再往前 6 个月只接受 fillRows，不计入有销月数；合计后的 12 个月日均超过近 6 个月日均的 cap 倍时，按比例削掉补量。
 * 近 6 个月以外、以及再往前超过 6 个月的补量都丢掉，避免改到趋势比和去年同窗。
 */
export function buildCappedLevelBackfill(input: {
  ownRows: Array<{ saleYear: number; month: number; qtySold: number }>;
  fillRows: Array<{ saleYear: number; month: number; qtySold: number }>;
  historyCapEnd: Date;
  d12ToD6Cap?: number;
}): {
  rows: StitchedMonthlyRow[];
  fillQty: number;
} {
  const capIdx = capMonthIndex(input.historyCapEnd);
  const recentFrom = capIdx - 5;
  const fillFrom = capIdx - 11;
  const fillTo = capIdx - 6;
  const ratioCap = input.d12ToD6Cap ?? LEVEL_BACKFILL_D12_TO_D6_CAP;

  const recent = new Map<number, StitchedMonthlyRow>();
  for (const row of input.ownRows) {
    const idx = monthIndex(row.saleYear, row.month);
    if (idx < recentFrom || idx > capIdx) continue;
    const qty = roundQty(row.qtySold);
    if (qty === 0) continue;
    const existing = recent.get(idx);
    if (existing) existing.qtySold += qty;
    else recent.set(idx, { saleYear: row.saleYear, month: row.month, qtySold: qty, countAsActive: true });
  }

  const fills = new Map<number, StitchedMonthlyRow>();
  for (const row of input.fillRows) {
    const idx = monthIndex(row.saleYear, row.month);
    if (idx < fillFrom || idx > fillTo) continue;
    const qty = roundQty(row.qtySold);
    if (qty === 0) continue;
    const existing = fills.get(idx);
    if (existing) existing.qtySold += qty;
    else fills.set(idx, { saleYear: row.saleYear, month: row.month, qtySold: qty, countAsActive: false });
  }

  const q6 = [...recent.values()].reduce((sum, row) => sum + row.qtySold, 0);
  const qFill = [...fills.values()].reduce((sum, row) => sum + row.qtySold, 0);
  const room = ratioCap * q6 * LEVEL_D12_DAYS / LEVEL_D6_DAYS - q6;
  const factor = q6 > 0 && qFill > 0 && room > 0 ? Math.min(1, room / qFill) : 0;

  const rows = [...recent.values()];
  if (factor > 0) {
    for (const fill of fills.values()) {
      const qty = factor === 1 ? fill.qtySold : Math.floor(fill.qtySold * factor);
      if (qty <= 0) continue;
      rows.push({ ...fill, qtySold: qty, countAsActive: false });
    }
  }
  rows.sort((a, b) => monthIndex(a.saleYear, a.month) - monthIndex(b.saleYear, b.month));
  const fillQty = rows.reduce((sum, row) => sum + (row.countAsActive === false ? row.qtySold : 0), 0);
  return { rows, fillQty };
}

export function countActiveMonths(
  rows: Array<{ saleYear: number; month: number; qtySold: number }>,
  start: { year: number; month: number },
  end: { year: number; month: number },
): number {
  const from = monthIndex(start.year, start.month);
  const to = monthIndex(end.year, end.month);
  const seen = new Set<number>();
  for (const row of rows) {
    if ((Number(row.qtySold) || 0) <= 0) continue;
    const idx = monthIndex(row.saleYear, row.month);
    if (idx >= from && idx <= to) seen.add(idx);
  }
  return seen.size;
}

export function evaluateLineageBacktestGate(metrics: LineageBacktestGateMetrics): LineageBacktestGate {
  const reasons: string[] = [];
  if (!(metrics.mainWmapePct <= 36.8)) {
    reasons.push(`主 KPI WMAPE ${metrics.mainWmapePct}% 高于 36.80%`);
  }
  if (!(metrics.mainBiasPct >= -5 && metrics.mainBiasPct <= 5)) {
    reasons.push(`主 KPI 偏差 ${metrics.mainBiasPct}% 超出 -5% 到 +5%`);
  }
  if (metrics.successorT4bBiasPct == null || !(metrics.successorT4bBiasPct > -33.9)) {
    reasons.push(`接班 T4B 偏差 ${metrics.successorT4bBiasPct ?? '无样本'} 没有高于 -33.9%`);
  }
  if (metrics.successorT99BiasPct == null || !(metrics.successorT99BiasPct > -50.2)) {
    reasons.push(`接班 T99 偏差 ${metrics.successorT99BiasPct ?? '无样本'} 没有高于 -50.2%`);
  }
  return { pass: reasons.length === 0, reasons };
}
