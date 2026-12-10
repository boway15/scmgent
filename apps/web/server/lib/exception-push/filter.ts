export type FilterLeaf = {
  field: string;
  op:
    | 'eq'
    | 'neq'
    | 'contains'
    | 'not_contains'
    | 'in'
    | 'empty'
    | 'not_empty'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'gte_field'
    | 'gt_field'
    | 'lte_field'
    | 'lt_field'
    | 'eq_field';
  value?: unknown;
};

export type FilterNode =
  | { op: 'and' | 'or'; children: FilterNode[] }
  | FilterLeaf;

function asScalar(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(asScalar).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('value' in obj) return asScalar(obj.value);
    if (typeof obj.text === 'string') return obj.text.trim();
    if (typeof obj.name === 'string') return obj.name.trim();
  }
  return String(value).trim();
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const s = asScalar(value).replace(/,/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function asBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  const s = asScalar(value).toLowerCase();
  return s === 'true' || s === '1' || s === '是' || s === 'yes';
}

function getField(row: Record<string, unknown>, field: string): unknown {
  return row[field];
}

function evalLeaf(row: Record<string, unknown>, leaf: FilterLeaf): boolean {
  const left = getField(row, leaf.field);
  const leftText = asScalar(left);
  const leftNum = asNumber(left);

  switch (leaf.op) {
    case 'empty':
      return leftText === '';
    case 'not_empty':
      return leftText !== '';
    case 'eq':
      if (typeof leaf.value === 'boolean') return asBool(left) === leaf.value;
      if (typeof leaf.value === 'number') return leftNum === leaf.value;
      return leftText === asScalar(leaf.value);
    case 'neq':
      if (typeof leaf.value === 'boolean') return asBool(left) !== leaf.value;
      if (typeof leaf.value === 'number') return leftNum !== leaf.value;
      return leftText !== asScalar(leaf.value);
    case 'contains':
      return leftText.includes(asScalar(leaf.value));
    case 'not_contains':
      return !leftText.includes(asScalar(leaf.value));
    case 'in': {
      const list = Array.isArray(leaf.value)
        ? leaf.value.map(asScalar)
        : asScalar(leaf.value)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
      return list.includes(leftText);
    }
    case 'gt':
      return leftNum != null && leaf.value != null && leftNum > Number(leaf.value);
    case 'gte':
      return leftNum != null && leaf.value != null && leftNum >= Number(leaf.value);
    case 'lt':
      return leftNum != null && leaf.value != null && leftNum < Number(leaf.value);
    case 'lte':
      return leftNum != null && leaf.value != null && leftNum <= Number(leaf.value);
    case 'gte_field':
    case 'gt_field':
    case 'lte_field':
    case 'lt_field':
    case 'eq_field': {
      const right = getField(row, asScalar(leaf.value));
      const rightNum = asNumber(right);
      if (leftNum == null || rightNum == null) return false;
      if (leaf.op === 'gte_field') return leftNum >= rightNum;
      if (leaf.op === 'gt_field') return leftNum > rightNum;
      if (leaf.op === 'lte_field') return leftNum <= rightNum;
      if (leaf.op === 'lt_field') return leftNum < rightNum;
      return leftNum === rightNum;
    }
    default:
      return false;
  }
}

/** jsonb 里偶发存成 JSON 字符串；解析失败时保持「无法识别则放行」。 */
export function coerceFilterNode(node: unknown): FilterNode | null {
  let current = node;
  for (let i = 0; i < 2 && typeof current === 'string'; i += 1) {
    const text = current.trim();
    if (!text) return null;
    try {
      current = JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }
  if (!current || typeof current !== 'object' || Array.isArray(current)) return null;
  return current as FilterNode;
}

export function evaluateFilter(row: Record<string, unknown>, node: unknown): boolean {
  const parsed = coerceFilterNode(node);
  if (!parsed) return true;
  if ('children' in parsed && (parsed.op === 'and' || parsed.op === 'or')) {
    const children = Array.isArray(parsed.children) ? parsed.children : [];
    if (!children.length) return true;
    if (parsed.op === 'and') return children.every((child) => evaluateFilter(row, child));
    return children.some((child) => evaluateFilter(row, child));
  }
  if ('field' in parsed && 'op' in parsed) {
    return evalLeaf(row, parsed as FilterLeaf);
  }
  return true;
}

export function matchRulesFirstMatch<T extends { filterAst: unknown; priority: number; code: string }>(
  row: Record<string, unknown>,
  rules: T[],
): T | null {
  const sorted = [...rules].sort((a, b) => a.priority - b.priority || a.code.localeCompare(b.code));
  for (const rule of sorted) {
    if (evaluateFilter(row, rule.filterAst as FilterNode)) return rule;
  }
  return null;
}

export function matchRulesIndependent<T extends { filterAst: unknown }>(
  row: Record<string, unknown>,
  rules: T[],
): T[] {
  return rules.filter((rule) => evaluateFilter(row, rule.filterAst as FilterNode));
}
