import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import { formatDateTimeCst } from '@/lib/utils';
import { formatAuditAction, formatAuditDetail, formatAuditResult } from '@/lib/audit-action-label';

function formatTime(value: string): string {
  return formatDateTimeCst(value);
}

function ResultMark({ detail }: { detail?: string | null }) {
  const result = formatAuditResult(detail);
  if (!result) return null;
  const failed = result === '失败';
  return (
    <span
      className={
        failed
          ? 'shrink-0 rounded bg-red-50 px-1.5 py-0.5 text-[11px] leading-4 text-red-700'
          : 'shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] leading-4 text-emerald-700'
      }
    >
      {result}
    </span>
  );
}

export function AuditLogsPage() {
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['audit-logs', page, appliedKeyword],
    queryFn: () =>
      api.getAuditLogs({
        page,
        pageSize,
        q: appliedKeyword || undefined,
      }),
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader title="操作日志" />
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>系统操作记录</CardTitle>
          <span className="text-sm text-text-sub">共 {total} 条</span>
        </CardHeader>
        <CardContent>
          <ListSearchBar
            keyword={keyword}
            onKeywordChange={setKeyword}
            onSearch={() => {
              setAppliedKeyword(keyword.trim());
              setPage(1);
            }}
            placeholder="操作 / 操作人 / 邮箱 / 对象 / 详情"
          />
          {isLoading ? (
            <p className="text-text-sub">加载中...</p>
          ) : (
            <>
              <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-text-sub">
                    <th className="w-40 whitespace-nowrap p-2 font-normal">时间</th>
                    <th className="w-40 whitespace-nowrap p-2 font-normal">操作人</th>
                    <th className="w-64 whitespace-nowrap p-2 font-normal">操作</th>
                    <th className="whitespace-nowrap p-2 font-normal">详情</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((log) => {
                    const actionLabel = formatAuditAction(log.action);
                    const detail = formatAuditDetail(log.detail);
                    const resource = [log.resourceType, log.resourceId].filter(Boolean).join(' · ');
                    return (
                      <tr key={log.id} className="border-b border-border/60 align-top">
                        <td className="whitespace-nowrap p-2 text-text-sub">{formatTime(log.createdAt)}</td>
                        <td className="w-40 p-2 text-text-main">
                          <div className="w-36 truncate">{log.userName ?? '-'}</div>
                          {log.userEmail ? (
                            <div className="w-36 truncate text-xs text-text-hint">{log.userEmail}</div>
                          ) : null}
                        </td>
                        <td className="w-64 p-2">
                          <div className="flex w-60 min-w-0 items-center gap-2">
                            <span className="truncate text-text-main" title={actionLabel}>
                              {actionLabel}
                            </span>
                            <ResultMark detail={log.detail} />
                          </div>
                          {resource ? (
                            <div className="mt-0.5 w-60 truncate font-mono text-xs text-text-hint" title={resource}>
                              {resource}
                            </div>
                          ) : null}
                        </td>
                        <td className="p-2 text-text-sub">
                          <div className="line-clamp-2 break-words" title={detail !== '-' ? detail : undefined}>
                            {detail}
                          </div>
                          {log.ipAddress ? (
                            <div
                              className="mt-0.5 truncate font-mono text-xs text-text-hint"
                              title={log.userAgent ?? undefined}
                            >
                              {log.ipAddress}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                  {!items.length && (
                    <tr>
                      <td colSpan={4} className="p-4 text-center text-text-hint">
                        暂无操作记录
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              </div>
              <ListPagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
