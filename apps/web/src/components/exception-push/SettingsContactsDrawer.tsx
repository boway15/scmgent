import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Database, RefreshCw, ShieldAlert, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  api,
  type ExceptionPushSettings,
  type ExceptionPushTarget,
  type ExceptionSourceMeta,
} from '@/lib/api';
import { formatRelativeTime } from './formatters';
import { useBodyScrollLock } from './useBodyScrollLock';

export function SettingsContactsDrawer({
  open,
  onClose,
  settings,
  sources,
  targets,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  settings: ExceptionPushSettings | null | undefined;
  sources: ExceptionSourceMeta[];
  targets: ExceptionPushTarget[];
  onNotify: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [section, setSection] = useState<'sources' | 'targets' | 'advanced'>('sources');
  const [manualUser, setManualUser] = useState({ name: '', feishuId: '', email: '' });
  const [testChatId, setTestChatId] = useState(settings?.testChatId ?? '');
  const [testChatName, setTestChatName] = useState(settings?.testChatName ?? '');
  const [selfClearText, setSelfClearText] = useState(
    (settings?.selfClearAccounts ?? []).join(', '),
  );

  useBodyScrollLock(open);

  const syncSource = useMutation({
    mutationFn: (sourceKeys?: string[]) => api.syncExceptionSnapshots({ sourceKeys }),
    onSuccess: async (res) => {
      onNotify(`快照同步完成：共 ${res.totalRows} 条，待处理 ${res.totalPending} 条`);
      await qc.invalidateQueries({ queryKey: ['exception-source-meta'] });
      await qc.invalidateQueries({ queryKey: ['exception-snapshots'] });
    },
    onError: (err: Error) => onNotify(err.message),
  });

  const syncChats = useMutation({
    mutationFn: () => api.syncExceptionPushChats(),
    onSuccess: async (r) => {
      onNotify(`已从飞书同步 ${r.synced} 个机器人所在群`);
      await qc.invalidateQueries({ queryKey: ['exception-push-targets'] });
    },
    onError: (err: Error) => onNotify(err.message),
  });

  const syncUsers = useMutation({
    mutationFn: () => api.syncExceptionPushUsersFromLogin(),
    onSuccess: async (r) => {
      onNotify(`已同步 ${r.upserted} 位登录用户 open_id`);
      await qc.invalidateQueries({ queryKey: ['exception-push-targets'] });
    },
    onError: (err: Error) => onNotify(err.message),
  });

  const syncChatMembers = useMutation({
    mutationFn: () => api.syncExceptionPushChatMembers(),
    onSuccess: async (r) => {
      const errHint = r.errors.length ? `；部分群失败：${r.errors.slice(0, 2).join('；')}` : '';
      onNotify(
        `已从 ${r.scannedChats} 个群同步成员，新增/更新 ${r.upserted} 人（当前个人目标 ${r.userCount}）${errHint}`,
      );
      await qc.invalidateQueries({ queryKey: ['exception-push-targets'] });
    },
    onError: (err: Error) => onNotify(err.message),
  });

  const createTarget = useMutation({
    mutationFn: () =>
      api.createExceptionPushTarget({
        targetType: 'user',
        name: manualUser.name.trim(),
        feishuId: manualUser.feishuId.trim(),
        email: manualUser.email.trim() || undefined,
        aliases: [manualUser.name.trim()],
      }),
    onSuccess: async () => {
      setManualUser({ name: '', feishuId: '', email: '' });
      onNotify('已添加人员目标');
      await qc.invalidateQueries({ queryKey: ['exception-push-targets'] });
    },
    onError: (err: Error) => onNotify(err.message),
  });

  const saveSettings = useMutation({
    mutationFn: () =>
      api.patchExceptionPushSettings({
        testChatId: testChatId.trim() || settings?.testChatId,
        testChatName: testChatName.trim() || settings?.testChatName,
        selfClearAccounts: selfClearText
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    onSuccess: async () => {
      onNotify('全局配置已保存');
      await qc.invalidateQueries({ queryKey: ['exception-push-settings'] });
    },
    onError: (err: Error) => onNotify(err.message),
  });

  const chats = targets.filter((t) => t.targetType === 'chat');
  const users = targets.filter((t) => t.targetType === 'user');

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40"
      onWheel={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
    >
      <div className="flex h-full w-full max-w-2xl flex-col overflow-hidden bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-text-main">数据源与通讯录设置</h2>
            <p className="text-xs text-text-sub">
              维护飞书多维表格同步状态、机器人群/人员列表与测试安全阀参数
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

        <div className="flex gap-2 border-b border-border bg-slate-50 px-5 py-2.5">
          <Button
            size="sm"
            variant={section === 'sources' ? 'default' : 'outline'}
            onClick={() => setSection('sources')}
          >
            <Database className="mr-1.5 h-3.5 w-3.5" />
            飞书数据源（{sources.length}）
          </Button>
          <Button
            size="sm"
            variant={section === 'targets' ? 'default' : 'outline'}
            onClick={() => setSection('targets')}
          >
            <Users className="mr-1.5 h-3.5 w-3.5" />
            群与人员（{targets.length}）
          </Button>
          <Button
            size="sm"
            variant={section === 'advanced' ? 'default' : 'outline'}
            onClick={() => setSection('advanced')}
          >
            <ShieldAlert className="mr-1.5 h-3.5 w-3.5" />
            测试群与词典
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 pb-8">
          {section === 'sources' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-text-sub">
                  Base App Token：<code className="font-mono">{settings?.baseAppToken ?? '-'}</code>
                </span>
                <Button
                  size="sm"
                  onClick={() => syncSource.mutate(undefined)}
                  disabled={syncSource.isPending}
                >
                  <RefreshCw
                    className={`mr-1.5 h-3.5 w-3.5 ${syncSource.isPending ? 'animate-spin' : ''}`}
                  />
                  {syncSource.isPending ? '全量同步中…' : '全量刷新快照'}
                </Button>
              </div>

              <div className="divide-y divide-border rounded-md border border-border">
                {sources.map((s) => (
                  <div key={s.key} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div>
                      <div className="text-sm font-medium text-text-main">{s.label}</div>
                      <div className="text-xs text-text-sub">
                        总计 <strong className="font-mono">{s.rowCount}</strong> 条 · 未完成{' '}
                        <strong className="font-mono text-primary">{s.pendingCount}</strong> 条 ·
                        上次同步 {formatRelativeTime(s.lastSyncedAt)}
                      </div>
                      {s.lastError ? (
                        <div className="mt-0.5 text-xs text-destructive">{s.lastError}</div>
                      ) : null}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={syncSource.isPending}
                      onClick={() => syncSource.mutate([s.key])}
                    >
                      单表同步
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {section === 'targets' ? (
            <div className="space-y-4">
              <div className="rounded-md border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900">
                <div className="font-semibold">个人 open_id 怎么获取？</div>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-blue-800">
                  <li>
                    <strong>推荐</strong>：先点「同步机器人所在飞书群」，再点「从群成员同步 open_id」。系统会自动把群里同事的
                    <code className="mx-0.5 rounded bg-white px-1">ou_</code>
                    开头 ID 写入下方人员列表，可直接选作推送/@ 对象。
                  </li>
                  <li>
                    若已用飞书登录本系统：点「同步系统登录用户 open_id」，会写入登录时绑定的 open_id。
                  </li>
                  <li>
                    手动补录：在飞书开放平台 → 应用 → 权限与调试 / API 调试台调用
                    <code className="mx-0.5 rounded bg-white px-1">contact/v3/users</code>
                    ，或让对方把个人卡片里的 open_id（ou_…）发给你后粘贴下方。
                  </li>
                </ol>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => syncChats.mutate()}
                  disabled={syncChats.isPending}
                >
                  <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${syncChats.isPending ? 'animate-spin' : ''}`} />
                  同步机器人所在飞书群
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => syncChatMembers.mutate()}
                  disabled={syncChatMembers.isPending || chats.length === 0}
                >
                  <RefreshCw
                    className={`mr-1.5 h-3.5 w-3.5 ${syncChatMembers.isPending ? 'animate-spin' : ''}`}
                  />
                  {syncChatMembers.isPending ? '同步群成员中…' : '从群成员同步 open_id'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => syncUsers.mutate()}
                  disabled={syncUsers.isPending}
                >
                  同步系统登录用户 open_id
                </Button>
              </div>

              <div className="space-y-2 rounded-md border border-border bg-slate-50/70 p-3">
                <div className="text-xs font-medium text-text-main">手动补录个人（用于私聊或 @负责人）</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Input
                    className="h-8 bg-white text-xs"
                    placeholder="姓名"
                    value={manualUser.name}
                    onChange={(e) => setManualUser((s) => ({ ...s, name: e.target.value }))}
                  />
                  <Input
                    className="h-8 bg-white text-xs"
                    placeholder="飞书 open_id (ou_...)"
                    value={manualUser.feishuId}
                    onChange={(e) => setManualUser((s) => ({ ...s, feishuId: e.target.value }))}
                  />
                  <div className="flex gap-2">
                    <Input
                      className="h-8 bg-white text-xs"
                      placeholder="邮箱（可选）"
                      value={manualUser.email}
                      onChange={(e) => setManualUser((s) => ({ ...s, email: e.target.value }))}
                    />
                    <Button
                      size="sm"
                      className="h-8 shrink-0 text-xs"
                      disabled={!manualUser.name.trim() || !manualUser.feishuId.trim()}
                      onClick={() => createTarget.mutate()}
                    >
                      添加
                    </Button>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-text-sub">飞书群（{chats.length}）</div>
                <div className="max-h-56 divide-y divide-border overflow-auto rounded-md border border-border">
                  {chats.map((t) => (
                    <div key={t.id} className="flex items-center justify-between px-3 py-2 text-xs">
                      <span className="font-medium text-text-main">{t.name}</span>
                      <code className="font-mono text-text-hint">{t.feishuId}</code>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-text-sub">个人目标（{users.length}）</div>
                <div className="max-h-48 divide-y divide-border overflow-auto rounded-md border border-border">
                  {users.length === 0 ? (
                    <div className="p-3 text-center text-xs text-text-hint">暂无个人目标</div>
                  ) : (
                    users.map((t) => (
                      <div key={t.id} className="flex items-center justify-between px-3 py-2 text-xs">
                        <span className="font-medium text-text-main">{t.name}</span>
                        <code className="font-mono text-text-hint">{t.feishuId}</code>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {section === 'advanced' ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-text-main">测试群名称</label>
                <Input
                  value={testChatName}
                  onChange={(e) => setTestChatName(e.target.value)}
                  placeholder="迅捷订单&时效测试"
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-text-main">测试群 Chat ID</label>
                <Input
                  value={testChatId}
                  onChange={(e) => setTestChatId(e.target.value)}
                  placeholder="oc_..."
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-text-main">
                  自清账号清单（逗号分隔，用于「新包裹」自清不一致判定）
                </label>
                <textarea
                  className="min-h-[88px] w-full rounded-md border border-border p-2.5 text-xs text-text-main"
                  value={selfClearText}
                  onChange={(e) => setSelfClearText(e.target.value)}
                />
              </div>
              <Button onClick={() => saveSettings.mutate()} disabled={saveSettings.isPending}>
                {saveSettings.isPending ? '保存中…' : '保存配置'}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
