import { useState } from 'react';
import {
  Clock,
  Copy,
  Edit3,
  Filter,
  GitBranch,
  Play,
  Send,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { ExceptionPushRule, ExceptionSourceMeta } from '@/lib/api';
import {
  describeAggregation,
  describeFilterAst,
  describeSchedule,
  formatRelativeTime,
  listMisalignedDailyTimes,
  sourceLabelByKey,
} from './formatters';

function RoutingSummary({ rule }: { rule: ExceptionPushRule }) {
  const cfg = (rule.routingConfig ?? {}) as Record<string, unknown>;

  if (rule.routingMode === 'branches') {
    const branches = Array.isArray(cfg.branches)
      ? (cfg.branches as Array<{
          id?: string;
          name?: string;
          filterAst?: Record<string, unknown>;
          targets?: Array<{ name?: string; feishuId?: string }>;
        }>)
      : [];
    const defaultTargets = Array.isArray(cfg.defaultTargets)
      ? (cfg.defaultTargets as Array<{ name?: string; feishuId?: string }>)
      : [];
    const defaultBranchName = String(cfg.defaultBranchName ?? '其余兜底');

    return (
      <div className="space-y-1.5 text-xs">
        <div className="font-medium text-text-sub">场景内顺序分流（命中第一条生效）：</div>
        {branches.map((b, idx) => {
          const conds = describeFilterAst(b.filterAst);
          const targetNames = (b.targets ?? []).map((t) => t.name || '未命名群').join('、') || '未选群';
          const unbound = (b.targets ?? []).some((t) => !t.feishuId);
          return (
            <div key={b.id ?? idx} className="flex flex-wrap items-center gap-1.5 leading-relaxed">
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-200 text-[10px] font-semibold text-text-main">
                {idx + 1}
              </span>
              <span className="font-medium text-text-main">{b.name || `分支${idx + 1}`}</span>
              {conds.length ? (
                <span className="text-text-hint">（{conds.join(' 且 ')}）</span>
              ) : null}
              <span className="text-text-hint">→</span>
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">{targetNames}</span>
              {unbound ? (
                <span className="text-[11px] text-amber-600">待绑正式群ID</span>
              ) : null}
            </div>
          );
        })}
        {defaultTargets.length ? (
          <div className="flex flex-wrap items-center gap-1.5 leading-relaxed">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-200 text-[10px] font-semibold text-text-main">
              兜
            </span>
            <span className="font-medium text-text-main">{defaultBranchName}</span>
            <span className="text-text-hint">→</span>
            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">
              {defaultTargets.map((t) => t.name || '未命名群').join('、')}
            </span>
            {defaultTargets.some((t) => !t.feishuId) ? (
              <span className="text-[11px] text-amber-600">待绑正式群ID</span>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (rule.routingMode === 'by_field') {
    const field = String(cfg.field ?? '二级团队');
    const mappings = Array.isArray(cfg.mappings)
      ? (cfg.mappings as Array<{ value?: string; target?: { name?: string; feishuId?: string } }>)
      : [];
    return (
      <div className="space-y-1 text-xs">
        <div className="font-medium text-text-main">
          按「{field}」动态拆群（{cfg.match === 'contains' ? '模糊包含' : '精确匹配'}）
        </div>
        <div className="text-text-sub">
          已配置{' '}
          <strong className="font-mono text-text-main">{mappings.length}</strong> 条团队/群映射
          {mappings.length === 0 ? (
            <span className="ml-1 text-amber-600">（请点「编辑」一键绑定团队与群）</span>
          ) : null}
        </div>
      </div>
    );
  }

  const targets = Array.isArray(cfg.targets)
    ? (cfg.targets as Array<{ name?: string; feishuId?: string; type?: string }>)
    : [];
  return (
    <div className="space-y-1 text-xs">
      <div className="font-medium text-text-sub">固定发送对象：</div>
      <div className="flex flex-wrap gap-1.5">
        {targets.length ? (
          targets.map((t, i) => (
            <span
              key={i}
              className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-0.5 text-blue-700"
            >
              {t.type === 'user' ? '👤' : '💬'} {t.name || '未命名'}
              {!t.feishuId ? <em className="not-italic text-amber-600">（待绑ID）</em> : null}
            </span>
          ))
        ) : (
          <span className="text-amber-600">尚未配置接收群或人员</span>
        )}
      </div>
    </div>
  );
}

export function PushRulesTab({
  rules,
  sources,
  onEdit,
  onDuplicate,
  onDelete,
  onChangeRunMode,
  onTestPushRule,
  testingRuleId,
  onRunAllNow,
  isRunningAll,
}: {
  rules: ExceptionPushRule[];
  sources: ExceptionSourceMeta[];
  onEdit: (rule: ExceptionPushRule) => void;
  onDuplicate: (id: string) => void;
  onDelete: (rule: ExceptionPushRule) => void;
  onChangeRunMode: (id: string, runMode: string) => void;
  onTestPushRule: (id: string) => void;
  testingRuleId: string | null;
  onRunAllNow: () => void;
  isRunningAll: boolean;
}) {
  const [sourceFilter, setSourceFilter] = useState<string>('');

  const visibleRules = sourceFilter
    ? rules.filter((r) => r.sourceTableKey === sourceFilter)
    : rules;

  const activeCount = rules.filter((r) => r.runMode !== 'disabled').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSourceFilter('')}
            className={`rounded-full px-3 py-1 text-xs font-medium transition ${
              sourceFilter === ''
                ? 'bg-primary text-white'
                : 'border border-border bg-white text-text-sub hover:border-primary/40'
            }`}
          >
            全部规则（{rules.length}）
          </button>
          {sources.map((s) => {
            const cnt = rules.filter((r) => r.sourceTableKey === s.key).length;
            if (!cnt) return null;
            const active = sourceFilter === s.key;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setSourceFilter(active ? '' : s.key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-primary text-white'
                    : 'border border-border bg-white text-text-sub hover:border-primary/40'
                }`}
              >
                {s.shortLabel}（{cnt}）
              </button>
            );
          })}
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={onRunAllNow}
          disabled={isRunningAll || activeCount === 0}
        >
          <Play className="mr-1.5 h-3.5 w-3.5" />
          {isRunningAll ? '执行推送中…' : `立即执行全部启用规则（${activeCount}）`}
        </Button>
      </div>

      {visibleRules.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-text-hint">
            当前没有推送规则，点击右上角「新建推送规则」即可可视化配置。
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {visibleRules.map((rule) => {
            const conds = describeFilterAst(rule.filterAst);
            const isDisabled = rule.runMode === 'disabled';
            const isProd = rule.runMode === 'prod';

            return (
              <Card
                key={rule.id}
                className={`transition hover:border-primary/40 ${isDisabled ? 'opacity-65' : ''}`}
              >
                <CardContent className="space-y-3 py-4">
                  {/* 顶部标题与操作栏 */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-text-main">{rule.name}</h3>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-text-sub">
                          {sourceLabelByKey(rule.sourceTableKey, sources)}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                            isDisabled
                              ? 'bg-slate-100 text-text-hint'
                              : isProd
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-orange-50 text-orange-700'
                          }`}
                        >
                          {isDisabled ? '已停用' : isProd ? '正式运行' : '测试群灰度'}
                        </span>
                      </div>
                      {rule.description ? (
                        <p className="text-xs text-text-sub">{rule.description}</p>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <select
                        className="h-8 rounded border border-border bg-white px-2 text-xs text-text-main"
                        value={rule.runMode}
                        onChange={(e) => onChangeRunMode(rule.id, e.target.value)}
                      >
                        <option value="test">测试群灰度</option>
                        <option value="prod">正式群推送</option>
                        <option value="disabled">停用</option>
                      </select>

                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs"
                        onClick={() => onEdit(rule)}
                      >
                        <Edit3 className="mr-1 h-3.5 w-3.5" />
                        编辑配置
                      </Button>

                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs"
                        disabled={testingRuleId === rule.id}
                        onClick={() => onTestPushRule(rule.id)}
                      >
                        <Send className="mr-1 h-3.5 w-3.5" />
                        {testingRuleId === rule.id ? '发送中…' : '立即试推'}
                      </Button>

                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 px-2 text-text-sub"
                        title="复制规则"
                        onClick={() => onDuplicate(rule.id)}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>

                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 px-2 text-text-hint hover:text-destructive"
                        title="删除规则"
                        onClick={() => onDelete(rule)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* 三列自然语言配置摘要 */}
                  <div className="grid gap-3 border-t border-border/60 pt-3 md:grid-cols-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1 text-xs font-medium text-text-sub">
                        <Filter className="h-3.5 w-3.5 text-primary" />
                        基础筛选条件
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {conds.length ? (
                          conds.map((c, idx) => (
                            <span
                              key={idx}
                              className="rounded border border-border bg-slate-50 px-2 py-0.5 text-xs text-text-main"
                            >
                              {c}
                            </span>
                          ))
                        ) : (
                          <span className="text-xs text-text-hint">命中本表全部记录</span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1 text-xs font-medium text-text-sub">
                        <GitBranch className="h-3.5 w-3.5 text-primary" />
                        路由与接收对象
                      </div>
                      <RoutingSummary rule={rule} />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1 text-xs font-medium text-text-sub">
                        <Clock className="h-3.5 w-3.5 text-primary" />
                        聚合模板与节奏
                      </div>
                      <div className="space-y-1 text-xs text-text-sub">
                        <div>
                          模板：<span className="text-text-main">{describeAggregation(rule)}</span>
                        </div>
                        <div>
                          节奏：
                          <span className="text-text-main">
                            {describeSchedule(rule.scheduleType, rule.scheduleConfig)}
                          </span>
                        </div>
                        {rule.scheduleType === 'daily_times' &&
                        listMisalignedDailyTimes(
                          Array.isArray((rule.scheduleConfig as { times?: string[] } | null)?.times)
                            ? ((rule.scheduleConfig as { times?: string[] }).times ?? [])
                            : [],
                        ).length > 0 ? (
                          <div className="rounded border border-amber-200 bg-amber-50 px-1.5 py-1 text-[11px] text-amber-800">
                            定点分钟需为 :00/:15/:30/:45（后台每 15 分钟跑一次），否则会错过预期整点
                          </div>
                        ) : null}
                        <div className="text-text-hint">
                          同单冷却{' '}
                          {Number(rule.cooldownHours) < 0
                            ? '不冷却'
                            : Number(rule.cooldownHours ?? 0) > 0
                              ? `${rule.cooldownHours} 小时`
                              : '仅推一次'}
                          {rule.lastRunAt
                            ? ` · 上次调度 ${formatRelativeTime(rule.lastRunAt)}（有调度≠一定发了飞书）`
                            : ' · 尚未调度执行'}
                        </div>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
