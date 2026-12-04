import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ExceptionSourceFieldMeta } from '@/lib/api';

export type SimpleConditionRow = {
  field: string;
  op: string;
  value: string | boolean;
};

export type SimpleFilterGroup = {
  op: 'and' | 'or';
  children: Array<Record<string, unknown>>;
};

const OPERATORS: Array<{ value: string; label: string; kinds?: Array<'text' | 'number' | 'bool'> }> =
  [
    { value: 'eq', label: '等于' },
    { value: 'neq', label: '不等于' },
    { value: 'contains', label: '包含', kinds: ['text'] },
    { value: 'not_contains', label: '不包含', kinds: ['text'] },
    { value: 'in', label: '属于多个值（逗号分隔）', kinds: ['text'] },
    { value: 'gt', label: '大于', kinds: ['number'] },
    { value: 'gte', label: '大于等于', kinds: ['number'] },
    { value: 'lt', label: '小于', kinds: ['number'] },
    { value: 'lte', label: '小于等于', kinds: ['number'] },
    { value: 'gte_field', label: '大于等于另一字段', kinds: ['number'] },
    { value: 'empty', label: '为空' },
    { value: 'not_empty', label: '不为空' },
  ];

export function normalizeFilterGroup(ast: Record<string, unknown> | null | undefined): SimpleFilterGroup {
  if (!ast || typeof ast !== 'object') {
    return { op: 'and', children: [] };
  }
  if (ast.op === 'and' || ast.op === 'or') {
    return {
      op: ast.op,
      children: Array.isArray(ast.children) ? (ast.children as Array<Record<string, unknown>>) : [],
    };
  }
  if ('field' in ast) {
    return { op: 'and', children: [ast] };
  }
  return { op: 'and', children: [] };
}

export function FilterAstBuilder({
  value,
  fields,
  onChange,
  compact = false,
  emptyHint = '不限制条件（命中本表所有记录）',
}: {
  value: Record<string, unknown> | null | undefined;
  fields: ExceptionSourceFieldMeta[];
  onChange: (next: Record<string, unknown>) => void;
  compact?: boolean;
  emptyHint?: string;
}) {
  const group = normalizeFilterGroup(value);
  const fieldByName = new Map(fields.map((f) => [f.name, f]));

  const updateLogic = (op: 'and' | 'or') => {
    onChange({ op, children: group.children });
  };

  const addRow = () => {
    const defaultField = fields.find((f) => !f.isDerived)?.name ?? fields[0]?.name ?? '平台';
    onChange({
      op: group.op,
      children: [...group.children, { field: defaultField, op: 'eq', value: '' }],
    });
  };

  const updateRow = (idx: number, patch: Record<string, unknown>) => {
    const next = group.children.map((row, i) => (i === idx ? { ...row, ...patch } : row));
    onChange({ op: group.op, children: next });
  };

  const removeRow = (idx: number) => {
    onChange({
      op: group.op,
      children: group.children.filter((_, i) => i !== idx),
    });
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-text-sub">
          <span>满足以下</span>
          <select
            className="rounded border border-border bg-white px-2 py-1 text-xs font-medium text-text-main"
            value={group.op}
            onChange={(e) => updateLogic(e.target.value === 'or' ? 'or' : 'and')}
          >
            <option value="and">全部条件（且）</option>
            <option value="or">任一条件（或）</option>
          </select>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={addRow} className="h-7 px-2 text-xs">
          <Plus className="mr-1 h-3.5 w-3.5" />
          添加条件
        </Button>
      </div>

      {group.children.length === 0 ? (
        <div className="rounded border border-dashed border-border bg-slate-50/70 px-3 py-2 text-xs text-text-hint">
          {emptyHint}
        </div>
      ) : (
        <div className="space-y-2">
          {group.children.map((child, idx) => {
            // 嵌套子分组（如已有 seed 中的 OR 组合）允许直接可视化编辑内部或删除
            if (child.op === 'and' || child.op === 'or') {
              return (
                <div
                  key={idx}
                  className="rounded-md border border-orange-200 bg-orange-50/40 p-2.5"
                >
                  <div className="mb-1.5 flex items-center justify-between text-xs text-text-sub">
                    <span className="font-medium text-orange-700">嵌套条件组</span>
                    <button
                      type="button"
                      onClick={() => removeRow(idx)}
                      className="text-text-hint hover:text-destructive"
                      title="删除条件组"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <FilterAstBuilder
                    value={child}
                    fields={fields}
                    compact
                    onChange={(nextChild) => {
                      const next = group.children.map((r, i) => (i === idx ? nextChild : r));
                      onChange({ op: group.op, children: next });
                    }}
                  />
                </div>
              );
            }

            const fieldName = String(child.field ?? '');
            const op = String(child.op ?? 'eq');
            const meta = fieldByName.get(fieldName);
            const isBool = meta?.kind === 'bool' || typeof child.value === 'boolean';
            const noValue = op === 'empty' || op === 'not_empty';
            const isFieldCompare = op.endsWith('_field');
            const datalistId = `ep-field-vals-${idx}-${fieldName.replace(/[^a-zA-Z0-9]/g, '')}`;

            return (
              <div
                key={idx}
                className={`grid items-center gap-2 ${
                  compact ? 'grid-cols-[1fr_110px_1fr_28px]' : 'grid-cols-[1.2fr_130px_1.2fr_28px]'
                }`}
              >
                <select
                  className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                  value={fieldName}
                  onChange={(e) => {
                    const nextField = e.target.value;
                    const nextMeta = fieldByName.get(nextField);
                    updateRow(idx, {
                      field: nextField,
                      value: nextMeta?.kind === 'bool' ? true : '',
                    });
                  }}
                >
                  {!fieldByName.has(fieldName) && fieldName ? (
                    <option value={fieldName}>{fieldName}</option>
                  ) : null}
                  <optgroup label="常用与智能判定字段">
                    {fields
                      .filter((f) => f.isDerived)
                      .map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.label}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="飞书原表字段">
                    {fields
                      .filter((f) => !f.isDerived)
                      .map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.name}
                        </option>
                      ))}
                  </optgroup>
                </select>

                <select
                  className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                  value={op}
                  onChange={(e) => updateRow(idx, { op: e.target.value })}
                >
                  {OPERATORS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>

                {noValue ? (
                  <div className="text-xs text-text-hint">无需填写值</div>
                ) : isFieldCompare ? (
                  <select
                    className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                    value={String(child.value ?? '')}
                    onChange={(e) => updateRow(idx, { value: e.target.value })}
                  >
                    <option value="">选择对比字段</option>
                    {fields.map((f) => (
                      <option key={f.name} value={f.name}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                ) : isBool ? (
                  <select
                    className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                    value={String(child.value === true || child.value === 'true')}
                    onChange={(e) => updateRow(idx, { value: e.target.value === 'true' })}
                  >
                    <option value="true">是</option>
                    <option value="false">否</option>
                  </select>
                ) : (
                  <div>
                    <Input
                      className="h-8 text-xs"
                      list={meta?.sampleValues?.length ? datalistId : undefined}
                      placeholder={meta?.sampleValues?.length ? '输入或下拉选择' : '输入匹配值'}
                      value={String(child.value ?? '')}
                      onChange={(e) => updateRow(idx, { value: e.target.value })}
                    />
                    {meta?.sampleValues?.length ? (
                      <datalist id={datalistId}>
                        {meta.sampleValues.map((v) => (
                          <option key={v} value={v} />
                        ))}
                      </datalist>
                    ) : null}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => removeRow(idx)}
                  className="flex h-7 w-7 items-center justify-center rounded text-text-hint hover:bg-slate-100 hover:text-destructive"
                  title="删除条件"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
