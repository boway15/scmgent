import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ProductScopeSwitch } from '@/components/ProductScopeSwitch';
import { useProductScope } from '@/lib/product-scope';

type Row = Awaited<ReturnType<typeof api.getTransferSuggestions>>['items'][number];

function DraftRow({ row, onSaved }: { row: Row; onSaved: () => void }) {
  const [qty, setQty] = useState(String(row.qty));
  const [sourceWarehouse, setSourceWarehouse] = useState(row.sourceWarehouse ?? '');
  const [destWarehouse, setDestWarehouse] = useState(row.destWarehouse ?? '');
  const [shipMethod, setShipMethod] = useState(row.shipMethod || '海运');
  const [remark, setRemark] = useState(row.remark ?? '');
  const [hint, setHint] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api.updateTransferSuggestion(row.id, {
        qty: Number(qty) || 0,
        sourceWarehouse,
        destWarehouse,
        shipMethod,
        remark,
      }),
    onSuccess: () => {
      setHint('已保存');
      onSaved();
    },
    onError: (err) => {
      setHint(err instanceof Error ? err.message : '保存失败');
    },
  });

  return (
    <tr className="border-b border-border/60">
      <td className="px-2 py-1.5 font-mono text-sm">{row.skuCode}</td>
      <td className="px-2 py-1.5 text-xs text-text-sub">{row.fulfillmentRegion ?? '—'}</td>
      <td className="px-2 py-1.5 text-xs text-text-sub">{row.platform ?? '—'}</td>
      <td className="px-2 py-1.5">
        <Input className="h-8 w-20" value={qty} onChange={(e) => setQty(e.target.value)} inputMode="numeric" />
      </td>
      <td className="px-2 py-1.5">
        <Input className="h-8 w-36" value={sourceWarehouse} onChange={(e) => setSourceWarehouse(e.target.value)} placeholder="出库仓" />
      </td>
      <td className="px-2 py-1.5">
        <Input className="h-8 w-36" value={destWarehouse} onChange={(e) => setDestWarehouse(e.target.value)} placeholder="目的仓" />
      </td>
      <td className="px-2 py-1.5">
        <Input className="h-8 w-20" value={shipMethod} onChange={(e) => setShipMethod(e.target.value)} />
      </td>
      <td className="px-2 py-1.5">
        <Input className="h-8 w-48" value={remark} onChange={(e) => setRemark(e.target.value)} />
      </td>
      <td className="px-2 py-1.5">
        <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? '保存中' : '保存'}
        </Button>
        {hint ? <span className="ml-2 text-xs text-text-hint">{hint}</span> : null}
      </td>
    </tr>
  );
}

export function TransferSuggestionsPage() {
  const { productScope } = useProductScope();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState('');
  const [applied, setApplied] = useState('');
  const [exportHint, setExportHint] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const list = useQuery({
    queryKey: ['transfer-suggestions', page, pageSize, applied, productScope],
    queryFn: () =>
      api.getTransferSuggestions({
        page,
        pageSize,
        q: applied || undefined,
        productScope,
      }),
  });

  const exportFile = async () => {
    setExporting(true);
    setExportHint(null);
    try {
      await api.exportTransferSuggestionsXunjie({ q: applied || undefined, productScope });
      setExportHint('已导出，请交给调拨人员导入迅捷');
    } catch (err) {
      setExportHint(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const items = list.data?.items ?? [];

  return (
    <div className="space-y-4">
      <PageHeader title="调拨建议" description="只收库存概览里已经要发货的行，数量即建议发货件数。补上出库仓、目的仓后导出，由调拨人员导入迅捷 ERP。不写入调拨明细。" />
      <ProductScopeSwitch />
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <CardTitle>
            待处理
            {list.data ? (
              <span className="ml-2 text-sm font-normal text-text-sub">（{list.data.total.toLocaleString()} 条）</span>
            ) : null}
          </CardTitle>
          <Button type="button" size="sm" variant="outline" disabled={exporting || !items.length} onClick={() => void exportFile()}>
            {exporting ? '导出中…' : '导出迅捷'}
          </Button>
        </CardHeader>
        <CardContent>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Input
              className="h-9 max-w-xs"
              placeholder="SKU 编码 / 名称"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setApplied(keyword.trim());
                  setPage(1);
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setApplied(keyword.trim());
                setPage(1);
              }}
            >
              搜索
            </Button>
          </div>
          {exportHint ? <p className="mb-2 text-sm text-text-sub">{exportHint}</p> : null}
          <p className="mb-2 text-xs text-text-hint">
            导出列：SKU、数量、出库仓、目的仓、运输方式、备注。数量须大于 0，且出库仓、目的仓不能为空或相同。
          </p>
          <div className="overflow-auto rounded-md border border-border">
            <table className="w-full min-w-[960px] border-collapse text-sm">
              <thead className="bg-muted text-xs text-text-sub">
                <tr>
                  {['SKU', '区域', '平台', '数量', '出库仓', '目的仓', '运输方式', '备注', ''].map((label) => (
                    <th key={label || 'op'} className="px-2 py-1.5 text-left font-normal">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <DraftRow
                    key={`${row.id}-${row.generatedAt}`}
                    row={row}
                    onSaved={() => qc.invalidateQueries({ queryKey: ['transfer-suggestions'] })}
                  />
                ))}
                {!list.isLoading && !items.length ? (
                  <tr>
                    <td colSpan={9} className="p-4 text-center text-text-hint">
                      暂无调拨建议。可在库存概览点「加入调拨」。
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <ListPagination
            page={page}
            pageSize={pageSize}
            total={list.data?.total ?? 0}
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
