import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import { ProductScopeSwitch } from '@/components/ProductScopeSwitch';
import { useProductScope } from '@/lib/product-scope';
import { StickyDataTable, type StickyColumnDef } from '@/components/StickyDataTable';
import { useResizableColumnWidths } from '@/hooks/use-resizable-column-widths';
import {
  defaultSafetyStockColumnWidth,
  loadSafetyStockColumnWidths,
  saveSafetyStockColumnWidths,
} from '@/lib/safety-stock-column-widths';

const SAFETY_STOCK_COLUMNS: StickyColumnDef[] = [
  { id: 'skuCode', label: 'SKU' },
  { id: 'skuName', label: '名称', flexGrow: true },
  { id: 'warehouse', label: '仓区' },
  { id: 'safetyDays', label: '安全天数', align: 'right' },
  { id: 'note', label: '说明', flexGrow: true },
  { id: 'actions', label: '操作' },
];

const SAFETY_STOCK_FROZEN = ['skuCode'];
const DEFAULT_SAFETY_DAYS = 14;

function rowKey(skuId: string, warehouseCode: string) {
  return `${skuId}::${warehouseCode}`;
}

function warehouseLabel(code: string) {
  return code === 'ALL' ? '全部' : code;
}

type SafetyRow = {
  skuId: string;
  warehouseCode: string | null;
  safetyStockQty: number | null;
  safetyStockDays: number | null;
  safetyStockMethod: string | null;
  calcMethod: string | null;
};

function rowNote(item: SafetyRow): string {
  const lockedQty = item.calcMethod === 'manual' && (item.safetyStockQty ?? 0) > 0;
  if (lockedQty) return '当前按固定件数。保存后改为按天数，件数随销量自动算。';
  if (item.safetyStockMethod && item.safetyStockMethod !== 'coverage_days') {
    return '当前不是按天数。保存后改为按天数。';
  }
  if (item.safetyStockDays == null) return `未单独设置，按默认 ${DEFAULT_SAFETY_DAYS} 天。`;
  return '件数按日均销量 × 天数自动算，不用手填。';
}

export function SafetyStockPage() {
  const columnWidths = useResizableColumnWidths({
    storageKey: 'scm.safety-stock.column-widths-v3',
    loadWidths: loadSafetyStockColumnWidths,
    saveWidths: saveSafetyStockColumnWidths,
    defaultColumnWidth: defaultSafetyStockColumnWidth,
    maxWidth: 360,
    legacyStorageKeys: [
      'scm.safety-stock.column-widths-v1',
      'scm.safety-stock.column-widths-v2',
    ],
    columnIds: SAFETY_STOCK_COLUMNS.map((c) => c.id),
  });
  const { productScope } = useProductScope();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [editingDays, setEditingDays] = useState<Record<string, number>>({});

  const { data, isLoading } = useQuery({
    queryKey: ['safety-stock', page, pageSize, appliedKeyword, productScope],
    queryFn: () =>
      api.getSafetyStock({ page, pageSize, q: appliedKeyword || undefined, productScope }),
  });
  const items = data?.items ?? [];

  const save = useMutation({
    mutationFn: ({
      skuId,
      warehouseCode,
      safetyStockDays,
      current,
    }: {
      skuId: string;
      warehouseCode: string;
      safetyStockDays: number;
      current: { safetyStockQty: number | null; reorderPoint: number | null; reorderQty: number | null };
    }) =>
      api.updateSafetyStock(
        skuId,
        {
          safetyStockQty: current.safetyStockQty ?? 0,
          reorderPoint: current.reorderPoint ?? 0,
          reorderQty: current.reorderQty ?? 0,
          safetyStockDays,
          safetyStockMethod: 'coverage_days',
          serviceLevel: null,
          calcMethod: 'eoq',
        },
        warehouseCode,
      ),
    onSuccess: (_result, variables) => {
      setEditingDays((current) => {
        const next = { ...current };
        delete next[rowKey(variables.skuId, variables.warehouseCode)];
        return next;
      });
      void qc.invalidateQueries({ queryKey: ['safety-stock'] });
    },
  });

  if (isLoading) return <p className="text-text-sub">加载中...</p>;

  return (
    <div className="space-y-6">
      <PageHeader title="安全库存" />
      <ProductScopeSwitch />
      <Card>
        <CardHeader>
          <CardTitle>多留几天货</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-text-sub">
            安全库存是交期之外再多留的天数，用来挡住销量波动。默认 {DEFAULT_SAFETY_DAYS}{' '}
            天，不用每个 SKU 都改。这里只填天数，件数按日均销量自动算。仓区为「全部」时，不区分仓区。
          </p>
          <ListSearchBar
            keyword={keyword}
            onKeywordChange={setKeyword}
            onSearch={() => {
              setAppliedKeyword(keyword.trim());
              setPage(1);
            }}
            placeholder="SKU 编码 / 名称"
          />
          <StickyDataTable
            columns={SAFETY_STOCK_COLUMNS}
            items={items}
            rowKey={(item) => rowKey(item.skuId, item.warehouseCode ?? 'ALL')}
            frozenColumnIds={SAFETY_STOCK_FROZEN}
            getWidth={columnWidths.getWidth}
            onResizeStart={columnWidths.onResizeStart}
            layoutKey={columnWidths.layoutKey}
            emptyLabel="还没有单独设置。不设置也可以，规划按默认 14 天。"
            renderCell={(item, columnId) => {
              const wh = item.warehouseCode ?? 'ALL';
              const key = rowKey(item.skuId, wh);
              const days = editingDays[key] ?? item.safetyStockDays ?? DEFAULT_SAFETY_DAYS;

              switch (columnId) {
                case 'skuCode':
                  return <span className="font-mono text-primary">{item.skuCode}</span>;
                case 'skuName':
                  return <span className="text-text-sub">{item.skuName}</span>;
                case 'warehouse':
                  return (
                    <span className="font-mono text-text-sub" title={wh === 'ALL' ? '不区分仓区' : wh}>
                      {warehouseLabel(wh)}
                    </span>
                  );
                case 'safetyDays':
                  return (
                    <Input
                      type="number"
                      min={0}
                      max={180}
                      className="h-8 w-20"
                      value={days}
                      onChange={(e) =>
                        setEditingDays({
                          ...editingDays,
                          [key]: Number(e.target.value),
                        })
                      }
                    />
                  );
                case 'note':
                  return <span className="text-text-sub">{rowNote(item)}</span>;
                case 'actions':
                  return (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={save.isPending || !Number.isFinite(days) || days < 0 || days > 180}
                      onClick={() =>
                        save.mutate({
                          skuId: item.skuId,
                          warehouseCode: wh,
                          safetyStockDays: Math.round(days),
                          current: item,
                        })
                      }
                    >
                      保存
                    </Button>
                  );
                default:
                  return null;
              }
            }}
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
