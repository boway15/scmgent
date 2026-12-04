import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  History,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { api, type ExceptionPushRule } from '@/lib/api';
import {
  ExceptionBoardTab,
  type BoardToRuleDraft,
} from '@/components/exception-push/ExceptionBoardTab';
import { PushRulesTab } from '@/components/exception-push/PushRulesTab';
import { PushHistoryTab } from '@/components/exception-push/PushHistoryTab';
import { RuleEditorDrawer } from '@/components/exception-push/RuleEditorDrawer';
import { SettingsContactsDrawer } from '@/components/exception-push/SettingsContactsDrawer';

type TabKey = 'board' | 'rules' | 'history';

export function ExceptionOrderPushPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>('board');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<Partial<ExceptionPushRule> | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [testingRuleId, setTestingRuleId] = useState<string | null>(null);

  const showNotice = (text: string, type: 'ok' | 'err' = 'ok') => {
    setNotice({ type, text });
  };

  const settingsQuery = useQuery({
    queryKey: ['exception-push-settings'],
    queryFn: () => api.getExceptionPushSettings(),
  });
  const sourceMetaQuery = useQuery({
    queryKey: ['exception-source-meta'],
    queryFn: () => api.getExceptionSourceMeta(),
  });
  const rulesQuery = useQuery({
    queryKey: ['exception-push-rules'],
    queryFn: () => api.listExceptionPushRules(),
  });
  const targetsQuery = useQuery({
    queryKey: ['exception-push-targets'],
    queryFn: () => api.listExceptionPushTargets(),
  });

  const settings = settingsQuery.data?.settings;
  const sources = sourceMetaQuery.data?.sources ?? [];
  const rules = rulesQuery.data?.items ?? [];
  const targets = targetsQuery.data?.items ?? [];

  const syncAllSnapshots = useMutation({
    mutationFn: () => api.syncExceptionSnapshots(),
    onSuccess: async (res) => {
      showNotice(`飞书快照已刷新：共 ${res.totalRows} 条，未完成 ${res.totalPending} 条`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['exception-source-meta'] }),
        qc.invalidateQueries({ queryKey: ['exception-snapshots'] }),
      ]);
    },
    onError: (err: Error) => showNotice(err.message, 'err'),
  });

  const patchSettings = useMutation({
    mutationFn: (body: { globalTestMode?: boolean }) => api.patchExceptionPushSettings(body),
    onSuccess: async (_, vars) => {
      showNotice(
        vars.globalTestMode
          ? '已开启全局测试模式：所有推送均改发到测试群'
          : '已关闭全局测试模式：已上线的规则将发往各自正式群',
      );
      await qc.invalidateQueries({ queryKey: ['exception-push-settings'] });
    },
    onError: (err: Error) => showNotice(err.message, 'err'),
  });

  const patchRuleMode = useMutation({
    mutationFn: ({ id, runMode }: { id: string; runMode: string }) =>
      api.patchExceptionPushRule(id, { runMode }),
    onSuccess: async () => {
      showNotice('规则运行状态已更新');
      await qc.invalidateQueries({ queryKey: ['exception-push-rules'] });
    },
    onError: (err: Error) => showNotice(err.message, 'err'),
  });

  const duplicateRule = useMutation({
    mutationFn: (id: string) => api.duplicateExceptionPushRule(id),
    onSuccess: async () => {
      showNotice('已复制一条新规则（默认测试群灰度）');
      await qc.invalidateQueries({ queryKey: ['exception-push-rules'] });
    },
    onError: (err: Error) => showNotice(err.message, 'err'),
  });

  const deleteRule = useMutation({
    mutationFn: (id: string) => api.deleteExceptionPushRule(id),
    onSuccess: async () => {
      showNotice('规则已删除');
      await qc.invalidateQueries({ queryKey: ['exception-push-rules'] });
    },
    onError: (err: Error) => showNotice(err.message, 'err'),
  });

  const testPushRule = useMutation({
    mutationFn: (id: string) => {
      setTestingRuleId(id);
      return api.testPushExceptionRule(id);
    },
    onSuccess: async (res) => {
      setTestingRuleId(null);
      showNotice(
        `试推完成：发出 ${res.pushedGroups} 组卡片，覆盖 ${res.orderCount} 单${
          res.errors.length ? `（错误：${res.errors.join('；')}）` : ''
        }`,
        res.errors.length ? 'err' : 'ok',
      );
      await qc.invalidateQueries({ queryKey: ['exception-push-logs'] });
    },
    onError: (err: Error) => {
      setTestingRuleId(null);
      showNotice(err.message, 'err');
    },
  });

  const runAllNow = useMutation({
    mutationFn: () => api.runExceptionPush({ force: true }),
    onSuccess: async (res) => {
      showNotice(
        `批量执行完成：命中 ${res.ruleCount} 条规则，发出 ${res.pushedGroups} 组卡片 / ${res.orderCount} 单`,
        res.errors.length ? 'err' : 'ok',
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['exception-push-logs'] }),
        qc.invalidateQueries({ queryKey: ['exception-push-ledger'] }),
        qc.invalidateQueries({ queryKey: ['exception-push-rules'] }),
      ]);
    },
    onError: (err: Error) => showNotice(err.message, 'err'),
  });

  const openNewRule = (draft?: BoardToRuleDraft) => {
    setEditingRule(draft ?? null);
    setEditorOpen(true);
  };

  const activeRulesCount = rules.filter((r) => r.runMode !== 'disabled').length;

  return (
    <div className="space-y-4">
      <PageHeader
        title="异常订单看板与推送"
        description="直连飞书多维表格异常订单，跨表自由筛选并可视化编排飞书群推送规则（真相源仍在飞书原表）。"
      >
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => syncAllSnapshots.mutate()}
          disabled={syncAllSnapshots.isPending}
        >
          <RefreshCw
            className={`mr-1.5 h-4 w-4 ${syncAllSnapshots.isPending ? 'animate-spin' : ''}`}
          />
          {syncAllSnapshots.isPending ? '同步中…' : '同步飞书数据'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings2 className="mr-1.5 h-4 w-4" />
          数据源与通讯录
        </Button>
        <Button size="sm" className="shrink-0" onClick={() => openNewRule()}>
          <Plus className="mr-1.5 h-4 w-4" />
          新建推送规则
        </Button>
      </PageHeader>

      {/* 全局测试安全阀条 */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-2.5 text-sm ${
          settings?.globalTestMode
            ? 'border-orange-200 bg-orange-50/70 text-orange-900'
            : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
        }`}
      >
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          {settings?.globalTestMode ? (
            <span>
              <strong>全局测试保护开启中</strong>：当前所有规则发出的消息均统一改发到测试群「
              {settings.testChatName}」，不会打扰正式业务群。
            </span>
          ) : (
            <span>
              <strong>正式推送模式</strong>：状态为「正式群运行」的规则将直接推送至配置的业务群；标记为「测试群灰度」的规则仍发往「
              {settings?.testChatName ?? '测试群'}」。
            </span>
          )}
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={Boolean(settings?.globalTestMode)}
            onChange={(e) => {
              const next = e.target.checked;
              if (!next && !window.confirm('关闭全局测试模式后，「正式群运行」的规则会真实发往业务群，确认切换吗？')) {
                return;
              }
              patchSettings.mutate({ globalTestMode: next });
            }}
          />
          全局拦截发往测试群
        </label>
      </div>

      {/* 操作反馈 */}
      {notice ? (
        <div
          className={`flex items-center justify-between rounded-md border px-4 py-2 text-xs ${
            notice.type === 'err'
              ? 'border-destructive/40 bg-red-50 text-destructive'
              : 'border-border bg-white text-text-main'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-text-hint hover:text-text-main"
          >
            关闭
          </button>
        </div>
      ) : null}

      {/* 三层业务主导航 Tab */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
        {[
          {
            key: 'board' as const,
            label: '异常订单看板',
            icon: LayoutDashboard,
          },
          {
            key: 'rules' as const,
            label: `推送规则（${activeRulesCount}/${rules.length}）`,
            icon: SlidersHorizontal,
          },
          {
            key: 'history' as const,
            label: '推送记录与冷却',
            icon: History,
          },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium transition ${
                active
                  ? 'bg-primary text-white shadow-sm'
                  : 'bg-white text-text-sub hover:bg-slate-100 hover:text-text-main'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Tab 内容 */}
      {tab === 'board' ? (
        <ExceptionBoardTab
          sources={sources}
          onSyncAll={() => syncAllSnapshots.mutate()}
          isSyncing={syncAllSnapshots.isPending}
          onCreateRuleFromFilters={(draft) => openNewRule(draft)}
        />
      ) : null}

      {tab === 'rules' ? (
        <PushRulesTab
          rules={rules}
          sources={sources}
          onEdit={(rule) => {
            setEditingRule(rule);
            setEditorOpen(true);
          }}
          onDuplicate={(id) => duplicateRule.mutate(id)}
          onDelete={(rule) => {
            if (window.confirm(`确认删除推送规则「${rule.name}」吗？`)) {
              deleteRule.mutate(rule.id);
            }
          }}
          onChangeRunMode={(id, runMode) => patchRuleMode.mutate({ id, runMode })}
          onTestPushRule={(id) => testPushRule.mutate(id)}
          testingRuleId={testingRuleId}
          onRunAllNow={() => runAllNow.mutate()}
          isRunningAll={runAllNow.isPending}
        />
      ) : null}

      {tab === 'history' ? (
        <PushHistoryTab rules={rules} onNotify={(msg) => showNotice(msg)} />
      ) : null}

      {/* 左配右看可视化规则编辑器 */}
      <RuleEditorDrawer
        open={editorOpen}
        initialRule={editingRule}
        sources={sources}
        targets={targets}
        onClose={() => setEditorOpen(false)}
        onSaved={async (msg) => {
          showNotice(msg);
          await qc.invalidateQueries({ queryKey: ['exception-push-rules'] });
          setTab('rules');
        }}
      />

      {/* 数据源与通讯录抽屉 */}
      <SettingsContactsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        sources={sources}
        targets={targets}
        onNotify={(msg) => showNotice(msg)}
      />
    </div>
  );
}
