import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BellPlus,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { StickyDataTable, type StickyColumnDef } from '@/components/StickyDataTable';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useResizableColumnWidths } from '@/hooks/use-resizable-column-widths';
import {
  loadStoredColumnWidths,
  saveStoredColumnWidths,
} from '@/lib/column-width-storage';
import { api, type ExceptionPushRule, type ExceptionSnapshotItem, type ExceptionSourceMeta } from '@/lib/api';
import { listTableWrap } from '@/lib/list-table-tokens';
import { cn } from '@/lib/utils';
import { formatRelativeTime } from './formatters';

export type BoardToRuleDraft = Partial<ExceptionPushRule>;

const COLUMN_WIDTHS_KEY_PREFIX = 'scm.exception-push.board-col-widths-v2';

const SKIP_BOARD_COLUMNS = new Set(['处理状态', '图片', '操作', '处理中', '已处理']);

function defaultBoardColumnWidth(columnId: string): number {
  if (columnId === '_actions') return 110;
  if (columnId === '处理状态') return 96;
  if (/库存|可用|占用|在途|数量|毛利|毛利率|售价|邮费|总金额|折扣/.test(columnId)) return 112;
  if (/订单号|包裹号|SKU|WSKU|MSKU|ASIN|追踪号/.test(columnId)) return 140;
  if (/名称|备注|原因|地址|链接/.test(columnId)) return 180;
  if (/时间|日期/.test(columnId)) return 150;
  return 120;
}

/** 仅按列名判定数值列；勿按单元格内容右对齐（纯数字 SKU/单号会错位） */
function isNumericBoardColumn(columnId: string): boolean {
  if (/订单号|包裹号|SKU|WSKU|MSKU|ASIN|追踪号|账号/.test(columnId)) return false;
  return /数量|库存|可用|占用|在途|毛利|毛利率|售价|邮费|总金额|折扣/.test(columnId);
}

/** 保持飞书表字段顺序（由同步 fieldSchema / bitable 顺序提供），仅过滤看板不展示列 */
function orderBoardColumns(fieldNames: string[]): string[] {
  return fieldNames.filter((n) => n && !SKIP_BOARD_COLUMNS.has(n) && !n.startsWith('_'));
}

function cellText(row: ExceptionSnapshotItem, field: string): string {
  if (field === '处理状态') return row.processingStatus || '-';
  if (field === '订单号') {
    const raw = row.rawFields?.[field];
    const s = raw == null ? '' : String(raw).trim();
    return s || row.orderKey || '-';
  }
  if (field === '包裹号') {
    // 大量订单尚未生成包裹号；空值保持为空，禁止用订单号回填
    const raw = row.rawFields?.[field];
    const s = raw == null ? '' : String(raw).trim();
    return s || '-';
  }
  const raw = row.rawFields?.[field];
  if (raw == null) return '-';
  const s = String(raw).trim();
  return s || '-';
}

export function ExceptionBoardTab({
  sources,
  onSyncAll,
  isSyncing,
  onCreateRuleFromFilters,
}: {
  sources: ExceptionSourceMeta[];
  onSyncAll: () => void;
  isSyncing: boolean;
  onCreateRuleFromFilters: (draft: BoardToRuleDraft) => void;
}) {
  const [selectedSource, setSelectedSource] = useState<string>('size_exception');
  const [statusMode, setStatusMode] = useState<string>('pending');
  const [platform, setPlatform] = useState<string>('');
  const [site, setSite] = useState<string>('');
  const [warehouse, setWarehouse] = useState<string>('');
  const [team, setTeam] = useState<string>('');
  const [q, setQ] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const query = useQuery({
    queryKey: [
      'exception-snapshots',
      selectedSource,
      statusMode,
      platform,
      site,
      warehouse,
      team,
      q,
      page,
    ],
    queryFn: () =>
      api.queryExceptionSnapshots({
        sources: selectedSource ? [selectedSource] : undefined,
        statusMode,
        platform: platform || undefined,
        site: site || undefined,
        warehouse: warehouse || undefined,
        team: team || undefined,
        q: q.trim() || undefined,
        page,
        pageSize: 30,
      }),
  });

  const data = query.data;
  const displaySources = data?.sources ?? sources;
  const totalRowsAll = displaySources.reduce((sum, s) => sum + s.rowCount, 0);
  const latestSync = displaySources
    .map((s) => s.lastSyncedAt)
    .filter((v): v is string => Boolean(v))
    .sort()
    .at(-1);

  const activeSourceMeta = selectedSource
    ? displaySources.find((s) => s.key === selectedSource)
    : undefined;

  const fieldColumns = useMemo(() => {
    if (!activeSourceMeta) return [] as string[];
    const nativeNames = activeSourceMeta.fields
      .filter((f) => !f.isDerived)
      .map((f) => f.name);
    return orderBoardColumns(nativeNames);
  }, [activeSourceMeta]);

  const stickyColumns: StickyColumnDef[] = useMemo(() => {
    const cols: StickyColumnDef[] = fieldColumns.map((id) => ({
      id,
      label: id,
      flexGrow: /名称|备注|原因|链接|轨迹/.test(id),
    }));
    cols.push({ id: '处理状态', label: '处理状态' });
    cols.push({ id: '_actions', label: '原表' });
    return cols;
  }, [fieldColumns]);

  const columnIds = useMemo(() => stickyColumns.map((c) => c.id), [stickyColumns]);
  const columnWidthsKey = `${COLUMN_WIDTHS_KEY_PREFIX}:${selectedSource || 'size_exception'}`;
  const loadBoardWidths = useCallback(
    () => loadStoredColumnWidths(columnWidthsKey),
    [columnWidthsKey],
  );
  const saveBoardWidths = useCallback(
    (widths: Record<string, number>) => saveStoredColumnWidths(columnWidthsKey, widths),
    [columnWidthsKey],
  );

  const columnWidths = useResizableColumnWidths({
    storageKey: columnWidthsKey,
    loadWidths: loadBoardWidths,
    saveWidths: saveBoardWidths,
    defaultColumnWidth: defaultBoardColumnWidth,
    maxWidth: 480,
    columnIds,
  });

  const resetFilters = () => {
    setSelectedSource('size_exception');
    setStatusMode('pending');
    setPlatform('');
    setSite('');
    setWarehouse('');
    setTeam('');
    setQ('');
    setPage(1);
  };

  const handleSaveAsRule = () => {
    const sourceKey = selectedSource || 'size_exception';
    const sourceMeta = displaySources.find((s) => s.key === sourceKey);
    const children: Array<Record<string, unknown>> = [];
    if (statusMode === 'pending') {
      children.push({ field: '_processing_status', op: 'neq', value: '已完成' });
    } else if (statusMode && statusMode !== 'all') {
      children.push({ field: '_processing_status', op: 'eq', value: statusMode });
    }
    if (platform) children.push({ field: '平台', op: 'eq', value: platform });
    if (site) children.push({ field: '站点', op: 'eq', value: site });
    if (warehouse) children.push({ field: '仓库', op: 'eq', value: warehouse });
    if (team) children.push({ field: '二级团队', op: 'eq', value: team });

    const nameParts = [sourceMeta?.shortLabel ?? '异常订单', site || platform || team || '自定义推送'].filter(
      Boolean,
    );

    onCreateRuleFromFilters({
      name: nameParts.join(' · '),
      sourceTableKey: sourceKey,
      filterAst: { op: 'and', children },
      routingMode: 'static',
      routingConfig: { targets: [] },
      aggregationMode: 'detail_list',
      aggregationConfig: { groupByField: '二级团队', topN: 15 },
      scheduleType: 'interval',
      scheduleConfig: { minutes: 60, activeHours: { start: '09:00', end: '21:00' } },
      cooldownHours: 24,
      runMode: 'test',
    });
  };

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 30)));
  const frozenLeft =
    fieldColumns[0] === '订单号' || fieldColumns[0] === '包裹号' ? [fieldColumns[0]] : [];

  return (
    <div className="space-y-4">
      {/* 各场景独立 KPI（订单/包裹不混算汇总） */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {displaySources.map((s) => {
          const active = selectedSource === s.key;
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => {
                setSelectedSource(s.key);
                setPage(1);
              }}
              className={`rounded-md border p-3 text-left transition ${
                active
                  ? 'border-primary bg-orange-50/60 shadow-sm'
                  : 'border-border bg-white hover:border-primary/40'
              }`}
            >
              <div className="truncate text-xs font-medium text-text-main" title={s.label}>
                {s.shortLabel}
              </div>
              {s.viewName ? (
                <div className="mt-0.5 truncate text-[10px] text-text-hint" title={`飞书视图：${s.viewName}`}>
                  视图 · {s.viewName}
                </div>
              ) : null}
              <div className="mt-1 font-mono text-xl font-bold text-text-main">
                {s.pendingCount}
              </div>
              <div className="mt-0.5 flex items-center justify-between text-[11px] text-text-hint">
                <span>总 {s.rowCount}</span>
                <span
                  className={
                    s.lastStatus === 'failed'
                      ? 'text-destructive'
                      : s.lastStatus === 'success'
                        ? 'text-emerald-600'
                        : ''
                  }
                >
                  {s.lastStatus === 'failed' ? '同步失败' : formatRelativeTime(s.lastSyncedAt)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {totalRowsAll === 0 && !query.isLoading ? (
        <Card className="border-dashed border-orange-300 bg-orange-50/40">
          <CardContent className="flex flex-wrap items-center justify-between gap-4 py-6">
            <div>
              <div className="text-sm font-semibold text-text-main">
                尚未拉取飞书多维表格快照
              </div>
              <p className="mt-1 text-xs text-text-sub">
                看板使用只读快照做毫秒级筛选（真相源仍在飞书 Base）。点击右侧按钮同步一次即可立即可查、可配规则。
              </p>
            </div>
            <Button onClick={onSyncAll} disabled={isSyncing}>
              <RefreshCw className={`mr-1.5 h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? '正在同步异常表…' : '立即同步飞书快照'}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className="space-y-3 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-text-hint" />
              <Input
                className="h-9 pl-8 text-sm"
                placeholder="搜订单号 / SKU / 异常原因 / 处理备注 / 查询备注…"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
              />
            </div>

            <select
              className="h-9 rounded-md border border-border bg-white px-2.5 text-sm text-text-main"
              value={statusMode}
              onChange={(e) => {
                setStatusMode(e.target.value);
                setPage(1);
              }}
            >
              <option value="pending">仅未完成</option>
              <option value="all">全部状态</option>
              {(data?.facets.statuses ?? ['待处理', '处理中', '已完成']).map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            <select
              className="h-9 rounded-md border border-border bg-white px-2.5 text-sm text-text-main"
              value={platform}
              onChange={(e) => {
                setPlatform(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部平台</option>
              {(data?.facets.platforms ?? []).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>

            <select
              className="h-9 rounded-md border border-border bg-white px-2.5 text-sm text-text-main"
              value={site}
              onChange={(e) => {
                setSite(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部站点</option>
              {(data?.facets.sites ?? []).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            <select
              className="h-9 rounded-md border border-border bg-white px-2.5 text-sm text-text-main"
              value={warehouse}
              onChange={(e) => {
                setWarehouse(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部仓库</option>
              {(data?.facets.warehouses ?? []).map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>

            <select
              className="h-9 rounded-md border border-border bg-white px-2.5 text-sm text-text-main"
              value={team}
              onChange={(e) => {
                setTeam(e.target.value);
                setPage(1);
              }}
            >
              <option value="">全部二级团队</option>
              {(data?.facets.teams ?? []).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <Button variant="ghost" size="sm" onClick={resetFilters} className="h-9 text-text-sub">
              <RotateCcw className="mr-1 h-3.5 w-3.5" />
              重置
            </Button>

            <Button
              variant="ghost"
              size="sm"
              className="h-9 text-text-sub"
              onClick={() => columnWidths.resetWidths(columnIds)}
            >
              重置列宽
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={handleSaveAsRule}
              className="ml-auto h-9 border-primary/50 text-primary hover:bg-orange-50"
            >
              <BellPlus className="mr-1.5 h-4 w-4" />
              将当前筛选存为推送规则
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between text-xs text-text-hint">
            <span>
              匹配 <strong className="font-mono text-text-main">{data?.total ?? 0}</strong> 条
              {fieldColumns.length ? (
                <>
                  {' '}
                  · 展示 <strong className="font-mono text-text-main">{fieldColumns.length}</strong> 列原表字段（含库存）
                </>
              ) : null}
              {latestSync ? ` · 快照同步于 ${formatRelativeTime(latestSync)}` : ''}
            </span>
            <span>列头右缘可拖动调宽 · 与库存周转表交互一致</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-0 p-4">
          {activeSourceMeta?.viewName ? (
            <div className="mb-3 rounded-md border border-orange-200 bg-orange-50/40 px-3 py-2 text-xs text-text-sub">
              对齐飞书视图「{activeSourceMeta.viewName}」全字段展示
              {activeSourceMeta.description ? ` · ${activeSourceMeta.description}` : ''}
            </div>
          ) : null}

          <StickyDataTable
            columns={stickyColumns}
            items={data?.items ?? []}
            rowKey={(row) => row.id}
            frozenColumnIds={frozenLeft}
            frozenRightColumnIds={['_actions']}
            getWidth={columnWidths.getWidth}
            onResizeStart={columnWidths.onResizeStart}
            loading={query.isLoading}
            emptyLabel="当前筛选条件下没有异常订单"
            layoutKey={`${selectedSource}:${columnWidths.layoutKey}:${fieldColumns.length}`}
            wrapClassName={listTableWrap}
            renderCell={(row, columnId) => {
              if (columnId === '_actions') {
                return row.rowUrl ? (
                  <a
                    href={row.rowUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                    onClick={(e) => e.stopPropagation()}
                  >
                    去飞书处理
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  <span className="text-xs text-text-hint">-</span>
                );
              }

              if (columnId === '处理状态') {
                return (
                  <span
                    className={`inline-flex rounded-full px-2 py-0.5 text-xs ${
                      row.processingStatus === '已完成'
                        ? 'bg-emerald-50 text-emerald-700'
                        : row.processingStatus === '处理中'
                          ? 'bg-blue-50 text-blue-700'
                          : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {row.processingStatus}
                  </span>
                );
              }

              const text = cellText(row, columnId);
              const numeric = isNumericBoardColumn(columnId);
              const mono = /订单号|包裹号|SKU|WSKU|MSKU|ASIN|追踪号/.test(columnId);
              return (
                <div
                  className={cn(
                    'truncate text-left text-xs text-text-main',
                    numeric && 'text-right font-mono tabular-nums',
                    mono && 'font-mono',
                  )}
                  title={text}
                >
                  {text}
                </div>
              );
            }}
          />

          {totalPages > 1 ? (
            <div className="mt-3 flex items-center justify-between border-t border-border pt-2.5 text-xs text-text-sub">
              <span>
                第 {page} / {totalPages} 页
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  下一页
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
