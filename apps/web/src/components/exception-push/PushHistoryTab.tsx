import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Eye, RotateCcw, Search, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api, type ExceptionPushLog, type ExceptionPushRule } from '@/lib/api';
import { FeishuCardPreview } from './FeishuCardPreview';

export function PushHistoryTab({
  rules,
  onNotify,
}: {
  rules: ExceptionPushRule[];
  onNotify: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<'logs' | 'cooldown'>('logs');
  const [selectedLog, setSelectedLog] = useState<ExceptionPushLog | null>(null);
  const [ledgerKeyword, setLedgerKeyword] = useState('');

  const logsQuery = useQuery({
    queryKey: ['exception-push-logs'],
    queryFn: () => api.listExceptionPushLogs(80),
  });

  const ledgerQuery = useQuery({
    queryKey: ['exception-push-ledger'],
    queryFn: () => api.listExceptionPushLedger(120),
    enabled: subTab === 'cooldown',
  });

  const resetCooldown = useMutation({
    mutationFn: (id: string) => api.resetExceptionPushLedgerCooldown(id),
    onSuccess: async () => {
      onNotify('已解除该订单冷却，下次命中将重新推送');
      await qc.invalidateQueries({ queryKey: ['exception-push-ledger'] });
    },
    onError: (err: Error) => onNotify(err.message),
  });

  const ruleNameById = new Map(rules.map((r) => [r.id, r.name]));
  const ruleNameByCode = new Map(rules.map((r) => [r.code, r.name]));

  const logs = logsQuery.data?.items ?? [];
  const ledgerItems = (ledgerQuery.data?.items ?? []).filter((item) => {
    const kw = ledgerKeyword.trim().toLowerCase();
    if (!kw) return true;
    return (
      item.orderKey.toLowerCase().includes(kw) ||
      (item.formalTargetName ?? '').toLowerCase().includes(kw)
    );
  });

  const resolveRuleLabel = (log: ExceptionPushLog) => {
    if (log.ruleCode === 'unmatched_routes') return '系统诊断：未绑定群映射';
    if (log.ruleId && ruleNameById.has(log.ruleId)) return ruleNameById.get(log.ruleId)!;
    if (log.ruleCode && ruleNameByCode.has(log.ruleCode)) return ruleNameByCode.get(log.ruleCode)!;
    return log.ruleCode || '推送任务';
  };

  const previewOf = (log: ExceptionPushLog): Record<string, unknown> | null => {
    const raw = log.previewPayload as unknown;
    if (!raw) return null;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as unknown;
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  };

  const isEmptyRunLog = (log: ExceptionPushLog) => {
    const payload = previewOf(log);
    return (
      payload?.kind === 'rule_run_empty' ||
      String(log.formalTargetName ?? '').startsWith('调度已执行')
    );
  };

  const emptyRunSummary = (log: ExceptionPushLog) => {
    const payload = previewOf(log);
    if (typeof payload?.summary === 'string' && payload.summary) return payload.summary;
    return log.formalTargetName || '本轮定时已执行，未发出飞书消息';
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={subTab === 'logs' ? 'default' : 'outline'}
          onClick={() => setSubTab('logs')}
        >
          发送历史（{logs.length}）
        </Button>
        <Button
          size="sm"
          variant={subTab === 'cooldown' ? 'default' : 'outline'}
          onClick={() => setSubTab('cooldown')}
        >
          防打扰冷却清单
        </Button>
      </div>

      {subTab === 'logs' ? (
        <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
          <Card>
            <CardHeader className="space-y-1 py-3">
              <CardTitle className="text-base">最近推送记录</CardTitle>
              <p className="text-[11px] font-normal text-text-hint">
                「15分钟巡检」= 后台定时任务；只有规则到点且通过冷却才会真正发飞书。
                「系统诊断 / 调度已执行 / 未发飞书」表示巡检跑过但没发出消息，便于对账。
              </p>
            </CardHeader>
            <CardContent className="max-h-[600px] divide-y divide-border/70 overflow-auto p-0">
              {logs.length === 0 ? (
                <div className="py-10 text-center text-sm text-text-hint">暂无推送记录</div>
              ) : (
                logs.map((log) => {
                  const isUnmatched = log.ruleCode === 'unmatched_routes';
                  const isEmptyRun = isEmptyRunLog(log);
                  const isSelected = selectedLog?.id === log.id;
                  return (
                    <div
                      key={log.id}
                      onClick={() => setSelectedLog(log)}
                      className={`flex cursor-pointer items-start justify-between gap-3 px-4 py-3 text-sm transition hover:bg-slate-50 ${
                        isSelected ? 'bg-orange-50/60' : ''
                      }`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {log.status === 'failed' ? (
                            <XCircle className="h-4 w-4 shrink-0 text-destructive" />
                          ) : isUnmatched || isEmptyRun ? (
                            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                          )}
                          <span className="font-medium text-text-main">
                            {resolveRuleLabel(log)}
                          </span>
                          {isEmptyRun ? (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                              未发飞书
                            </span>
                          ) : isUnmatched ? (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-700">
                              未发飞书
                            </span>
                          ) : log.isTestPush ? (
                            <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[11px] text-orange-700">
                              已发·测试群
                            </span>
                          ) : (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] text-emerald-700">
                              已发·正式群
                            </span>
                          )}
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-text-sub">
                            {log.triggerMode === 'cron'
                              ? '15分钟巡检'
                              : log.triggerMode === 'dry_run'
                                ? '试运行'
                                : '手动触发'}
                          </span>
                        </div>

                        <div className="text-xs text-text-sub">
                          {isEmptyRun ? (
                            emptyRunSummary(log)
                          ) : isUnmatched ? (
                            <>
                              有 <strong className="font-mono text-text-main">{log.orderCount}</strong>{' '}
                              单因未配置接收群被跳过（不是业务推送）
                            </>
                          ) : (
                            <>
                              {log.formalTargetName ? `应发：${log.formalTargetName} · ` : ''}
                              {log.actualTargetName ? `实发：${log.actualTargetName} · ` : ''}
                              <strong className="font-mono text-text-main">{log.orderCount}</strong> 单
                            </>
                          )}
                        </div>

                        {log.errorMessage ? (
                          <div className="text-xs text-destructive">{log.errorMessage}</div>
                        ) : null}
                      </div>

                      <div className="shrink-0 text-right text-xs text-text-hint">
                        <div>
                          {new Date(log.createdAt).toLocaleString('zh-CN', {
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </div>
                        <div className="mt-1 inline-flex items-center gap-0.5 text-primary">
                          <Eye className="h-3 w-3" />
                          详情
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">消息卡片与单号详情</CardTitle>
            </CardHeader>
            <CardContent className="max-h-[600px] space-y-3 overflow-auto text-sm">
              {!selectedLog ? (
                <div className="py-12 text-center text-xs text-text-hint">
                  点击左侧任意一条记录，查看飞书卡片、空跑原因或未绑定清单
                </div>
              ) : selectedLog.ruleCode === 'unmatched_routes' ? (
                <div className="space-y-2">
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                    这不是业务推送。以下订单命中了规则筛选，但字段值未配置接收群，因此<strong>没有发飞书</strong>
                    。请到对应规则「编辑配置」补齐映射。
                  </div>
                  <ul className="max-h-[420px] list-disc space-y-1 overflow-auto pl-5 text-xs text-text-sub">
                    {(selectedLog.unmatchedKeys ?? []).slice(0, 100).map((k, i) => (
                      <li key={i} className="font-mono">
                        {k}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : isEmptyRunLog(selectedLog) ? (
                <div className="space-y-3">
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
                    {emptyRunSummary(selectedLog)}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs text-text-sub sm:grid-cols-4">
                    {([
                      ['命中', previewOf(selectedLog)?.hit],
                      ['冷却跳过', previewOf(selectedLog)?.cooled],
                      ['未绑定群', previewOf(selectedLog)?.unmatched],
                      ['可发送', previewOf(selectedLog)?.queued],
                    ] as const).map(([label, val]) => (
                      <div key={String(label)} className="rounded border border-border bg-white p-2 text-center">
                        <div className="text-[11px] text-text-hint">{label}</div>
                        <div className="font-mono text-base font-semibold text-text-main">
                          {typeof val === 'number' ? val : 0}
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-text-hint">
                    若原因是冷却：可到「防打扰冷却清单」解除，或把规则冷却改为 -1（不冷却）后再等下一轮巡检。
                  </p>
                </div>
              ) : (
                <>
                  {previewOf(selectedLog) && 'header' in (previewOf(selectedLog) ?? {}) ? (
                    <FeishuCardPreview card={previewOf(selectedLog)!} />
                  ) : (
                    <div className="rounded border border-dashed border-border p-4 text-xs text-text-hint">
                      历史旧记录未保存卡片快照（新发送的记录均会自动保存卡片预览）
                    </div>
                  )}

                  {selectedLog.orderKeys?.length ? (
                    <div className="space-y-1 pt-2">
                      <div className="text-xs font-medium text-text-sub">
                        包含单号（{selectedLog.orderKeys.length}）：
                      </div>
                      <div className="max-h-40 overflow-auto rounded bg-slate-50 p-2 font-mono text-xs text-text-sub">
                        {selectedLog.orderKeys.join(', ')}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 py-3">
            <div>
              <CardTitle className="text-base">防打扰冷却清单</CardTitle>
              <p className="mt-0.5 text-xs text-text-sub">
                冷却按规则配置：-1 不冷却、0 仅推一次、默认 24 小时每日同单一次；若需立刻重推，点「解除冷却」即可。
              </p>
            </div>
            <div className="relative w-64">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-text-hint" />
              <Input
                className="h-8 pl-8 text-xs"
                placeholder="搜订单号或接收群…"
                value={ledgerKeyword}
                onChange={(e) => setLedgerKeyword(e.target.value)}
              />
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="max-h-[540px] overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-slate-50 text-xs text-text-sub">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">订单 / 包裹号</th>
                    <th className="px-4 py-2.5 font-medium">对应规则</th>
                    <th className="px-4 py-2.5 font-medium">接收对象</th>
                    <th className="px-4 py-2.5 font-medium">累计推送</th>
                    <th className="px-4 py-2.5 font-medium">上次推送时间</th>
                    <th className="px-4 py-2.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {ledgerItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-xs text-text-hint">
                        暂无冷却记录
                      </td>
                    </tr>
                  ) : (
                    ledgerItems.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-mono text-xs font-medium text-text-main">
                          {row.orderKey}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-text-sub">
                          {ruleNameById.get(row.ruleId) ?? '-'}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-text-sub">
                          {row.formalTargetName || '-'}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-text-main">
                          {row.pushCount} 次
                        </td>
                        <td className="px-4 py-2.5 text-xs text-text-hint">
                          {new Date(row.lastPushedAt).toLocaleString('zh-CN')}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={resetCooldown.isPending}
                            onClick={() => resetCooldown.mutate(row.id)}
                          >
                            <RotateCcw className="mr-1 h-3 w-3" />
                            解除冷却
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
