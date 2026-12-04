import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  FileEdit,
  History,
  Layers,
  ListChecks,
} from 'lucide-react';
import {
  api,
  type RuleModuleView,
  type RuleParamSetStatus,
  type RuleParamSetView,
  type RuleParamSpec,
  type RuleResolvedView,
  type RuleSimulationHealthRow,
  type RuleSimulationRow,
} from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/PageHeader';
import { useCurrentUser, useMyMenus } from '@/hooks/useAuth';
import { collectMenuIds } from '@/lib/menu-utils';
import { cn, formatDateTimeCst } from '@/lib/utils';

const STATUS_LABEL: Record<RuleParamSetStatus, string> = {
  draft: '草稿',
  pending_approval: '待审批',
  active: '生效中',
  archived: '已归档',
};

const SCOPE_LABEL: Record<string, string> = {
  global: '全局',
  project_group: '项目组',
  category: '品类',
  warehouse: '仓库',
  sku: 'SKU',
};

/** 参数集列表展示顺序：待审批优先，便于管理员处理 */
const STATUS_ORDER: RuleParamSetStatus[] = ['pending_approval', 'draft', 'active', 'archived'];

const STATUS_SECTION: Record<
  RuleParamSetStatus,
  { icon: typeof ClipboardList; tone: string; empty: string }
> = {
  pending_approval: {
    icon: ClipboardList,
    tone: 'border-orange-200 bg-orange-50/60',
    empty: '暂无待审批参数集',
  },
  draft: {
    icon: FileEdit,
    tone: 'border-border bg-muted/20',
    empty: '暂无草稿',
  },
  active: {
    icon: CheckCircle2,
    tone: 'border-green-200 bg-green-50/40',
    empty: '暂无生效覆盖，计算侧使用代码默认值',
  },
  archived: {
    icon: History,
    tone: 'border-border bg-muted/10',
    empty: '暂无归档版本',
  },
};

const WORKFLOW_STEPS = [
  { step: '1', title: '建草稿', desc: '只填要改的参数' },
  { step: '2', title: '试算', desc: '对比建议量与灯色' },
  { step: '3', title: '提交审批', desc: 'PMC 提交' },
  { step: '4', title: '生效', desc: '管理员审批后生效' },
] as const;

function scopeText(set: Pick<RuleParamSetView, 'scopeType' | 'scopeValue'>): string {
  return set.scopeType === 'global' ? '全局' : `${SCOPE_LABEL[set.scopeType] ?? set.scopeType}：${set.scopeValue}`;
}

function formatValue(spec: RuleParamSpec, value: unknown): string {
  if (value === undefined) return '—';
  if (spec.kind === 'boolean') return value ? '开' : '关';
  if (spec.kind === 'enum') return spec.options.find((o) => o.value === value)?.label ?? String(value);
  return `${value}${spec.unit ? ` ${spec.unit}` : ''}`;
}

function StatusBadge({ status }: { status: RuleParamSetStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
        status === 'active' && 'bg-green-100 text-green-700',
        status === 'pending_approval' && 'bg-orange-100 text-orange-700',
        status === 'draft' && 'bg-muted text-text-sub',
        status === 'archived' && 'bg-muted/60 text-text-hint',
      )}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

function ModuleOverview(props: {
  module: RuleModuleView;
  sets: RuleParamSetView[];
  canEdit: boolean;
  onCreateDraft: () => void;
}) {
  const { module, sets, canEdit, onCreateDraft } = props;
  const counts = useMemo(() => {
    const c = { draft: 0, pending_approval: 0, active: 0, archived: 0 };
    for (const s of sets) c[s.status] += 1;
    return c;
  }, [sets]);
  const paramCount = Object.keys(module.params).length;
  const usingDefaultsOnly = counts.active === 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle>{module.name}</CardTitle>
            <p className="text-sm text-text-sub">{module.description}</p>
          </div>
          {canEdit && (
            <Button size="sm" onClick={onCreateDraft}>
              新建参数覆盖
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-md border border-border bg-layout/40 px-3 py-3">
            <p className="text-xs text-text-sub">可调参数</p>
            <p className="mt-1 font-mono text-xl text-text-main">{paramCount}</p>
          </div>
          <div className="rounded-md border border-green-200 bg-green-50/50 px-3 py-3">
            <p className="text-xs text-text-sub">生效中覆盖</p>
            <p className="mt-1 font-mono text-xl text-green-700">{counts.active}</p>
          </div>
          <div className="rounded-md border border-orange-200 bg-orange-50/50 px-3 py-3">
            <p className="text-xs text-text-sub">待审批</p>
            <p className="mt-1 font-mono text-xl text-orange-700">{counts.pending_approval}</p>
          </div>
          <div className="rounded-md border border-border bg-layout/40 px-3 py-3">
            <p className="text-xs text-text-sub">草稿 / 归档</p>
            <p className="mt-1 font-mono text-xl text-text-main">
              {counts.draft}
              <span className="mx-1 text-text-hint">/</span>
              {counts.archived}
            </p>
          </div>
        </div>

        <div className="rounded-md border border-border bg-layout/30 px-4 py-3">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-text-main">
            <ListChecks className="h-4 w-4 text-primary" aria-hidden />
            这里做什么
          </div>
          <p className="text-sm text-text-sub">
            {module.code === 'replenishment' ? (
              <>
                调整<strong className="font-medium text-text-main">补货计算参数</strong>
                （覆盖天数、安全库存、黄灯联动等），不是另选一套算法策略。
                SKU 红黄绿补货灯仍在商品主数据维护；本页改的是计算时用的阈值与开关。
              </>
            ) : module.code === 'shipment' ? (
              <>
                调整<strong className="font-medium text-text-main">紧急发货余量</strong>与
                <strong className="font-medium text-text-main">发货余量</strong>
                。未覆盖的范围继续用代码默认（紧急 7 天、发货 15 天）。
              </>
            ) : (
              <>
                调整<strong className="font-medium text-text-main">预警分档</strong>
                与近断货保护。未覆盖的范围继续用代码默认（紧缺 90、下单 120、健康 150、轻度超储 180、超储 300、近断货保护 120）。
              </>
            )}
          </p>
          <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {WORKFLOW_STEPS.map((s) => (
              <li
                key={s.step}
                className="flex items-start gap-2 rounded-md border border-border/80 bg-card px-3 py-2"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-medium text-primary">
                  {s.step}
                </span>
                <span>
                  <span className="block text-sm text-text-main">
                    {module.code !== 'replenishment' && s.step === '2' ? '跳过试算' : s.title}
                  </span>
                  <span className="text-xs text-text-hint">
                    {module.code !== 'replenishment' && s.step === '2' ? '本模块没有建议量试算' : s.desc}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </div>

        {usingDefaultsOnly ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed border-border px-4 py-3">
            <div className="flex items-start gap-2">
              <Layers className="mt-0.5 h-4 w-4 shrink-0 text-text-hint" aria-hidden />
              <div className="text-sm">
                <p className="text-text-main">当前全部使用代码默认值</p>
                <p className="text-text-sub">
                  {module.code === 'shipment'
                    ? '例如紧急发货余量 7 天、发货余量 15 天。需要改口径时再新建覆盖草稿。'
                    : module.code === 'alert'
                      ? '例如紧缺下单上限 90 天、健康上限 150 天、超储上限 300 天。需要改口径时再新建覆盖草稿。'
                      : '例如单次覆盖 30 天、安全库存 14 天、黄灯联动开启。需要改口径时再新建覆盖草稿。'}
                </p>
              </div>
            </div>
            {canEdit && (
              <Button size="sm" variant="outline" onClick={onCreateDraft}>
                从默认值开始调整
              </Button>
            )}
          </div>
        ) : (
          <p className="text-sm text-text-sub">
            已有 {counts.active} 份生效覆盖；未覆盖的键仍继承代码默认或上层范围。
          </p>
        )}

        {module.code === 'replenishment' && (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden />
            <p className="text-xs text-text-sub">
              <span className="font-medium text-text-main">生效范围：</span>
              补货任务、SKU 规划、预警、驾驶舱分档、需求计划发布快照、安全库存建议和存销分析都会读取已生效参数。出货余量与预警分档在对应标签页维护。
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ParamInput(props: { spec: RuleParamSpec; value: unknown; onChange: (v: unknown) => void }) {
  const { spec, value, onChange } = props;
  const selectClass =
    'h-8 rounded-md border border-input bg-background px-2 text-sm text-text-main focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary';
  if (spec.kind === 'boolean') {
    return (
      <select
        className={selectClass}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}
      >
        <option value="">不覆盖</option>
        <option value="true">开</option>
        <option value="false">关</option>
      </select>
    );
  }
  if (spec.kind === 'enum') {
    return (
      <select
        className={selectClass}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      >
        <option value="">不覆盖</option>
        {spec.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <Input
      className="h-8 w-28 font-mono"
      type="number"
      step={spec.kind === 'int' ? 1 : 0.01}
      min={spec.min}
      max={spec.max}
      placeholder="不覆盖"
      value={value === undefined ? '' : String(value)}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
    />
  );
}

function DraftEditor(props: {
  module: RuleModuleView;
  canEdit: boolean;
  open: boolean;
  editing: RuleParamSetView | null;
  projectGroups: Array<{ code: string; name: string }>;
  warehouses: Array<{ code: string; name: string }>;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { module, canEdit, open, editing, projectGroups, warehouses, onClose, onCreated } = props;
  const [scopeType, setScopeType] = useState(editing?.scopeType ?? module.scopes[0] ?? 'global');
  const [scopeValue, setScopeValue] = useState(editing?.scopeType === 'global' ? '' : (editing?.scopeValue ?? ''));
  const [params, setParams] = useState<Record<string, unknown>>(editing?.params ?? {});
  const [note, setNote] = useState(editing?.note ?? '');
  const [error, setError] = useState<string | null>(null);
  const scopeChoices = scopeType === 'warehouse' ? warehouses : projectGroups;
  const save = useMutation({
    mutationFn: () => {
      const patch = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));
      if (editing) {
        return api.updateRuleParamSet(module.code, editing.id, { params: patch, note });
      }
      return api.createRuleParamSet(module.code, {
        scopeType,
        scopeValue: scopeType === 'global' ? undefined : scopeValue,
        params: patch,
        note,
      });
    },
    onSuccess: () => {
      setParams({});
      setNote('');
      setError(null);
      onCreated();
      onClose();
    },
    onError: (err: Error) => setError(err.message),
  });
  if (!canEdit || !open) return null;
  return (
    <Card className="border border-primary/20 ring-1 ring-primary/10">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{editing ? '编辑草稿' : '新建参数覆盖草稿'}</CardTitle>
            <p className="mt-1 text-sm text-text-sub">
              {module.code === 'shipment'
                ? '不是换策略，而是覆盖默认余量。例如：某仓库把「发货余量」从 15 天改成 10 天。留空的参数继续继承默认值 / 上层范围。'
                : module.code === 'alert'
                  ? '不是换策略，而是覆盖默认分档。例如：把全局「健康上限」从 150 天改成 160 天。留空的参数继续继承默认值 / 上层范围。'
                  : '不是换策略，而是覆盖默认参数。例如：某项目组把「单次补货覆盖天数」从 30 改成 45，或关闭「黄灯联动」。留空的参数继续继承默认值 / 上层范围。'}
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            收起
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-text-sub">作用范围</span>
          <select
            className="h-8 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
            value={scopeType}
            disabled={Boolean(editing)}
            onChange={(e) => {
              setScopeType(e.target.value);
              setScopeValue('');
            }}
          >
            {module.scopes.map((s) => (
              <option key={s} value={s}>
                {SCOPE_LABEL[s] ?? s}
              </option>
            ))}
          </select>
          {scopeType !== 'global' && (
            <select
              className="h-8 max-w-xs rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              value={scopeValue}
              disabled={Boolean(editing)}
              onChange={(e) => setScopeValue(e.target.value)}
            >
              <option value="">{scopeType === 'warehouse' ? '选择仓库' : '选择项目组'}</option>
              {scopeValue && !scopeChoices.some((item) => item.code === scopeValue) && (
                <option value={scopeValue}>{scopeValue}</option>
              )}
              {scopeChoices.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.code}
                  {item.name && item.name !== item.code ? ` ${item.name}` : ''}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          {Object.entries(module.params).map(([key, spec]) => (
            <label
              key={key}
              className="flex items-center justify-between gap-3 rounded-md border border-border/80 bg-layout/40 px-3 py-2.5"
            >
              <span className="min-w-0" title={spec.help}>
                <span className="block truncate text-text-main">{spec.label}</span>
                <span className="text-xs text-text-hint">默认 {formatValue(spec, spec.default)}</span>
              </span>
              <ParamInput
                spec={spec}
                value={params[key]}
                onChange={(v) => setParams((prev) => ({ ...prev, [key]: v }))}
              />
            </label>
          ))}
        </div>
        <Input
          placeholder="修改说明（必填），例如：UK 仓缩短覆盖天数以降低超储"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-text-hint">
            {module.code === 'replenishment'
              ? '保存后出现在下方「草稿」分组，须试算再提交审批。'
              : '保存后出现在下方「草稿」分组，可直接提交审批，无需试算。'}
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={save.isPending || !note.trim() || (scopeType !== 'global' && !scopeValue)}
              onClick={() => save.mutate()}
            >
              {save.isPending ? '保存中…' : editing ? '保存修改' : '保存草稿'}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function SimulationPanel(props: { module: RuleModuleView; set: RuleParamSetView; onDone: () => void }) {
  const [skuText, setSkuText] = useState('');
  const [projectGroup, setProjectGroup] = useState('');
  const [rows, setRows] = useState<RuleSimulationRow[] | null>(null);
  const [healthRows, setHealthRows] = useState<RuleSimulationHealthRow[]>([]);
  const [summary, setSummary] = useState<{
    truncated: boolean;
    matchedCount: number;
    skuCount: number;
    maxSkus: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () =>
      api.simulateRuleParamSet(props.module.code, props.set.id, {
        skuCodes: skuText.split(/[\s,，]+/).filter(Boolean),
        projectGroup: projectGroup || undefined,
      }),
    onSuccess: (data) => {
      setRows(data.rows);
      setHealthRows(data.healthRows ?? []);
      setSummary({
        truncated: Boolean(data.truncated),
        matchedCount: data.matchedCount ?? data.skuCount,
        skuCount: data.skuCount,
        maxSkus: data.maxSkus,
      });
      setError(null);
      props.onDone();
    },
    onError: (err: Error) => setError(err.message),
  });
  return (
    <div className="mt-3 space-y-3 rounded-md border border-border bg-layout/50 p-3 text-sm">
      <p className="text-xs text-text-sub">
        对比当前生效参数与本草稿。建议量有变化的行，以及只改了健康灯、没有建议量的行都会列出。项目组超过 50 个 SKU 时按近月销量取前 50 个。
      </p>
      <div className="flex flex-wrap gap-2">
        <Input
          className="h-8 w-72"
          placeholder="SKU 编码，逗号或空格分隔"
          value={skuText}
          onChange={(e) => setSkuText(e.target.value)}
        />
        <Input
          className="h-8 w-40"
          placeholder="或项目组编码"
          value={projectGroup}
          onChange={(e) => setProjectGroup(e.target.value)}
        />
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? '试算中…' : '开始试算'}
        </Button>
      </div>
      {error && <p className="text-destructive">{error}</p>}
      {summary?.truncated && (
        <p className="text-text-sub">
          匹配 {summary.matchedCount} 个 SKU，按近月销量取前 {summary.skuCount} 个（上限 {summary.maxSkus}）。
        </p>
      )}
      {rows && rows.length === 0 && healthRows.length === 0 && (
        <p className="text-text-sub">与当前生效参数相比，建议量和健康灯都无变化。</p>
      )}
      {healthRows.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-border bg-card">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b bg-layout/60 text-xs text-text-sub">
                <th className="px-3 py-2 font-medium">健康灯变化</th>
                <th className="px-3 py-2 font-medium">范围</th>
                <th className="px-3 py-2 font-medium">当前</th>
                <th className="px-3 py-2 font-medium">草稿</th>
              </tr>
            </thead>
            <tbody>
              {healthRows.map((r) => (
                <tr key={`h-${r.skuCode}-${r.warehouseCode}`} className="border-t border-border/60">
                  <td className="px-3 py-2 font-mono text-xs">{r.skuCode}</td>
                  <td className="px-3 py-2">{r.warehouseCode}</td>
                  <td className="px-3 py-2">{r.before ?? '—'}</td>
                  <td className="px-3 py-2">{r.after ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-border bg-card">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b bg-layout/60 text-xs text-text-sub">
                <th className="px-3 py-2 font-medium">SKU</th>
                <th className="px-3 py-2 font-medium">仓</th>
                <th className="px-3 py-2 font-medium">当前建议量</th>
                <th className="px-3 py-2 font-medium">草稿建议量</th>
                <th className="px-3 py-2 font-medium">当前灯</th>
                <th className="px-3 py-2 font-medium">草稿灯</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.skuCode}-${r.warehouseCode}`} className="border-t border-border/60">
                  <td className="px-3 py-2 font-mono text-xs">{r.skuCode}</td>
                  <td className="px-3 py-2">{r.warehouseCode === 'NETWORK' ? '网络' : r.warehouseCode}</td>
                  <td className="px-3 py-2 font-mono">{r.before?.suggestedQty ?? '不建议'}</td>
                  <td className="px-3 py-2 font-mono">{r.after?.suggestedQty ?? '不建议'}</td>
                  <td className="px-3 py-2">{r.before?.healthStatus ?? '—'}</td>
                  <td className="px-3 py-2">{r.after?.healthStatus ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ParamSetCard(props: {
  module: RuleModuleView;
  set: RuleParamSetView;
  canEdit: boolean;
  isAdmin: boolean;
  openSim: boolean;
  onToggleSim: () => void;
  onChanged: () => void;
  onEdit?: () => void;
  actionPending: boolean;
  onAction: (input: {
    id: string;
    action: 'submit' | 'approve' | 'reject' | 'restore';
    reviewNote?: string;
  }) => void;
}) {
  const { module, set, canEdit, isAdmin, openSim, onToggleSim, onChanged, onEdit, actionPending, onAction } = props;
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState('');

  return (
    <div className="rounded-md border border-border bg-card p-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-text-main">{scopeText(set)}</span>
            <span className="font-mono text-xs text-text-hint">v{set.version}</span>
            <StatusBadge status={set.status} />
            {set.simulatedAt && set.status === 'draft' && (
              <span className="text-xs text-green-700">已试算</span>
            )}
          </div>
          <p className="text-xs text-text-hint">更新于 {formatDateTimeCst(set.updatedAt)}</p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {canEdit && set.status === 'draft' && (
            <>
              {onEdit && (
                <Button size="sm" variant="outline" onClick={onEdit}>
                  编辑
                </Button>
              )}
              {module.code === 'replenishment' && (
                <Button size="sm" variant="outline" onClick={onToggleSim}>
                  {openSim ? '收起试算' : '试算'}
                </Button>
              )}
              <Button
                size="sm"
                disabled={(module.code === 'replenishment' && !set.simulatedAt) || actionPending}
                title={
                  module.code === 'replenishment' && !set.simulatedAt ? '请先试算后再提交' : undefined
                }
                onClick={() => onAction({ id: set.id, action: 'submit' })}
              >
                提交审批
              </Button>
            </>
          )}
          {isAdmin && set.status === 'pending_approval' && (
            <>
              <Button
                size="sm"
                disabled={actionPending}
                onClick={() => onAction({ id: set.id, action: 'approve' })}
              >
                审批生效
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={actionPending}
                onClick={() => {
                  setRejectOpen((v) => !v);
                  setRejectNote('');
                }}
              >
                驳回
              </Button>
            </>
          )}
          {canEdit && set.status === 'archived' && (
            <Button
              size="sm"
              variant="outline"
              disabled={actionPending}
              onClick={() => onAction({ id: set.id, action: 'restore' })}
            >
              恢复为草稿
            </Button>
          )}
        </div>
      </div>

      <ul className="mt-3 grid gap-1.5 md:grid-cols-2">
        {Object.entries(set.params).map(([key, value]) => {
          const spec = module.params[key];
          return (
            <li key={key} className="rounded-md bg-layout/50 px-2.5 py-1.5 text-sm">
              <span className="text-text-sub">{spec ? spec.label : `${key}（已废弃）`}：</span>
              <span className="font-mono text-text-main">
                {spec ? formatValue(spec, value) : String(value)}
              </span>
            </li>
          );
        })}
      </ul>

      {set.note && <p className="mt-2 text-xs text-text-sub">说明：{set.note}</p>}
      {set.reviewNote && (
        <p className="mt-1 text-xs text-destructive">驳回原因：{set.reviewNote}</p>
      )}

      {rejectOpen && (
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md border border-orange-200 bg-orange-50/50 p-3">
          <div className="min-w-[220px] flex-1 space-y-1">
            <label className="text-xs text-text-sub">驳回原因（必填）</label>
            <Input
              className="h-8"
              placeholder="请填写驳回原因"
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={actionPending || !rejectNote.trim()}
            onClick={() => {
              onAction({ id: set.id, action: 'reject', reviewNote: rejectNote.trim() });
              setRejectOpen(false);
              setRejectNote('');
            }}
          >
            确认驳回
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRejectOpen(false)}>
            取消
          </Button>
        </div>
      )}

      {openSim && <SimulationPanel module={module} set={set} onDone={onChanged} />}
    </div>
  );
}

function ParamSetList(props: {
  module: RuleModuleView;
  sets: RuleParamSetView[];
  canEdit: boolean;
  isAdmin: boolean;
  onChanged: () => void;
  onCreateDraft: () => void;
  onEditDraft: (set: RuleParamSetView) => void;
  onApproved?: () => void;
}) {
  const { module, sets, canEdit, isAdmin, onChanged, onCreateDraft, onEditDraft, onApproved } = props;
  const [openSim, setOpenSim] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const action = useMutation({
    mutationFn: (input: {
      id: string;
      action: 'submit' | 'approve' | 'reject' | 'restore';
      reviewNote?: string;
    }) => api.ruleParamSetAction(module.code, input.id, input.action, { reviewNote: input.reviewNote }),
    onSuccess: (_data, variables) => {
      setError(null);
      onChanged();
      if (variables.action === 'approve') onApproved?.();
    },
    onError: (err: Error) => setError(err.message),
  });

  const grouped = useMemo(() => {
    const map: Record<RuleParamSetStatus, RuleParamSetView[]> = {
      draft: [],
      pending_approval: [],
      active: [],
      archived: [],
    };
    for (const set of sets) {
      map[set.status].push(set);
    }
    return map;
  }, [sets]);

  const pendingCount = grouped.pending_approval.length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>参数覆盖版本</CardTitle>
          {pendingCount > 0 && (
            <span className="rounded-md bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-700">
              {pendingCount} 条待审批
            </span>
          )}
        </div>
        <p className="text-sm text-text-sub">
          {module.code === 'replenishment'
            ? '按状态分组；草稿须试算后提交，审批通过后同范围旧版本自动归档'
            : '按状态分组；草稿可直接提交审批，通过后同范围旧版本自动归档'}
        </p>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        {error && <p className="text-destructive">{error}</p>}
        {sets.length === 0 && (
          <div className="rounded-md border border-dashed border-border px-4 py-10 text-center">
            <p className="text-text-main">还没有参数覆盖版本</p>
            <p className="mt-1 text-text-sub">
              {module.code === 'replenishment'
                ? '现在补货按代码默认值运行。需要改某个阈值时，创建一份覆盖草稿即可。'
                : '现在按代码默认值运行。需要改某个阈值时，创建一份覆盖草稿即可。'}
            </p>
            {canEdit && (
              <Button className="mt-4" size="sm" onClick={onCreateDraft}>
                新建参数覆盖
              </Button>
            )}
          </div>
        )}
        {STATUS_ORDER.map((status) => {
          const items = grouped[status];
          if (sets.length === 0) return null;
          if (status === 'archived' && items.length === 0) return null;
          const meta = STATUS_SECTION[status];
          const Icon = meta.icon;
          return (
            <section key={status} className={cn('space-y-2 rounded-md border p-3', meta.tone)}>
              <div className="flex items-center gap-2">
                <Icon className="h-4 w-4 text-text-sub" aria-hidden />
                <h4 className="text-sm font-medium text-text-main">{STATUS_LABEL[status]}</h4>
                <span className="font-mono text-xs text-text-hint">{items.length}</span>
              </div>
              {items.length === 0 ? (
                <p className="px-1 py-2 text-xs text-text-hint">{meta.empty}</p>
              ) : (
                <div className="space-y-2">
                  {items.map((set) => (
                    <ParamSetCard
                      key={set.id}
                      module={module}
                      set={set}
                      canEdit={canEdit}
                      isAdmin={isAdmin}
                      openSim={openSim === set.id}
                      onToggleSim={() => setOpenSim(openSim === set.id ? null : set.id)}
                      onChanged={onChanged}
                      onEdit={set.status === 'draft' ? () => onEditDraft(set) : undefined}
                      actionPending={action.isPending}
                      onAction={(input) => action.mutate(input)}
                    />
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </CardContent>
    </Card>
  );
}

function EffectiveTable(props: { module: RuleModuleView; sets: RuleParamSetView[] }) {
  const active = props.sets.filter((s) => s.status === 'active');
  const global = active.find((s) => s.scopeType === 'global');
  const overrides = active.filter((s) => s.scopeType !== 'global');
  const hasAnyOverride = active.length > 0;
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>当前生效参数一览</CardTitle>
          {!hasAnyOverride && (
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-text-sub">全部默认</span>
          )}
        </div>
        <p className="text-sm text-text-sub">
          解析优先级：代码默认 → 全局 → 项目组 → 仓库（越具体越优先）
        </p>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b bg-layout/60 text-text-sub">
                <th className="px-3 py-2.5 font-medium">参数</th>
                <th className="px-3 py-2.5 font-medium">默认值</th>
                <th className="px-3 py-2.5 font-medium">全局覆盖</th>
                <th className="px-3 py-2.5 font-medium">其他层覆盖</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(props.module.params).map(([key, spec]) => {
                const overrideText = overrides
                  .filter((s) => key in s.params)
                  .map((s) => `${scopeText(s)} = ${formatValue(spec, s.params[key])}`)
                  .join('；');
                return (
                  <tr key={key} className="border-t border-border/60">
                    <td className="px-3 py-2.5 text-text-main" title={spec.help}>
                      <span className="block">{spec.label}</span>
                      {spec.help && (
                        <span className="mt-0.5 block text-xs font-normal text-text-hint line-clamp-1">
                          {spec.help}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-text-sub">
                      {formatValue(spec, spec.default)}
                    </td>
                    <td className="px-3 py-2.5 font-mono">
                      {global && key in global.params ? (
                        <span className="text-primary">{formatValue(spec, global.params[key])}</span>
                      ) : (
                        <span className="text-text-hint">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-text-sub">
                      {overrideText || <span className="text-text-hint">—</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function sourceLabel(source: RuleResolvedView['sources'][string]): string {
  if (source === 'default') return '代码默认';
  const layer = SCOPE_LABEL[source.scopeType] ?? source.scopeType;
  return source.scopeType === 'global' ? '全局覆盖' : `${layer} ${source.scopeValue}`;
}

function ResolvedLookup(props: { module: RuleModuleView }) {
  const [skuCode, setSkuCode] = useState('');
  const [projectGroup, setProjectGroup] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const [result, setResult] = useState<RuleResolvedView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lookup = useMutation({
    mutationFn: () =>
      api.getRuleResolved(props.module.code, {
        skuCode: skuCode.trim() || undefined,
        projectGroup: projectGroup.trim() || undefined,
        warehouse: warehouse.trim() || undefined,
      }),
    onSuccess: (data) => {
      setResult(data);
      setError(null);
    },
    onError: (err: Error) => setError(err.message),
  });
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle>查看某个 SKU 的最终参数</CardTitle>
        <p className="text-sm text-text-sub">按 SKU 带出项目组，再叠加所选仓库，显示每个参数来自哪一层。</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Input
            className="h-8 w-40"
            placeholder="SKU 编码"
            value={skuCode}
            onChange={(e) => setSkuCode(e.target.value)}
          />
          <Input
            className="h-8 w-36"
            placeholder="或项目组"
            value={projectGroup}
            onChange={(e) => setProjectGroup(e.target.value)}
          />
          <Input
            className="h-8 w-32"
            placeholder="仓库编码"
            value={warehouse}
            onChange={(e) => setWarehouse(e.target.value)}
          />
          <Button size="sm" variant="outline" disabled={lookup.isPending} onClick={() => lookup.mutate()}>
            {lookup.isPending ? '查询中…' : '查看来源'}
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {result && (
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b bg-layout/60 text-text-sub">
                  <th className="px-3 py-2 font-medium">参数</th>
                  <th className="px-3 py-2 font-medium">生效值</th>
                  <th className="px-3 py-2 font-medium">来源</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(props.module.params).map(([key, spec]) => (
                  <tr key={key} className="border-t border-border/60">
                    <td className="px-3 py-2">{spec.label}</td>
                    <td className="px-3 py-2 font-mono">{formatValue(spec, result.values[key])}</td>
                    <td className="px-3 py-2 text-text-sub">{sourceLabel(result.sources[key] ?? 'default')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function RuleCenterPage() {
  const queryClient = useQueryClient();
  const { data: user } = useCurrentUser();
  const menusQuery = useMyMenus();
  const roleCode = user?.role.code ?? '';
  const isAdmin = roleCode === 'super_admin';
  const canEdit =
    isAdmin ||
    Boolean(
      menusQuery.data &&
        [...collectMenuIds(menusQuery.data).values()].some((menu) => menu.code === 'system.rules'),
    );
  const modulesQuery = useQuery({ queryKey: ['rule-modules'], queryFn: api.getRuleModules });
  const modules = modulesQuery.data?.items ?? [];
  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [editing, setEditing] = useState<RuleParamSetView | null>(null);
  const [activatedHint, setActivatedHint] = useState(false);
  const [recalcMessage, setRecalcMessage] = useState<string | null>(null);
  const recalc = useMutation({
    mutationFn: () => api.runReplenishmentForecast(),
    onSuccess: () => {
      setRecalcMessage('已启动库存健康重算（不写入备货建议），请到「定时任务」查看进度。');
      setActivatedHint(false);
    },
    onError: (err: Error) => setRecalcMessage(err.message),
  });
  const scopeOptions = useQuery({
    queryKey: ['rule-scope-options'],
    queryFn: api.getRuleScopeOptions,
  });
  const module = useMemo(
    () => modules.find((m) => m.code === activeCode) ?? modules[0],
    [modules, activeCode],
  );
  const setsQuery = useQuery({
    queryKey: ['rule-param-sets', module?.code],
    queryFn: () => api.getRuleParamSets(module!.code),
    enabled: Boolean(module),
  });
  const sets = setsQuery.data?.items ?? [];
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['rule-param-sets', module?.code] });

  const openDraft = (set?: RuleParamSetView) => {
    setEditing(set ?? null);
    setDraftOpen(true);
    requestAnimationFrame(() => {
      document.getElementById('rule-draft-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="规则中心"
        description="调参与审批中心：覆盖备货、出货、预警的默认参数。备货须试算后提交，出货与预警可直接提交，管理员审批后生效"
      />

      {activatedHint ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">
          <p>规则已生效，默认下次 08:50 流水线应用。立即重算只刷新库存健康与安全库存，不会写入备货建议。</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={recalc.isPending}
              onClick={() => {
                if (window.confirm('确认立即重算库存健康与安全库存？不会生成备货建议，可能耗时较长。')) {
                  recalc.mutate();
                }
              }}
            >
              {recalc.isPending ? '启动中…' : '立即重算'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setActivatedHint(false)}>
              知道了
            </Button>
          </div>
        </div>
      ) : null}
      {recalcMessage ? <p className="text-sm text-text-sub">{recalcMessage}</p> : null}

      {modulesQuery.isLoading && (
        <p className="text-sm text-text-sub">加载规则模块…</p>
      )}
      {modulesQuery.isError && (
        <p className="text-sm text-destructive">规则模块加载失败，请刷新重试。</p>
      )}
      {!modulesQuery.isLoading && modules.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-text-sub">
            暂无已注册规则模块。
          </CardContent>
        </Card>
      )}

      {modules.length > 0 && (
        <div className="flex gap-1 border-b border-border">
          {modules.map((m) => (
            <button
              key={m.code}
              type="button"
              className={cn(
                'border-b-2 px-4 py-2.5 text-sm transition-colors',
                m.code === module?.code
                  ? 'border-primary font-medium text-primary'
                  : 'border-transparent text-text-sub hover:text-text-main',
              )}
              onClick={() => {
                setActiveCode(m.code);
                setDraftOpen(false);
                setEditing(null);
              }}
            >
              {m.name}
            </button>
          ))}
        </div>
      )}

      {module && (
        <>
          <ModuleOverview
            module={module}
            sets={sets}
            canEdit={canEdit}
            onCreateDraft={() => openDraft()}
          />
          <EffectiveTable module={module} sets={sets} />
          <div id="rule-draft-editor">
            <DraftEditor
              key={editing?.id ?? 'new'}
              module={module}
              canEdit={canEdit}
              open={draftOpen}
              editing={editing}
              projectGroups={scopeOptions.data?.projectGroups ?? []}
              warehouses={scopeOptions.data?.warehouses ?? []}
              onClose={() => {
                setDraftOpen(false);
                setEditing(null);
              }}
              onCreated={refresh}
            />
          </div>
          <ResolvedLookup module={module} />
          <ParamSetList
            module={module}
            sets={sets}
            canEdit={canEdit}
            isAdmin={isAdmin}
            onChanged={refresh}
            onCreateDraft={() => openDraft()}
            onEditDraft={(set) => openDraft(set)}
            onApproved={() => {
              setActivatedHint(true);
              setRecalcMessage(null);
            }}
          />
        </>
      )}
    </div>
  );
}
