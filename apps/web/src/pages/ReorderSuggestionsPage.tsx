import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { DataFreshnessBanner } from '@/components/DataFreshnessBanner';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import {
  ReorderSuggestionsTable,
  draftFromRow,
  draftToXunjie,
  sameReorderDraft,
  type ReorderRowDraft,
} from '@/components/ReorderSuggestionsTable';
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
import { notifyExportOutcome } from '@/lib/api';

export function ReorderSuggestionsPage() {
  const columnWidths = useResizableColumnWidths({
    storageKey: 'scm.reorder-suggestions.column-widths-v6',
    loadWidths: loadReorderSuggestionsColumnWidths,
    saveWidths: saveReorderSuggestionsColumnWidths,
    defaultColumnWidth: defaultReorderSuggestionsColumnWidth,
    maxWidth: 360,
    legacyStorageKeys: [
      'scm.reorder-suggestions.column-widths-v1',
      'scm.reorder-suggestions.column-widths-v2',
    ],
    columnIds: [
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
  const [fulfillmentRegion, setFulfillmentRegion] = useState('');
  const [platform, setPlatform] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [drafts, setDrafts] = useState<Record<string, ReorderRowDraft>>({});
  const [saveHint, setSaveHint] = useState<string | null>(null);
  const [exportHint, setExportHint] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: [
      'reorder-suggestions',
      page,
      pageSize,
      appliedKeyword,
      productScope,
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
  }, [items]);

  const dirtyItems = items.filter((row) => {
    const draft = drafts[row.id];
    return draft != null && !sameReorderDraft(draft, draftFromRow(row));
  });

  const runForecast = useMutation({
    mutationFn: api.runReplenishmentForecast,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reorder-suggestions'] });
      qc.invalidateQueries({ queryKey: ['safety-stock'] });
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

  const exportXunjie = useMutation({
    mutationFn: () =>
      api.exportReorderSuggestionsXunjie({
        q: appliedKeyword || undefined,
        productScope,
        fulfillmentRegion: fulfillmentRegion || undefined,
        platform: platform || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        projectGroups: projectGroups.length ? projectGroups : undefined,
      }),
    onSuccess: (result) => {
      notifyExportOutcome(result);
      setExportHint('已导出迅捷导入表');
    },
    onError: (err) => {
      setExportHint(err instanceof Error ? err.message : '导出失败');
    },
  });

  const clearSkuFilter = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('sku');
    setSearchParams(next, { replace: true });
  };

  if (isLoading && !data) return <p className="text-text-sub">加载中...</p>;

  return (
    <div className="space-y-6">
      <PageHeader title="补货建议">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => exportXunjie.mutate()}
            disabled={exportXunjie.isPending || !items.length}
          >
            {exportXunjie.isPending ? '导出中…' : '导出迅捷'}
          </Button>
          <Button variant="outline" onClick={() => runForecast.mutate()} disabled={runForecast.isPending}>
            {runForecast.isPending ? '预测计算中...' : '运行补货预测'}
          </Button>
          <Button onClick={() => saveRows.mutate()} disabled={saveRows.isPending || !dirtyItems.length}>
            {saveRows.isPending ? '保存中…' : `批量保存${dirtyItems.length ? `（${dirtyItems.length}）` : ''}`}
          </Button>
        </div>
      </PageHeader>
      <DataFreshnessBanner />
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

      <Card className="border-primary/20 bg-primary/5">
        <CardContent className="pt-6 text-sm text-text-sub">
          <p>
            <strong className="text-text-main">补货预测</strong>
            ：按履约区域 × 渠道计算覆盖与健康灯。区域内仓库供给先汇总，再按预测（无预测则历史）渠道占比分摊；未映射仓库落入
            UNMAPPED，仍会出建议。
          </p>
          <p className="mt-1">
            <strong className="text-text-main">补货建议</strong>
            ：按迅捷备货表直接在格子里修改，改完点批量保存。添加日期是写入当天，不能改，可按它筛选。只显示当前账号项目组权限内的
            SKU。正式下单在迅捷 ERP。
          </p>
          <p className="mt-1 text-text-hint">
            导出列：备货SKU、亚马逊备货数量*、各平台列、目的仓、运输方式、合同期望交付日期、是否封样、是否免费、备注。亚马逊备货数量须大于
            0；合同期望交付日期默认「添加日 + SKU 工厂交货周期」，展示 yyyy/MM/DD；是否封样与是否免费默认「是」。运输方式默认海运。
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>待行动建议</CardTitle>
          <div className="flex flex-wrap items-center gap-2 text-sm text-text-sub">
            <span>在表格里改完后点右上角批量保存。备货 SKU 和添加日期冻结，添加日期不能改。</span>
            <Button variant="ghost" size="sm" className="h-8" onClick={() => columnWidths.resetWidths()}>
              重置列宽
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <ListSearchBar
            keyword={keyword}
            onKeywordChange={setKeyword}
            onSearch={() => {
              setAppliedKeyword(keyword.trim());
              setPage(1);
              if (skuFromUrl) clearSkuFilter();
            }}
            placeholder="SKU / 商家 / 网络"
          />
          <div className="mb-3 flex flex-wrap items-end gap-2">
            <label className="w-52 shrink-0 space-y-1 text-sm">
              <span className="text-text-sub">项目组</span>
              <ProjectGroupSearchSelect
                source="scoped"
                value={projectGroups}
                onChange={(next) => {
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
                  setDateTo(event.target.value);
                  setPage(1);
                }}
              />
            </label>
            <select
              className="h-9 rounded-md border border-border bg-card px-2 text-sm"
              value={fulfillmentRegion}
              onChange={(event) => {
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
              className="h-9 rounded-md border border-border bg-card px-2 text-sm"
              placeholder="渠道，如 AMAZON"
              value={platform}
              onChange={(event) => {
                setPlatform(event.target.value.trim().toUpperCase());
                setPage(1);
              }}
            />
          </div>
          <ReorderSuggestionsTable
            items={items}
            drafts={drafts}
            onDraftChange={(id, patch) =>
              setDrafts((prev) => ({
                ...prev,
                [id]: { ...(prev[id] ?? draftFromRow(items.find((row) => row.id === id)!)), ...patch },
              }))
            }
            onDelete={(id) => {
              if (!window.confirm('确定删除该条补货建议？删除后不可在列表中恢复。')) return;
              deleteRow.mutate(id);
            }}
            deletingId={deletingId}
            getWidth={columnWidths.getWidth}
            onResizeStart={columnWidths.onResizeStart}
            layoutKey={columnWidths.layoutKey}
          />
          <ListPagination
            page={page}
            pageSize={pageSize}
            total={data?.total ?? 0}
            onPageChange={setPage}
            onPageSizeChange={(next) => {
              setPageSize(next);
              setPage(1);
            }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
