import { coerceFilterNode, type FilterLeaf, type FilterNode } from './filter.js';

/**
 * 视图公式分页大约每 500 行 10 秒以上。超过该行数再整表拉取，
 * 会越过 Cloudflare 约 100 秒的源站超时（HTTP 524）。
 */
export const EXCEPTION_SOURCE_SEARCH_ROW_THRESHOLD = 2_000;

export type FeishuSearchOperator =
  | 'is'
  | 'isNot'
  | 'contains'
  | 'doesNotContain'
  | 'isEmpty'
  | 'isNotEmpty';

export type FeishuSearchCondition = {
  field_name: string;
  operator: FeishuSearchOperator;
  value: string[];
};

export type FeishuSearchFilter = {
  conjunction: 'and' | 'or';
  conditions?: FeishuSearchCondition[];
  children?: FeishuSearchFilter[];
};

const TEXT_OPERATORS: Partial<Record<FilterLeaf['op'], FeishuSearchOperator>> = {
  eq: 'is',
  neq: 'isNot',
  contains: 'contains',
  not_contains: 'doesNotContain',
  empty: 'isEmpty',
  not_empty: 'isNotEmpty',
};

type Narrow = { kind: 'filter'; filter: FeishuSearchFilter } | { kind: 'open' };

function scalar(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return '';
}

function leafFilter(leaf: FilterLeaf): Narrow {
  if (!leaf.field || leaf.field.startsWith('_')) return { kind: 'open' };
  const operator = TEXT_OPERATORS[leaf.op];
  if (!operator) return { kind: 'open' };
  if (operator === 'isEmpty' || operator === 'isNotEmpty') {
    return {
      kind: 'filter',
      filter: {
        conjunction: 'and',
        conditions: [{ field_name: leaf.field, operator, value: [] }],
      },
    };
  }
  const text = scalar(leaf.value);
  if (!text) return { kind: 'open' };
  return {
    kind: 'filter',
    filter: {
      conjunction: 'and',
      conditions: [{ field_name: leaf.field, operator, value: [text] }],
    },
  };
}

function isGroup(node: FilterNode): node is { op: 'and' | 'or'; children: FilterNode[] } {
  return (node.op === 'and' || node.op === 'or') && 'children' in node;
}

function narrow(node: FilterNode): Narrow {
  if (isGroup(node)) {
    const children = Array.isArray(node.children) ? node.children : [];
    if (!children.length) return { kind: 'open' };
    const parts = children.map((child) => narrow(child));
    if (node.op === 'or') {
      if (parts.some((part) => part.kind === 'open')) return { kind: 'open' };
      return combine(
        'or',
        parts.flatMap((part) => (part.kind === 'filter' ? [part.filter] : [])),
      );
    }
    return combine(
      'and',
      parts.flatMap((part) => (part.kind === 'filter' ? [part.filter] : [])),
    );
  }
  if ('field' in node && 'op' in node) return leafFilter(node);
  return { kind: 'open' };
}

function combine(conjunction: 'and' | 'or', filters: FeishuSearchFilter[]): Narrow {
  if (!filters.length) return { kind: 'open' };
  if (filters.length === 1) return { kind: 'filter', filter: filters[0]! };
  const flat = filters.every((filter) => {
    if (filter.children?.length || !filter.conditions?.length) return false;
    return filter.conditions.length === 1 || filter.conjunction === conjunction;
  });
  if (flat) {
    return {
      kind: 'filter',
      filter: {
        conjunction,
        conditions: filters.flatMap((filter) => filter.conditions ?? []),
      },
    };
  }
  return { kind: 'filter', filter: { conjunction, children: filters } };
}

/**
 * 把同一数据源上多条规则收成飞书 search filter。
 * 只下推普通文本条件；派生字段（_processing_status 等）留在本地。
 * 任一规则无法收窄时返回 null，调用方必须仍按视图整表取数，避免漏单。
 * 带 filter 的 search 会忽略 view_id，因此只应在大视图上使用。
 */
export function buildExceptionSourceSearchFilter(filterAsts: unknown[]): FeishuSearchFilter | null {
  if (!filterAsts.length) return null;
  const narrowed = filterAsts.map((ast) => {
    const node = coerceFilterNode(ast);
    if (!node) return { kind: 'open' } as Narrow;
    return narrow(node);
  });
  if (narrowed.some((item) => item.kind === 'open')) return null;
  const combined = combine(
    'or',
    narrowed.flatMap((item) => (item.kind === 'filter' ? [item.filter] : [])),
  );
  return combined.kind === 'filter' ? combined.filter : null;
}

export function shouldSearchExceptionSource(
  rowCount: number,
  filter: FeishuSearchFilter | null,
): filter is FeishuSearchFilter {
  return filter != null && rowCount > EXCEPTION_SOURCE_SEARCH_ROW_THRESHOLD;
}
