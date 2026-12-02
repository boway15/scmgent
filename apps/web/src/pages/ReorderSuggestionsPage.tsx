import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, notifyExportOutcome } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { DataFreshnessBanner } from '@/components/DataFreshnessBanner';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import {
  ReorderSuggestionsTable,
  draftFromRow,
  draftToXunjie,
  sameReorderDraft,
  type ReorderRowDraft,
  type ReorderSuggestionTableRow,
} from '@/components/ReorderSuggestionsTable';
import { ReorderSuggestionDetailDrawer } from '@/components/ReorderSuggestionDetailDrawer';
import { ProductScopeSwitch } from '@/components/ProductScopeSwitch';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import { useProductScope } from '@/lib/product-scope';
import { useInventoryProjectGroupsParam } from '@/lib/inventory-project-groups-url';
import { useResizableColumnWidths } from '@/hooks/use-resizable-column-widths';
import {
  defaultReorderSuggestionsColumnWidth,
  loadReorderSuggestionsColumnWidths,
  saveReorderSuggestionsColumnWidths,
} from '@/lib/reorder-suggestions-column-widths';
import { YES_NO_OPTIONS } from '@/lib/reorder-xunjie';

type StatusTab = 'pending' | 'accepted' | 'all';
type QueueFilter = 'all' | 'manual';
type SortMode = 'added_desc' | 'urgency';

export function ReorderSuggestionsPage() {
  const columnWidths = useResizableColumnWidths({
    storageKey: 'scm.reorder-suggestions.column-widths-v7',
    loadWidths: loadReorderSuggestionsColumnWidths,
    saveWidths: saveReorderSuggestionsColumnWidths,
    defaultColumnWidth: defaultReorderSuggestionsColumnWidth,
    maxWidth: 360,
    legacyStorageKeys: [
      'scm.reorder-suggestions.column-widths-v1',
      'scm.reorder-suggestions.column-widths-v2',
      'scm.reorder-suggestions.column-widths-v4',
      'scm.reorder-suggestions.column-widths-v5',
      'scm.reorder-suggestions.column-widths-v6',
    ],
    columnIds: [
      'select',
      'skuCode',
      'addedDate',
      'suggestedQty',
      'ebayQty',
      'wayfairQty',
      'walmartQty',
      'overstockQty',
      'shopifyQty',
      'manomanoQty',
      'destWarehouse',
      'shipMethod',
      'expectedDeliveryDate',
      'sampleSealed',
      'isFree',
      'remark',
      'actions',
    ],
  });
  const { productScope } = useProductScope();
  const { projectGroups, setProjectGroups } = useInventoryProjectGroupsParam();
  const [searchParams, setSearchParams] = useSearchParams();
  const skuFromUrl = searchParams.get('sku')?.trim() ?? '';
  const qc = useQueryClient();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState(skuFromUrl);
  const [appliedKeyword, setAppliedKeyword] = useState(skuFromUrl);
  const [statusTab, setStatusTab] = useState<StatusTab>('pending');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('added_desc');
  const [fulfillmentRegion, setFulfillmentRegion] = useState('');
  const [platform, setPlatform] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [drafts, setDrafts] = useState<Record<string, ReorderRowDraft>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [inspectedRow, setInspectedRow] = useState<ReorderSuggestionTableRow | null>(null);
  const [saveHint, setSaveHint] = useState<string | null>(null);
  const [exportHint, setExportHint] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [bulkWarehouse, setBulkWarehouse] = useState('');
  const [bulkShipMethod, setBulkShipMethod] = useState('');
  const [bulkSampleSealed, setBulkSampleSealed] = useState('');
  const [bulkIsFree, setBulkIsFree] = useState('');

  const { data: warehouses = [] } = useQuery({
    queryKey: ['destination-warehouses'],
    queryFn: api.getDestinationWarehouses,
    staleTime: 5 * 60_000,
  });

  const { data, isLoading } = useQuery({
    queryKey: [
      'reorder-suggestions',
      page,
      pageSize,
      appliedKeyword,
      productScope,
      statusTab,
      queueFilter,
      sortMode,
      fulfillmentRegion,
      platform,
      dateFrom,
      dateTo,
      projectGroups.join(','),
    ],
    queryFn: () =>
      api.getReorderSuggestions({
        q: appliedKeyword || undefined,
        page,
        pageSize,
        productScope,
        status: statusTab === 'all' ? undefined : statusTab,
        queue: queueFilter,
        sort: sortMode,
        fulfillmentRegion: fulfillmentRegion || undefined,
        platform: platform || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        projectGroups: projectGroups.length ? projectGroups : undefined,
      }),
  });
  const items = data?.items ?? [];

  useEffect(() => {
    setKeyword(skuFromUrl);
    setAppliedKeyword(skuFromUrl);
    setPage(1);
  }, [skuFromUrl]);

  useEffect(() => {
    setDrafts((prev) => {
      if (!items.length) return Object.keys(prev).length ? {} : prev;
      const next: Record<string, ReorderRowDraft> = {};
      for (const row of items) {
        const server = draftFromRow(row);
        const current = prev[row.id];
        next[row.id] = current && !sameReorderDraft(current, server) ? current : server;
      }
      return next;
    });
    setSelectedIds((prev) => {
      if (!prev.size) return prev;
      const valid = new Set(items.map((r) => r.id));
      const next = new Set([...prev].filter((id) => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const dirtyItems = items.filter((row) => {
    const draft = drafts[row.id];
    return draft != null && !sameReorderDraft(draft, draftFromRow(row));
  });

  useEffect(() => {
    if (!dirtyItems.length) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirtyItems.length]);

  const confirmDiscardIfDirty = useCallback((): boolean => {
    if (!dirtyItems.length) return true;
    return window.confirm(`当前有 ${dirtyItems.length} 行未保存修改，继续操作将丢失这些草稿，确定继续？`);
  }, [dirtyItems.length]);

  const runForecast = useMutation({
    mutationFn: api.runReplenishmentForecast,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      qc.invalidateQueries({ queryKey: ['safety-stock'] });
      setSaveHint('补货预测已完成（已手工加入或编辑过的行已保留）');
    },
    onError: (err) => {
      setSaveHint(err instanceof Error ? err.message : '预测计算失败');
    },
  });

  const saveRows = useMutation({
    mutationFn: () =>
      api.batchUpdateReorderSuggestions(
        dirtyItems.map((row) => ({
          id: row.id,
          ...draftToXunjie(drafts[row.id]!),
        })),
      ),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      if (result.errors.length) {
        const detail = result.errors
          .slice(0, 5)
          .map((item) => `${item.skuCode ?? item.id}: ${item.message}`)
          .join('；');
        setSaveHint(`已保存 ${result.updated} 行，失败 ${result.errors.length} 行（${detail}）`);
        return;
      }
      setSaveHint(`已保存 ${result.updated} 行`);
    },
    onError: (err) => {
      setSaveHint(err instanceof Error ? err.message : '保存失败');
    },
  });

  const deleteRow = useMutation({
    mutationFn: (id: string) => api.deleteReorderSuggestion(id),
    onMutate: (id) => setDeletingId(id),
    onSettled: () => setDeletingId(null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      setSaveHint('已删除该条补货建议');
    },
    onError: (err) => {
      setSaveHint(err instanceof Error ? err.message : '删除失败');
    },
  });

  const batchDelete = useMutation({
    mutationFn: (ids: string[]) => api.batchDeleteReorderSuggestions(ids),
    onSuccess: (res) => {
      setSelectedIds(new Set());
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      setSaveHint(`已删除 ${res.deleted} 行${res.skipped ? `（跳过 ${res.skipped} 行）` : ''}`);
    },
    onError: (err) => {
      setSaveHint(err instanceof Error ? err.message : '批量删除失败');
    },
  });

  const exportXunjie = useMutation({
    mutationFn: async (selectedOnlyIds?: string[]) => {
      if (dirtyItems.length > 0) {
        const shouldSave = window.confirm(
          `当前有 ${dirtyItems.length} 行未保存修改，是否先保存再导出？（点“取消”将中止导出）`,
        );
        if (!shouldSave) {
          throw new Error('已取消导出，请先保存修改');
        }
        const saveRes = await api.batchUpdateReorderSuggestions(
          dirtyItems.map((row) => ({
            id: row.id,
            ...draftToXunjie(drafts[row.id]!),
          })),
        );
        if (saveRes.errors.length) {
          throw new Error(`保存失败 ${saveRes.errors.length} 行，请修正后再导出`);
        }
      }
      return api.exportReorderSuggestionsXunjie({
        ids: selectedOnlyIds?.length ? selectedOnlyIds : undefined,
        q: selectedOnlyIds?.length ? undefined : appliedKeyword || undefined,
        productScope,
        fulfillmentRegion: selectedOnlyIds?.length ? undefined : fulfillmentRegion || undefined,
        platform: selectedOnlyIds?.length ? undefined : platform || undefined,
        dateFrom: selectedOnlyIds?.length ? undefined : dateFrom || undefined,
        dateTo: selectedOnlyIds?.length ? undefined : dateTo || undefined,
        projectGroups: projectGroups.length ? projectGroups : undefined,
        markExported: true,
      });
    },
    onSuccess: (result) => {
      notifyExportOutcome(result);
      setSelectedIds(new Set());
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      setExportHint('已导出迅捷导入表，对应记录已自动标记为「已导出」');
    },
    onError: (err) => {
      setExportHint(err instanceof Error ? err.message : '导出失败');
    },
  });

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const allSelected = items.length > 0 && items.every((row) => prev.has(row.id));
      if (allSelected) return new Set();
      return new Set(items.map((row) => row.id));
    });
  }, [items]);

  const applyBulkFill = () => {
    if (!selectedIds.size) return;
    const patch: Partial<ReorderRowDraft> = {};
    if (bulkWarehouse.trim()) patch.destWarehouse = bulkWarehouse.trim();
    if (bulkShipMethod.trim()) patch.shipMethod = bulkShipMethod.trim();
    if (bulkSampleSealed) patch.sampleSealed = bulkSampleSealed;
    if (bulkIsFree) patch.isFree = bulkIsFree;
    if (!Object.keys(patch).length) return;

    setDrafts((prev) => {
      const next = { ...prev };
      for (const row of items) {
        if (!selectedIds.has(row.id)) continue;
        next[row.id] = { ...(prev[row.id] ?? draftFromRow(row)), ...patch };
      }
      return next;
    });
    setSaveHint(`已将填充项应用到 ${selectedIds.size} 行草稿，请在表格旁点击「批量保存」`);
  };

  const clearSkuFilter = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('sku');
    setSearchParams(next, { replace: true });
  };

  if (isLoading && !data) return <p className="text-text-sub">加载中...</p>;

  const selectedArray = [...selectedIds];

  return (
    <div className="space-y-6">
      <PageHeader title="补货建议">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => exportXunjie.mutate(selectedArray.length ? selectedArray : undefined)}
            disabled={exportXunjie.isPending || !items.length}
          >
            {exportXunjie.isPending
              ? '导出中…'
              : selectedArray.length
                ? `导出所选（${selectedArray.length}）`
                : '导出全部待处理'}
          </Button>
          <Button
            variant="outline"
            onClick={() => runForecast.mutate()}
            disabled={runForecast.isPending}
          >
            {runForecast.isPending ? '预测计算中...' : '运行补货预测'}
          </Button>
        </div>
      </PageHeader>
      {saveHint ? <p className="text-sm text-text-sub">{saveHint}</p> : null}
      {exportHint ? <p className="text-sm text-text-sub">{exportHint}</p> : null}

      {skuFromUrl ? (
        <p className="text-sm text-text-sub">
          筛选 SKU：<span className="font-mono text-text-main">{skuFromUrl}</span>
          {' · '}
          <button type="button" className="text-primary hover:underline" onClick={clearSkuFilter}>
            清除筛选
          </button>
        </p>
      ) : null}

      <ProductScopeSwitch />
      <DataFreshnessBanner />

      <Card className="border-primary/20 bg-primary/5">
        <CardContent className="pt-6 text-sm text-text-sub">
          <p>
            <strong className="text-text-main">补货预测（按需手动触发）</strong>
            ：夜间流水线仅刷新库存健康度与安全库存，不会自动覆盖本表。点击「运行补货预测」时，系统按 SKU
            合并各区域×渠道数量并自动归位到对应平台列，已手工加入或编辑过的行不会被覆盖。
          </p>
          <p className="mt-1 text-text-hint">
            导出后对应记录自动流转为「已导出」避免重复下单（可切到「已导出」查看或勾选重导）。支持亚马逊列为 0
            但其他平台有量的单平台补货；红框单元格表示导出前需补齐目的仓或备货数量。
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <div className="flex flex-wrap items-center gap-3">
            <CardTitle>补货清单</CardTitle>
            <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs">
              {(
                [
                  { id: 'pending', label: '待处理' },
                  { id: 'accepted', label: '已导出' },
                  { id: 'all', label: '全部' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`rounded px-2.5 py-1 transition ${
                    statusTab === tab.id
                      ? 'bg-card font-medium text-text-main shadow-sm'
                      : 'text-text-sub hover:text-text-main'
                  }`}
                  onClick={() => {
                    if (statusTab === tab.id || !confirmDiscardIfDirty()) return;
                    setStatusTab(tab.id);
                    setPage(1);
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-text-sub">
            <span>在表格里改完后，用表格上方的「批量保存」。点「详情」可看库存与预测依据。</span>
            <Button variant="ghost" size="sm" className="h-8" onClick={() => columnWidths.resetWidths()}>
              重置列宽
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="mb-4 flex flex-wrap items-start gap-2">
            <textarea
              className="min-h-9 w-full max-w-xl resize-y rounded-md border border-border bg-card px-2 py-1.5 text-sm"
              rows={Math.min(6, Math.max(1, keyword.split(/\n/).length))}
              placeholder="SKU，多个用换行、逗号或空格分隔"
              aria-label="SKU 查询"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  if (!confirmDiscardIfDirty()) return;
                  setAppliedKeyword(keyword.trim());
                  setPage(1);
                  if (skuFromUrl) clearSkuFilter();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              className="h-9"
              onClick={() => {
                if (!confirmDiscardIfDirty()) return;
                setAppliedKeyword(keyword.trim());
                setPage(1);
                if (skuFromUrl) clearSkuFilter();
              }}
            >
              查询
            </Button>
          </div>
          <div className="mb-3 flex flex-wrap items-end gap-2">
            <label className="w-52 shrink-0 space-y-1 text-sm">
              <span className="text-text-sub">项目组</span>
              <ProjectGroupSearchSelect
                source="scoped"
                value={projectGroups}
                onChange={(next) => {
                  if (!confirmDiscardIfDirty()) return;
                  setProjectGroups(next);
                  setPage(1);
                }}
                placeholder="当前权限内的项目组"
                className="w-full min-w-0"
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-text-sub">添加日期</span>
              <input
                type="date"
                className="block h-9 rounded-md border border-border bg-card px-2 text-sm"
                value={dateFrom}
                onChange={(event) => {
                  if (!confirmDiscardIfDirty()) return;
                  setDateFrom(event.target.value);
                  setPage(1);
                }}
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-text-sub">至</span>
              <input
                type="date"
                className="block h-9 rounded-md border border-border bg-card px-2 text-sm"
                value={dateTo}
                onChange={(event) => {
                  if (!confirmDiscardIfDirty()) return;
                  setDateTo(event.target.value);
                  setPage(1);
                }}
              />
            </label>
            <select
              className="h-9 rounded-md border border-border bg-card px-2 text-sm"
              value={queueFilter}
              onChange={(event) => {
                if (!confirmDiscardIfDirty()) return;
                setQueueFilter(event.target.value as QueueFilter);
                setPage(1);
              }}
            >
              <option value="all">全部建议</option>
              <option value="manual">仅看需复核</option>
            </select>
            <select
              className="h-9 rounded-md border border-border bg-card px-2 text-sm"
              value={sortMode}
              onChange={(event) => {
                if (!confirmDiscardIfDirty()) return;
                setSortMode(event.target.value as SortMode);
                setPage(1);
              }}
            >
              <option value="added_desc">按添加日期（最新优先）</option>
              <option value="urgency">按紧急度（建议下单日）</option>
            </select>
            <select
              className="h-9 rounded-md border border-border bg-card px-2 text-sm"
              value={fulfillmentRegion}
              onChange={(event) => {
                if (!confirmDiscardIfDirty()) return;
                setFulfillmentRegion(event.target.value);
                setPage(1);
              }}
            >
              <option value="">全部履约区域</option>
              {['US', 'CA', 'EU', 'UK', 'MX', 'BR', 'OTHER', 'UNMAPPED'].map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            <input
              className="h-9 w-36 rounded-md border border-border bg-card px-2 text-sm"
              placeholder="渠道，如 AMAZON"
              value={platform}
              onChange={(event) => {
                if (!confirmDiscardIfDirty()) return;
                setPlatform(event.target.value.trim().toUpperCase());
                setPage(1);
              }}
            />
          </div>

          {selectedArray.length > 0 ? (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
              <span className="font-medium text-text-main">已选 {selectedArray.length} 行</span>
              <select
                className="h-8 max-w-[220px] rounded-md border border-border bg-card px-2 text-xs"
                value={bulkWarehouse}
                onChange={(e) => setBulkWarehouse(e.target.value)}
              >
                <option value="">目的仓（不改）</option>
                {warehouses.map((wh) => (
                  <option key={wh.code} value={wh.code}>
                    {wh.zoneLabel ? `${wh.code}（${wh.zoneLabel}）` : wh.code}
                  </option>
                ))}
              </select>
              <input
                className="h-8 w-24 rounded-md border border-border bg-card px-2 text-xs"
                placeholder="运输方式"
                value={bulkShipMethod}
                onChange={(e) => setBulkShipMethod(e.target.value)}
              />
              <select
                className="h-8 rounded-md border border-border bg-card px-2 text-xs"
                value={bulkSampleSealed}
                onChange={(e) => setBulkSampleSealed(e.target.value)}
              >
                <option value="">封样（不改）</option>
                {YES_NO_OPTIONS.map((o) => (
                  <option key={o} value={o}>
                    封样：{o}
                  </option>
                ))}
              </select>
              <select
                className="h-8 rounded-md border border-border bg-card px-2 text-xs"
                value={bulkIsFree}
                onChange={(e) => setBulkIsFree(e.target.value)}
              >
                <option value="">免费（不改）</option>
                {YES_NO_OPTIONS.map((o) => (
                  <option key={o} value={o}>
                    免费：{o}
                  </option>
                ))}
              </select>
              <Button type="button" variant="outline" size="sm" className="h-8" onClick={applyBulkFill}>
                应用到已选
              </Button>
              <div className="ml-auto flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  disabled={exportXunjie.isPending}
                  onClick={() => exportXunjie.mutate(selectedArray)}
                >
                  导出所选
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 text-destructive hover:text-destructive"
                  disabled={batchDelete.isPending}
                  onClick={() => {
                    if (!window.confirm(`确定删除已选的 ${selectedArray.length} 条补货建议？`)) return;
                    batchDelete.mutate(selectedArray);
                  }}
                >
                  {batchDelete.isPending ? '删除中…' : '批量删除'}
                </Button>
              </div>
            </div>
          ) : null}

          <div
            className={`sticky top-0 z-20 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
              dirtyItems.length
                ? 'border-primary bg-primary/10 shadow-sm'
                : 'border-border bg-card'
            }`}
          >
            <span className="text-sm text-text-main">
              {dirtyItems.length
                ? `有 ${dirtyItems.length} 行已修改，尚未保存`
                : '修改表格后在这里保存'}
            </span>
            <Button
              size="sm"
              className="h-8"
              onClick={() => saveRows.mutate()}
              disabled={saveRows.isPending || !dirtyItems.length}
            >
              {saveRows.isPending
                ? '保存中…'
                : `批量保存${dirtyItems.length ? `（${dirtyItems.length}）` : ''}`}
            </Button>
          </div>

          <ReorderSuggestionsTable
            items={items}
            drafts={drafts}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onToggleSelectAll={toggleSelectAll}
            onDraftChange={(id, patch) =>
              setDrafts((prev) => ({
                ...prev,
                [id]: { ...(prev[id] ?? draftFromRow(items.find((row) => row.id === id)!)), ...patch },
              }))
            }
            onInspect={(row) => setInspectedRow(row)}
            onDelete={(id) => {
              if (!window.confirm('确定删除该条补货建议？删除后不可在列表中恢复。')) return;
              deleteRow.mutate(id);
            }}
            deletingId={deletingId}
            warehouses={warehouses}
            getWidth={columnWidths.getWidth}
            onResizeStart={columnWidths.onResizeStart}
            layoutKey={columnWidths.layoutKey}
          />
          <ListPagination
            page={page}
            pageSize={pageSize}
            total={data?.total ?? 0}
            onPageChange={(next) => {
              if (!confirmDiscardIfDirty()) return;
              setPage(next);
            }}
            onPageSizeChange={(next) => {
              if (!confirmDiscardIfDirty()) return;
              setPageSize(next);
              setPage(1);
            }}
          />
        </CardContent>
      </Card>

      <ReorderSuggestionDetailDrawer row={inspectedRow} onClose={() => setInspectedRow(null)} />
    </div>
  );
}
