import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  api,
  type ExceptionPushRule,
  type ExceptionPushTarget,
  type ExceptionRuleSimulateResponse,
  type ExceptionSourceMeta,
} from '@/lib/api';
import { FeishuCardPreview } from './FeishuCardPreview';
import { FilterAstBuilder } from './FilterAstBuilder';
import { listMisalignedDailyTimes, snapToCronQuarter } from './formatters';
import { useBodyScrollLock } from './useBodyScrollLock';

type RouteTarget = {
  type: 'chat' | 'user';
  key: string;
  name: string;
  feishuId?: string | null;
};

type BranchItem = {
  id: string;
  name: string;
  filterAst: Record<string, unknown>;
  targets: RouteTarget[];
  at?: Array<{ type?: string; name: string; feishuId?: string }>;
  cardFields?: string[];
};

type FieldMappingItem = {
  value: string;
  target: RouteTarget;
};

type DraftState = {
  id?: string;
  name: string;
  description: string;
  sourceTableKey: string;
  filterAst: Record<string, unknown>;
  routingMode: 'static' | 'by_field' | 'branches';
  // static
  staticTargets: RouteTarget[];
  staticAt: Array<{ type?: string; name: string; feishuId?: string }>;
  // by_field
  byFieldName: string;
  byFieldMatch: 'exact' | 'contains';
  byFieldMappings: FieldMappingItem[];
  // branches
  branches: BranchItem[];
  defaultBranchName: string;
  defaultTargets: RouteTarget[];
  // aggregation & card
  aggregationMode: 'detail_list' | 'summary_by_field' | 'summary_plus_top';
  groupByField: string;
  topN: number;
  cardFields: string[];
  titleTemplate: string;
  includeBaseLink: boolean;
  // schedule
  scheduleType: 'interval' | 'daily_times' | 'cron';
  intervalMinutes: number;
  activeStart: string;
  activeEnd: string;
  dailyTimesText: string;
  cronExpr: string;
  weekdaysOnly: boolean;
  cooldownHours: number;
  runMode: 'test' | 'prod' | 'disabled';
};

function ruleToDraft(
  initial: Partial<ExceptionPushRule> | null,
  sources: ExceptionSourceMeta[],
): DraftState {
  const defaultSource = initial?.sourceTableKey || sources[0]?.key || 'neg_margin';
  const rCfg = (initial?.routingConfig ?? {}) as Record<string, unknown>;
  const aggCfg = (initial?.aggregationConfig ?? {}) as Record<string, unknown>;
  const tplCfg = (initial?.cardTemplate ?? {}) as Record<string, unknown>;
  const schCfg = (initial?.scheduleConfig ?? {}) as Record<string, unknown>;
  const activeHours = (schCfg.activeHours ?? {}) as { start?: string; end?: string };

  const routingMode: DraftState['routingMode'] =
    initial?.routingMode === 'by_field' || initial?.routingMode === 'branches'
      ? initial.routingMode
      : 'static';

  const scheduleType: DraftState['scheduleType'] =
    initial?.scheduleType === 'daily_times' || initial?.scheduleType === 'cron'
      ? initial.scheduleType
      : 'interval';

  const aggregationMode: DraftState['aggregationMode'] =
    initial?.aggregationMode === 'summary_by_field' || initial?.aggregationMode === 'summary_plus_top'
      ? initial.aggregationMode
      : 'detail_list';

  return {
    id: initial?.id,
    name: initial?.name ?? '',
    description: initial?.description ?? '',
    sourceTableKey: defaultSource,
    filterAst:
      initial?.filterAst && Object.keys(initial.filterAst).length > 0
        ? initial.filterAst
        : {
            op: 'and',
            children: [{ field: '_processing_status', op: 'neq', value: '已完成' }],
          },
    routingMode,
    staticTargets: Array.isArray(rCfg.targets) ? (rCfg.targets as RouteTarget[]) : [],
    staticAt: Array.isArray(rCfg.at)
      ? (rCfg.at as Array<{ type?: string; name: string; feishuId?: string }>)
      : [],
    byFieldName: String(rCfg.field ?? '二级团队'),
    byFieldMatch: rCfg.match === 'contains' ? 'contains' : 'exact',
    byFieldMappings: Array.isArray(rCfg.mappings) ? (rCfg.mappings as FieldMappingItem[]) : [],
    branches: Array.isArray(rCfg.branches) ? (rCfg.branches as BranchItem[]) : [],
    defaultBranchName: String(rCfg.defaultBranchName ?? '其余兜底'),
    defaultTargets: Array.isArray(rCfg.defaultTargets) ? (rCfg.defaultTargets as RouteTarget[]) : [],
    aggregationMode,
    groupByField: String(aggCfg.groupByField ?? '二级团队'),
    topN: Number(aggCfg.topN ?? tplCfg.maxLines ?? 15),
    cardFields: Array.isArray(initial?.cardFields)
      ? initial.cardFields
      : ['订单号', '平台', '仓库', 'SKU', '二级团队', '异常原因', '处理备注', '查询备注'],
    titleTemplate: String(tplCfg.titleTemplate ?? ''),
    includeBaseLink: tplCfg.includeBaseLink !== false,
    scheduleType,
    intervalMinutes: Number(schCfg.minutes ?? 30),
    activeStart: activeHours.start ?? '09:00',
    activeEnd: activeHours.end ?? '21:00',
    dailyTimesText: Array.isArray(schCfg.times) ? (schCfg.times as string[]).join(', ') : '09:00, 16:00',
    cronExpr: String(schCfg.cron ?? '0 9 * * 1-5'),
    weekdaysOnly: Boolean(schCfg.weekdaysOnly),
    cooldownHours: Number(initial?.cooldownHours ?? 24),
    runMode:
      initial?.runMode === 'prod' || initial?.runMode === 'disabled' ? initial.runMode : 'test',
  };
}

function draftToPayload(d: DraftState): Record<string, unknown> {
  let routingConfig: Record<string, unknown> = {};
  if (d.routingMode === 'static') {
    routingConfig = { targets: d.staticTargets, at: d.staticAt };
  } else if (d.routingMode === 'by_field') {
    routingConfig = {
      field: d.byFieldName || '二级团队',
      match: d.byFieldMatch,
      mappings: d.byFieldMappings,
      unmatched: 'skip',
    };
  } else {
    routingConfig = {
      branches: d.branches,
      defaultBranchName: d.defaultBranchName || '其余兜底',
      defaultTargets: d.defaultTargets,
    };
  }

  let scheduleConfig: Record<string, unknown> = { weekdaysOnly: d.weekdaysOnly };
  if (d.scheduleType === 'interval') {
    scheduleConfig = {
      minutes: Math.max(15, Number(d.intervalMinutes) || 30),
      activeHours:
        d.activeStart && d.activeEnd ? { start: d.activeStart, end: d.activeEnd } : undefined,
      weekdaysOnly: d.weekdaysOnly,
    };
  } else if (d.scheduleType === 'daily_times') {
    const times = d.dailyTimesText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    scheduleConfig = { times, weekdaysOnly: d.weekdaysOnly };
  } else {
    scheduleConfig = { cron: d.cronExpr.trim(), weekdaysOnly: d.weekdaysOnly };
  }

  return {
    name: d.name.trim(),
    description: d.description.trim() || null,
    sourceTableKey: d.sourceTableKey,
    filterAst: d.filterAst,
    routingMode: d.routingMode,
    routingConfig,
    aggregationMode: d.aggregationMode,
    aggregationConfig: {
      groupByField: d.groupByField || '二级团队',
      topN: Math.max(1, Math.min(30, Number(d.topN) || 15)),
    },
    cardTemplate: {
      titleTemplate: d.titleTemplate.trim() || undefined,
      maxLines: Math.max(1, Math.min(30, Number(d.topN) || 15)),
      includeBaseLink: d.includeBaseLink,
      atUsers: d.routingMode === 'static' ? d.staticAt : undefined,
    },
    cardFields: d.cardFields,
    scheduleType: d.scheduleType,
    scheduleConfig,
    // -1＝不冷却；0＝仅推一次；>0＝冷却小时数
    cooldownHours: (() => {
      const n = Number(d.cooldownHours);
      if (!Number.isFinite(n)) return 24;
      return n < 0 ? -1 : n;
    })(),
    runMode: d.runMode,
    matchMode: 'independent',
  };
}

function TargetMultiPicker({
  value,
  targets,
  onChange,
  placeholder = '选择接收群或人员…',
}: {
  value: RouteTarget[];
  targets: ExceptionPushTarget[];
  onChange: (next: RouteTarget[]) => void;
  placeholder?: string;
}) {
  const [selectedId, setSelectedId] = useState('');

  const addById = (id: string) => {
    if (!id) return;
    const found = targets.find((t) => t.feishuId === id);
    if (!found) return;
    if (value.some((v) => v.feishuId === found.feishuId)) return;
    onChange([
      ...value,
      {
        type: found.targetType === 'user' ? 'user' : 'chat',
        key: found.feishuId,
        name: found.name,
        feishuId: found.feishuId,
      },
    ]);
    setSelectedId('');
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {value.map((t, idx) => (
          <span
            key={`${t.feishuId ?? t.key}-${idx}`}
            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-xs text-blue-700"
          >
            <span>
              {t.type === 'user' ? '👤' : '💬'} {t.name}
              {!t.feishuId ? '（待绑定ID）' : ''}
            </span>
            <button
              type="button"
              onClick={() => onChange(value.filter((_, i) => i !== idx))}
              className="ml-0.5 text-blue-500 hover:text-destructive"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
      </div>

      <select
        className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
        value={selectedId}
        onChange={(e) => addById(e.target.value)}
      >
        <option value="">{placeholder}</option>
        <optgroup label="飞书群">
          {targets
            .filter((t) => t.targetType === 'chat' && t.isActive)
            .map((t) => (
              <option key={t.id} value={t.feishuId}>
                💬 {t.name}
              </option>
            ))}
        </optgroup>
        <optgroup label="个人">
          {targets
            .filter((t) => t.targetType === 'user' && t.isActive)
            .map((t) => (
              <option key={t.id} value={t.feishuId}>
                👤 {t.name}
              </option>
            ))}
        </optgroup>
      </select>
    </div>
  );
}

export function RuleEditorDrawer({
  open,
  initialRule,
  sources,
  targets,
  onClose,
  onSaved,
}: {
  open: boolean;
  initialRule: Partial<ExceptionPushRule> | null;
  sources: ExceptionSourceMeta[];
  targets: ExceptionPushTarget[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<DraftState>(() => ruleToDraft(initialRule, sources));
  const [simResult, setSimResult] = useState<ExceptionRuleSimulateResponse | null>(null);
  const [activeGroupIdx, setActiveGroupIdx] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldKeyword, setFieldKeyword] = useState('');

  useBodyScrollLock(open);

  useEffect(() => {
    if (open) {
      setDraft(ruleToDraft(initialRule, sources));
      setSimResult(null);
      setActiveGroupIdx(0);
      setSaveError(null);
      setFieldKeyword('');
    }
  }, [open, initialRule, sources]);

  const currentSource = useMemo(
    () => sources.find((s) => s.key === draft.sourceTableKey) ?? sources[0],
    [sources, draft.sourceTableKey],
  );
  const fields = currentSource?.fields ?? [];
  const nativeFields = useMemo(() => fields.filter((f) => !f.isDerived), [fields]);

  const simulateMutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.simulateExceptionPushRule(payload),
    onSuccess: (res) => {
      setSimResult(res);
      setActiveGroupIdx(0);
    },
  });

  // 防抖实时试算（读本地快照，毫秒级）
  useEffect(() => {
    if (!open || !draft.sourceTableKey) return;
    const timer = setTimeout(() => {
      simulateMutation.mutate(draftToPayload(draft));
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    draft.name,
    draft.sourceTableKey,
    draft.filterAst,
    draft.routingMode,
    draft.staticTargets,
    draft.staticAt,
    draft.byFieldName,
    draft.byFieldMatch,
    draft.byFieldMappings,
    draft.branches,
    draft.defaultBranchName,
    draft.defaultTargets,
    draft.aggregationMode,
    draft.groupByField,
    draft.topN,
    draft.cardFields,
    draft.titleTemplate,
    draft.includeBaseLink,
    draft.runMode,
  ]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!draft.name.trim()) throw new Error('请填写规则名称');
      const payload = draftToPayload(draft);
      if (draft.id) {
        return api.patchExceptionPushRule(draft.id, payload as Partial<ExceptionPushRule>);
      }
      return api.createExceptionPushRule(payload as Partial<ExceptionPushRule>);
    },
    onSuccess: () => {
      onSaved(draft.id ? '推送规则已更新' : '新推送规则已创建');
      onClose();
    },
    onError: (err: Error) => setSaveError(err.message),
  });

  if (!open) return null;

  const toggleCardField = (name: string) => {
    setDraft((d) => ({
      ...d,
      cardFields: d.cardFields.includes(name)
        ? d.cardFields.filter((f) => f !== name)
        : [...d.cardFields, name],
    }));
  };

  const addBranch = () => {
    setDraft((d) => ({
      ...d,
      branches: [
        ...d.branches,
        {
          id: `b_${Date.now().toString(36)}`,
          name: `分支 ${d.branches.length + 1}`,
          filterAst: { op: 'and', children: [] },
          targets: [],
        },
      ],
    }));
  };

  const moveBranch = (idx: number, dir: -1 | 1) => {
    setDraft((d) => {
      const next = [...d.branches];
      const targetIdx = idx + dir;
      if (targetIdx < 0 || targetIdx >= next.length) return d;
      const tmp = next[idx];
      next[idx] = next[targetIdx];
      next[targetIdx] = tmp;
      return { ...d, branches: next };
    });
  };

  const addMappingValue = (val: string) => {
    if (draft.byFieldMappings.some((m) => m.value === val)) return;
    setDraft((d) => ({
      ...d,
      byFieldMappings: [
        ...d.byFieldMappings,
        { value: val, target: { type: 'chat', key: '', name: '', feishuId: '' } },
      ],
    }));
  };

  const previewGroups = simResult?.groups ?? [];
  const activeGroup = previewGroups[activeGroupIdx] ?? previewGroups[0];
  const userTargets = targets.filter((t) => t.targetType === 'user' && t.isActive);
  const byFieldSamples = fields.find((f) => f.name === draft.byFieldName)?.sampleValues ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      onWheel={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
    >
      <div className="flex h-full w-full max-w-6xl flex-col overflow-hidden bg-[#F5F7FA] shadow-2xl">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-border bg-white px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-text-main">
              {draft.id ? '编辑推送规则' : '新建推送规则'}
            </h2>
            <p className="text-xs text-text-sub">
              左侧配置数据范围、筛选条件、分流目标与卡片模板，右侧实时查看命中条数与飞书卡片效果
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-text-sub hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 主体双栏：两侧均用 absolute 填满 + 独立滚动，避免 grid/flex 子项被内容撑高后裁切到底栏下 */}
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[1.35fr_1fr]">
          {/* 左侧：配置表单 */}
          <div className="relative min-h-0 min-w-0">
            <div className="absolute inset-0 space-y-4 overflow-y-auto overscroll-contain p-5 pb-8">
            {/* 1. 基础信息与数据范围 */}
            <div className="space-y-3 rounded-md border border-border bg-white p-4 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-text-main">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs text-white">
                  1
                </span>
                规则名称与数据范围
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-text-sub">规则名称 *</label>
                  <Input
                    value={draft.name}
                    onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                    placeholder="例如：负毛利 · 美区每日早报"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-text-sub">数据范围（飞书原表）*</label>
                  <select
                    className="h-9 w-full rounded-md border border-border bg-white px-2.5 text-sm text-text-main"
                    value={draft.sourceTableKey}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, sourceTableKey: e.target.value }))
                    }
                  >
                    {sources.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}（待处理 {s.pendingCount} / 共 {s.rowCount}）
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-text-sub">规则说明（可选）</label>
                  <Input
                    value={draft.description}
                    onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                    placeholder="简述这条规则解决什么问题，方便团队协作"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-text-sub">发布状态</label>
                  <select
                    className="h-9 w-full rounded-md border border-border bg-white px-2.5 text-sm text-text-main"
                    value={draft.runMode}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        runMode: e.target.value as DraftState['runMode'],
                      }))
                    }
                  >
                    <option value="test">测试群灰度（推荐先测）</option>
                    <option value="prod">正式群运行</option>
                    <option value="disabled">暂不启用</option>
                  </select>
                </div>
              </div>
            </div>

            {/* 2. 基础筛选条件 */}
            <div className="space-y-3 rounded-md border border-border bg-white p-4 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-text-main">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs text-white">
                  2
                </span>
                筛选条件
                <span className="text-xs font-normal text-text-hint">
                  （先筛选出需要关注的异常订单）
                </span>
              </div>
              <FilterAstBuilder
                value={draft.filterAst}
                fields={fields}
                onChange={(next) => setDraft((d) => ({ ...d, filterAst: next }))}
              />
            </div>

            {/* 3. 发送对象与分流路由 */}
            <div className="space-y-3 rounded-md border border-border bg-white p-4 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-text-main">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs text-white">
                  3
                </span>
                目标群组与分流方式
              </div>

              <div className="grid grid-cols-3 gap-2">
                {[
                  {
                    key: 'static' as const,
                    title: '固定群 / 个人',
                    desc: '条件命中后整包一次推送（推荐：要「一次发送」选这个）',
                  },
                  {
                    key: 'branches' as const,
                    title: '场景内条件分支',
                    desc: '按条件顺序分流给不同处理群',
                  },
                  {
                    key: 'by_field' as const,
                    title: '按字段动态拆群',
                    desc: '按字段值拆成多张卡（如品类/团队各推对应群）',
                  },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setDraft((d) => ({ ...d, routingMode: opt.key }))}
                    className={`rounded-md border p-2.5 text-left transition ${
                      draft.routingMode === opt.key
                        ? 'border-primary bg-orange-50/60'
                        : 'border-border bg-white hover:border-primary/40'
                    }`}
                  >
                    <div className="text-xs font-semibold text-text-main">{opt.title}</div>
                    <div className="mt-0.5 text-[11px] text-text-hint">{opt.desc}</div>
                  </button>
                ))}
              </div>
              {draft.routingMode === 'by_field' ? (
                <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] leading-relaxed text-sky-900">
                  「按字段动态拆群」= <strong>每种字段值一张卡</strong>
                  。若只要筛选命中后<strong>整包发一次</strong>，请改选「固定群 /
                  个人」；品类汇总放在步骤 4 的「汇总 + Top 明细」分组字段即可。
                </div>
              ) : null}

              {/* 固定群/人 */}
              {draft.routingMode === 'static' ? (
                <div className="space-y-3 pt-1">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-text-sub">接收群 / 人员</label>
                    <TargetMultiPicker
                      value={draft.staticTargets}
                      targets={targets}
                      onChange={(next) => setDraft((d) => ({ ...d, staticTargets: next }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-text-sub">
                      卡片内 @ 提醒人（可选）
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {draft.staticAt.map((u, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-xs text-text-main"
                        >
                          @{u.name}
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((d) => ({
                                ...d,
                                staticAt: d.staticAt.filter((_, i) => i !== idx),
                              }))
                            }
                          >
                            <X className="h-3 w-3 text-text-hint hover:text-destructive" />
                          </button>
                        </span>
                      ))}
                    </div>
                    <select
                      className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                      value=""
                      onChange={(e) => {
                        const found = userTargets.find((u) => u.feishuId === e.target.value);
                        if (!found) return;
                        setDraft((d) => ({
                          ...d,
                          staticAt: [
                            ...d.staticAt,
                            { type: 'user', name: found.name, feishuId: found.feishuId },
                          ],
                        }));
                      }}
                    >
                      <option value="">选择需要 @ 的人员（请先在「数据源与通讯录」同步人员）…</option>
                      {userTargets.map((u) => (
                        <option key={u.id} value={u.feishuId}>
                          @{u.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : null}

              {/* 按字段动态拆群 */}
              {draft.routingMode === 'by_field' ? (
                <div className="space-y-3 pt-1">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-text-sub">按哪个字段拆群</label>
                      <select
                        className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                        value={draft.byFieldName}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, byFieldName: e.target.value }))
                        }
                      >
                        {!nativeFields.some((f) => f.name === draft.byFieldName) ? (
                          <option value={draft.byFieldName}>{draft.byFieldName}</option>
                        ) : null}
                        {nativeFields.map((f) => (
                          <option key={f.name} value={f.name}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-text-sub">匹配方式</label>
                      <select
                        className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                        value={draft.byFieldMatch}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            byFieldMatch: e.target.value === 'contains' ? 'contains' : 'exact',
                          }))
                        }
                      >
                        <option value="exact">精确匹配（推荐）</option>
                        <option value="contains">包含匹配</option>
                      </select>
                    </div>
                  </div>

                  {byFieldSamples.length ? (
                    <div className="space-y-1">
                      <div className="text-[11px] text-text-hint">
                        快速添加表内已出现的「{draft.byFieldName}」：
                      </div>
                      <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto overscroll-contain rounded-md border border-border/60 bg-slate-50/40 p-2">
                        {byFieldSamples.slice(0, 15).map((val) => {
                          const exists = draft.byFieldMappings.some((m) => m.value === val);
                          return (
                            <button
                              key={val}
                              type="button"
                              disabled={exists}
                              onClick={() => addMappingValue(val)}
                              className={`rounded-full px-2 py-0.5 text-[11px] transition ${
                                exists
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'border border-border bg-slate-50 text-text-sub hover:border-primary hover:text-primary'
                              }`}
                            >
                              {exists ? '✓ ' : '+ '}
                              {val}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-text-sub">
                        字段值 → 目标群映射（{draft.byFieldMappings.length}）
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            byFieldMappings: [
                              ...d.byFieldMappings,
                              {
                                value: '',
                                target: { type: 'chat', key: '', name: '', feishuId: '' },
                              },
                            ],
                          }))
                        }
                      >
                        <Plus className="mr-1 h-3 w-3" />
                        新增映射
                      </Button>
                    </div>

                    {draft.byFieldMappings.map((m, idx) => (
                      <div
                        key={idx}
                        className="grid grid-cols-[1fr_1.2fr_28px] items-center gap-2"
                      >
                        <Input
                          className="h-8 text-xs"
                          placeholder={`输入 ${draft.byFieldName} 名称`}
                          value={m.value}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              byFieldMappings: d.byFieldMappings.map((row, i) =>
                                i === idx ? { ...row, value: e.target.value } : row,
                              ),
                            }))
                          }
                        />
                        <select
                          className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                          value={m.target?.feishuId ?? ''}
                          onChange={(e) => {
                            const found = targets.find((t) => t.feishuId === e.target.value);
                            if (!found) return;
                            setDraft((d) => ({
                              ...d,
                              byFieldMappings: d.byFieldMappings.map((row, i) =>
                                i === idx
                                  ? {
                                      ...row,
                                      target: {
                                        type: found.targetType === 'user' ? 'user' : 'chat',
                                        key: found.feishuId,
                                        name: found.name,
                                        feishuId: found.feishuId,
                                      },
                                    }
                                  : row,
                              ),
                            }));
                          }}
                        >
                          <option value="">选择对应飞书群或人…</option>
                          {targets.map((t) => (
                            <option key={t.id} value={t.feishuId}>
                              {t.targetType === 'user' ? '👤' : '💬'} {t.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((d) => ({
                              ...d,
                              byFieldMappings: d.byFieldMappings.filter((_, i) => i !== idx),
                            }))
                          }
                          className="flex h-7 w-7 items-center justify-center rounded text-text-hint hover:bg-slate-100 hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* 场景内条件分支 */}
              {draft.routingMode === 'branches' ? (
                <div className="space-y-3 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-text-sub">
                      从上到下依次判断，每笔订单命中第一条满足的分支后不再进入后续分支
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={addBranch}
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      新增分支
                    </Button>
                  </div>

                  {draft.branches.map((branch, idx) => (
                    <div
                      key={branch.id}
                      className="space-y-2.5 rounded-md border border-border bg-slate-50/60 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-1 items-center gap-2">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-800 text-[11px] font-semibold text-white">
                            {idx + 1}
                          </span>
                          <Input
                            className="h-8 bg-white text-xs font-medium"
                            value={branch.name}
                            placeholder="分支名称（如：TEMU面单）"
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                branches: d.branches.map((b, i) =>
                                  i === idx ? { ...b, name: e.target.value } : b,
                                ),
                              }))
                            }
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveBranch(idx, -1)}
                            className="rounded p-1 text-text-hint hover:bg-white disabled:opacity-30"
                            title="上移优先级"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === draft.branches.length - 1}
                            onClick={() => moveBranch(idx, 1)}
                            className="rounded p-1 text-text-hint hover:bg-white disabled:opacity-30"
                            title="下移优先级"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((d) => ({
                                ...d,
                                branches: d.branches.filter((_, i) => i !== idx),
                              }))
                            }
                            className="rounded p-1 text-text-hint hover:bg-white hover:text-destructive"
                            title="删除分支"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <FilterAstBuilder
                        compact
                        value={branch.filterAst}
                        fields={fields}
                        emptyHint="该分支暂未配置额外条件"
                        onChange={(nextAst) =>
                          setDraft((d) => ({
                            ...d,
                            branches: d.branches.map((b, i) =>
                              i === idx ? { ...b, filterAst: nextAst } : b,
                            ),
                          }))
                        }
                      />

                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-text-sub">该分支推送给：</div>
                        <TargetMultiPicker
                          value={branch.targets ?? []}
                          targets={targets}
                          onChange={(nextTargets) =>
                            setDraft((d) => ({
                              ...d,
                              branches: d.branches.map((b, i) =>
                                i === idx ? { ...b, targets: nextTargets } : b,
                              ),
                            }))
                          }
                        />
                      </div>
                    </div>
                  ))}

                  {/* 兜底分支 */}
                  <div className="space-y-2 rounded-md border border-dashed border-border bg-white p-3">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-text-sub">
                        兜底
                      </span>
                      <Input
                        className="h-7 max-w-[200px] text-xs"
                        value={draft.defaultBranchName}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, defaultBranchName: e.target.value }))
                        }
                        placeholder="兜底分支名称"
                      />
                      <span className="text-[11px] text-text-hint">
                        （未命中上述分支的订单发到这里，留空则不推）
                      </span>
                    </div>
                    <TargetMultiPicker
                      value={draft.defaultTargets}
                      targets={targets}
                      placeholder="选择兜底接收群（可选）…"
                      onChange={(next) => setDraft((d) => ({ ...d, defaultTargets: next }))}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {/* 4. 聚合模板与推送节奏 */}
            <div className="space-y-4 rounded-md border border-border bg-white p-4 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-text-main">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs text-white">
                  4
                </span>
                聚合方式、卡片模板与推送节奏
              </div>

              {/* 聚合方式 */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-text-sub">消息聚合方式</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    {
                      key: 'detail_list' as const,
                      title: '明细清单',
                      desc: '逐条展示异常订单关键字段',
                    },
                    {
                      key: 'summary_by_field' as const,
                      title: '按字段汇总条数',
                      desc: '精简播报各团队/站点异常数',
                    },
                    {
                      key: 'summary_plus_top' as const,
                      title: '汇总 + Top 明细',
                      desc: '顶部先看统计，下方附前 N 条',
                    },
                  ].map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, aggregationMode: opt.key }))}
                      className={`rounded-md border p-2.5 text-left transition ${
                        draft.aggregationMode === opt.key
                          ? 'border-primary bg-orange-50/60'
                          : 'border-border bg-white hover:border-primary/40'
                      }`}
                    >
                      <div className="text-xs font-semibold text-text-main">{opt.title}</div>
                      <div className="mt-0.5 text-[11px] text-text-hint">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                {draft.aggregationMode !== 'detail_list' ? (
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-text-sub">汇总分组字段</label>
                    <select
                      className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                      value={draft.groupByField}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, groupByField: e.target.value }))
                      }
                    >
                      {!nativeFields.some((f) => f.name === draft.groupByField) ? (
                        <option value={draft.groupByField}>{draft.groupByField}</option>
                      ) : null}
                      {nativeFields.map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {draft.aggregationMode !== 'summary_by_field' ? (
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-text-sub">单卡最多展示条数</label>
                    <Input
                      type="number"
                      min={1}
                      max={30}
                      className="h-8 text-xs"
                      value={draft.topN}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, topN: Number(e.target.value) || 15 }))
                      }
                    />
                  </div>
                ) : null}

                <div className="space-y-1 sm:col-span-2">
                  <label className="text-xs font-medium text-text-sub">
                    自定义标题模板（留空使用默认；支持 {'{规则名称} {总单数} {目标群}'}）
                  </label>
                  <Input
                    className="h-8 text-xs"
                    placeholder="例如：{规则名称} - 共 {总单数} 单待处理"
                    value={draft.titleTemplate}
                    onChange={(e) => setDraft((d) => ({ ...d, titleTemplate: e.target.value }))}
                  />
                </div>
              </div>

              {draft.aggregationMode !== 'summary_by_field' ? (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-medium text-text-sub">
                      卡片表格列（已选 {draft.cardFields.length}，推送时最多展示前 8 列；已过滤买家电话/地址/邮箱）
                    </div>
                    <Input
                      className="h-7 w-44 text-xs"
                      placeholder="搜索字段，如：异常原因"
                      value={fieldKeyword}
                      onChange={(e) => setFieldKeyword(e.target.value)}
                    />
                  </div>
                  <div className="max-h-40 overflow-y-auto rounded-md border border-border bg-slate-50/50 p-2">
                    <div className="flex flex-wrap gap-1.5">
                      {nativeFields
                        .filter((f) =>
                          fieldKeyword.trim()
                            ? f.name.toLowerCase().includes(fieldKeyword.trim().toLowerCase()) ||
                              (f.label ?? '').toLowerCase().includes(fieldKeyword.trim().toLowerCase())
                            : true,
                        )
                        .map((f) => {
                          const active = draft.cardFields.includes(f.name);
                          return (
                            <button
                              key={f.name}
                              type="button"
                              onClick={() => toggleCardField(f.name)}
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs transition ${
                                active
                                  ? 'bg-primary text-white'
                                  : 'border border-border bg-white text-text-sub hover:border-primary/50'
                              }`}
                              title={f.name}
                            >
                              {active ? <Check className="h-3 w-3" /> : null}
                              {f.name}
                            </button>
                          );
                        })}
                      {nativeFields.length === 0 ? (
                        <span className="text-xs text-text-hint">
                          暂无字段。请先点「同步飞书数据」拉取原表字段（含异常原因等）。
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {draft.cardFields.length ? (
                    <div className="text-[11px] text-text-hint">
                      当前列顺序：{draft.cardFields.join(' → ')}
                      {draft.cardFields.length > 8 ? '（超出 8 列的部分不会出现在表格卡片里）' : ''}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <label className="flex items-center gap-2 text-xs text-text-main">
                <input
                  type="checkbox"
                  checked={draft.includeBaseLink}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, includeBaseLink: e.target.checked }))
                  }
                />
                卡片内附带「打开飞书多维表格处理」直达链接
              </label>

              {/* 推送节奏 */}
              <div className="space-y-3 border-t border-border/70 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-medium text-text-sub">推送节奏</label>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          scheduleType: 'interval',
                          intervalMinutes: 30,
                          activeStart: '09:00',
                          activeEnd: '21:00',
                        }))
                      }
                      className="rounded border border-border px-2 py-0.5 text-[11px] text-text-sub hover:border-primary hover:text-primary"
                    >
                      每30分钟(09-21点)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          scheduleType: 'interval',
                          intervalMinutes: 120,
                          activeStart: '09:00',
                          activeEnd: '21:00',
                        }))
                      }
                      className="rounded border border-border px-2 py-0.5 text-[11px] text-text-sub hover:border-primary hover:text-primary"
                    >
                      每2小时
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          scheduleType: 'daily_times',
                          dailyTimesText: '09:00',
                          weekdaysOnly: true,
                        }))
                      }
                      className="rounded border border-border px-2 py-0.5 text-[11px] text-text-sub hover:border-primary hover:text-primary"
                    >
                      工作日 09:00 早报
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          scheduleType: 'daily_times',
                          dailyTimesText: '10:00, 16:00',
                        }))
                      }
                      className="rounded border border-border px-2 py-0.5 text-[11px] text-text-sub hover:border-primary hover:text-primary"
                    >
                      每天 10:00 & 16:00
                    </button>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label className="text-xs text-text-sub">触发方式</label>
                    <select
                      className="h-8 w-full rounded border border-border bg-white px-2 text-xs text-text-main"
                      value={draft.scheduleType}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          scheduleType: e.target.value as DraftState['scheduleType'],
                        }))
                      }
                    >
                      <option value="interval">每隔 N 分钟</option>
                      <option value="daily_times">每天固定时间点</option>
                      <option value="cron">高级 Cron 表达式</option>
                    </select>
                  </div>

                  {draft.scheduleType === 'interval' ? (
                    <>
                      <div className="space-y-1">
                        <label className="text-xs text-text-sub">间隔（分钟）</label>
                        <Input
                          type="number"
                          min={15}
                          step={15}
                          className="h-8 text-xs"
                          value={draft.intervalMinutes}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              intervalMinutes: Number(e.target.value) || 30,
                            }))
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs text-text-sub">生效时段</label>
                        <div className="flex items-center gap-1">
                          <Input
                            className="h-8 text-xs"
                            value={draft.activeStart}
                            onChange={(e) =>
                              setDraft((d) => ({ ...d, activeStart: e.target.value }))
                            }
                            placeholder="09:00"
                          />
                          <span className="text-xs text-text-hint">-</span>
                          <Input
                            className="h-8 text-xs"
                            value={draft.activeEnd}
                            onChange={(e) =>
                              setDraft((d) => ({ ...d, activeEnd: e.target.value }))
                            }
                            placeholder="21:00"
                          />
                        </div>
                      </div>
                    </>
                  ) : null}

                  {draft.scheduleType === 'daily_times' ? (
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-xs text-text-sub">
                        每天发送时间点（逗号分隔，24小时制）
                      </label>
                      <Input
                        className="h-8 text-xs"
                        value={draft.dailyTimesText}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, dailyTimesText: e.target.value }))
                        }
                        placeholder="10:00, 16:00, 16:45"
                      />
                    </div>
                  ) : null}

                  {draft.scheduleType === 'cron' ? (
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-xs text-text-sub">
                        5 段 Cron（分 时 日 月 周，上海时区）
                      </label>
                      <Input
                        className="h-8 font-mono text-xs"
                        value={draft.cronExpr}
                        onChange={(e) => setDraft((d) => ({ ...d, cronExpr: e.target.value }))}
                        placeholder="0 9,16 * * *"
                      />
                    </div>
                  ) : null}
                </div>

                {draft.scheduleType === 'daily_times' || draft.scheduleType === 'cron' ? (
                  <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] leading-relaxed text-sky-900">
                    系统每 <strong>15 分钟巡检一次</strong>（:00 / :15 / :30 / :45）。到点才评估本规则；
                    <strong>巡检跑过 ≠ 一定发了飞书</strong>
                    （无命中、冷却中、未绑群都会记「调度已执行 · 未发」日志）。
                    时间点请对齐上述四个分钟，例如用 <code className="rounded bg-white/80 px-1">17:00</code>
                    ；写成 <code className="rounded bg-white/80 px-1">16:48</code> 会错过 16:45，要等到 17:00。
                  </div>
                ) : null}

                {draft.scheduleType === 'daily_times' &&
                listMisalignedDailyTimes(draft.dailyTimesText).length > 0 ? (
                  <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
                    当前时间点{' '}
                    <strong>{listMisalignedDailyTimes(draft.dailyTimesText).join('、')}</strong>{' '}
                    的分钟未对齐 */15，容易错过预期整点。
                    <button
                      type="button"
                      className="ml-2 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-amber-800 shadow-sm ring-1 ring-amber-200 hover:bg-amber-100"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          dailyTimesText: d.dailyTimesText
                            .split(/[,，]/)
                            .map((s) => s.trim())
                            .filter(Boolean)
                            .map((t) => snapToCronQuarter(t))
                            .join(', '),
                        }))
                      }
                    >
                      一键对齐为 :00/:15/:30/:45
                    </button>
                  </div>
                ) : null}

                {draft.scheduleType === 'interval' ? (
                  <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-700">
                    间隔建议填 15 的倍数（最小实际轮询也是 15 分钟）。生效时段内按间隔与上次触发时间判断是否到期。
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-5">
                  <label className="flex items-center gap-2 text-xs text-text-main">
                    <input
                      type="checkbox"
                      checked={draft.weekdaysOnly}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, weekdaysOnly: e.target.checked }))
                      }
                    />
                    仅工作日推送（周一至周五）
                  </label>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-text-sub">
                    <span>同单防打扰冷却</span>
                    <Input
                      type="number"
                      min={-1}
                      step={1}
                      className="h-7 w-16 text-center text-xs"
                      value={draft.cooldownHours}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setDraft((d) => ({
                          ...d,
                          cooldownHours: !Number.isFinite(n) ? 24 : n < 0 ? -1 : n,
                        }));
                      }}
                    />
                    <span>
                      小时（-1＝不冷却每次都推；0＝仅推一次；默认 24＝每日同单只推一次）
                    </span>
                  </div>
                </div>
              </div>
            </div>
            </div>
          </div>

          {/* 右侧：实时命中试算 + 仿飞书卡片预览 */}
          <div className="relative flex min-h-0 min-w-0 flex-col overflow-hidden border-l border-border bg-white">
            <div className="flex shrink-0 items-center justify-between border-b border-border bg-slate-50 px-4 py-3">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-text-main">
                <Sparkles className="h-4 w-4 text-primary" />
                实时命中试算与卡片预览
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs text-text-sub"
                disabled={simulateMutation.isPending}
                onClick={() => simulateMutation.mutate(draftToPayload(draft))}
              >
                <RefreshCw
                  className={`mr-1 h-3.5 w-3.5 ${simulateMutation.isPending ? 'animate-spin' : ''}`}
                />
                刷新
              </Button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 pb-8">
              {/* 命中统计条 */}
              <div className="grid grid-cols-3 gap-2 rounded-md border border-border bg-slate-50 p-3 text-center">
                <div>
                  <div className="text-[11px] text-text-hint">扫描快照</div>
                  <div className="font-mono text-lg font-bold text-text-main">
                    {simResult?.totalScanned ?? '-'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-text-hint">条件命中</div>
                  <div className="font-mono text-lg font-bold text-primary">
                    {simResult?.matchedCount ?? '-'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-text-hint">预计发卡</div>
                  <div className="font-mono text-lg font-bold text-text-main">
                    {previewGroups.length} 组
                  </div>
                </div>
              </div>

              {draft.routingMode === 'by_field' &&
              (previewGroups.length > 1 || (simResult?.unmatchedSummary?.length ?? 0) > 0) ? (
                <div className="rounded-md border border-sky-200 bg-sky-50 p-3 text-xs leading-relaxed text-sky-900">
                  {previewGroups.length > 1 ? (
                    <>
                      当前按「{draft.byFieldName || '字段'}」已绑定值将发{' '}
                      <strong>{previewGroups.length}</strong> 张卡（一类一条）。
                    </>
                  ) : (
                    <>当前按「{draft.byFieldName || '字段'}」拆群：已绑定值预计发 1 张卡。</>
                  )}
                  {(simResult?.unmatchedSummary?.length ?? 0) > 0 ? (
                    <>
                      {' '}
                      另有 <strong>{simResult?.unmatchedSummary?.length}</strong>{' '}
                      个未绑定字段值会跳过（测试模式也不再拆卡刷屏）。
                    </>
                  ) : null}
                  若期望条件命中后<strong>一次发送</strong>全部订单，请改用「固定群 /
                  个人」；品类汇总放在步骤 4。
                  <div className="mt-2">
                    <button
                      type="button"
                      className="rounded bg-white px-2.5 py-1 text-[11px] font-medium text-sky-800 shadow-sm ring-1 ring-sky-200 hover:bg-sky-100"
                      onClick={() => setDraft((d) => ({ ...d, routingMode: 'static' }))}
                    >
                      改为固定群 · 一次发送
                    </button>
                  </div>
                </div>
              ) : null}

              {simResult?.totalScanned === 0 ? (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                  该表尚未同步本地快照，因此试算为 0。可先关闭抽屉点「同步飞书数据」，不影响保存规则。
                </div>
              ) : null}

              {/* 未匹配团队一键补映射 */}
              {simResult?.unmatchedSummary?.length ? (
                <div className="space-y-1.5 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs">
                  <div className="flex items-center gap-1 font-medium text-amber-800">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    以下字段值尚未绑定接收群（正式模式会跳过）：
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {simResult.unmatchedSummary.slice(0, 12).map((u) => (
                      <button
                        key={u.value}
                        type="button"
                        onClick={() => {
                          if (draft.routingMode === 'by_field') addMappingValue(u.value);
                        }}
                        className="rounded bg-white px-2 py-0.5 text-[11px] text-amber-800 shadow-sm hover:bg-amber-100"
                      >
                        {u.value}（{u.count}单）
                        {draft.routingMode === 'by_field' ? ' +绑定' : ''}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* 多组切换 */}
              {previewGroups.length > 0 ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {previewGroups.map((g, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setActiveGroupIdx(i)}
                        className={`rounded-full px-2.5 py-1 text-xs transition ${
                          i === activeGroupIdx
                            ? 'bg-primary text-white'
                            : 'border border-border bg-white text-text-sub hover:border-primary/50'
                        }`}
                      >
                        {g.branchName ? `${g.branchName} · ` : ''}
                        {g.formalTargetName}（{g.orderCount}）
                      </button>
                    ))}
                  </div>

                  {activeGroup ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between text-xs text-text-sub">
                        <span>
                          正式应发：<strong>{activeGroup.formalTargetName}</strong>
                        </span>
                        <span
                          className={
                            activeGroup.isTestPush ? 'text-orange-600' : 'text-emerald-600'
                          }
                        >
                          {activeGroup.isTestPush
                            ? `测试改写 → ${activeGroup.actualTargetName}`
                            : `正式直发 → ${activeGroup.actualTargetName}`}
                        </span>
                      </div>
                      <FeishuCardPreview card={activeGroup.card} />
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="rounded-md border border-dashed border-border p-8 text-center text-xs text-text-hint">
                  {simulateMutation.isPending
                    ? '正在试算当前条件…'
                    : '当前条件下暂未命中需要推送的订单'}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 底栏 */}
        <div className="flex items-center justify-between border-t border-border bg-white px-6 py-3">
          <div className="text-xs text-destructive">{saveError ?? ''}</div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
              {saveMutation.isPending ? '保存中…' : '保存规则并生效'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
