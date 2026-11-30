import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

const DEFAULT_FACTORY_LEAD_DAYS = 50;

export function LeadTimeProfilesPage() {
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [editingDays, setEditingDays] = useState<Record<string, number>>({});
  const [error, setError] = useState('');

  const merchants = useQuery({
    queryKey: ['factory-lead', appliedKeyword, page, pageSize],
    queryFn: () =>
      api.getMerchantsMaster({
        q: appliedKeyword || undefined,
        page,
        pageSize,
        onProduct: true,
      }),
  });

  const save = useMutation({
    mutationFn: ({ id, days }: { id: string; days: number }) =>
      api.updateFactoryLeadDays(id, days),
    onSuccess: (_row, variables) => {
      setError('');
      setEditingDays((current) => {
        const next = { ...current };
        delete next[variables.id];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ['factory-lead'] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : '保存失败'),
  });

  const items = merchants.data?.items ?? [];
  const total = merchants.data?.total ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader title="工厂交期" />
      <Card>
        <CardHeader>
          <CardTitle>工厂要生产几天</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-text-sub">
            按商品上的供应商编码和简称配置，一家工厂一行。海运、清关、入仓跟目的仓走，不在这里配。没改过的按{' '}
            {DEFAULT_FACTORY_LEAD_DAYS} 天。默认供应商上如果另写了交期，规划用供应商的。
          </p>
          <ListSearchBar
            keyword={keyword}
            onKeywordChange={setKeyword}
            onSearch={() => {
              setAppliedKeyword(keyword.trim());
              setPage(1);
            }}
            placeholder="编码 / 简称"
          />
          {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
          {merchants.isLoading ? (
            <p className="text-sm text-text-sub">加载中...</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-text-sub">
                    <th className="p-2 font-normal">供应商编码</th>
                    <th className="p-2 font-normal">简称</th>
                    <th className="p-2 font-normal">工厂交期（天）</th>
                    <th className="p-2 font-normal">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((merchant) => {
                    const days = editingDays[merchant.id] ?? merchant.productionLeadDays ?? DEFAULT_FACTORY_LEAD_DAYS;
                    const invalid = !Number.isInteger(days) || days < 1 || days > 365;
                    return (
                      <tr key={merchant.id} className="border-b border-border/60">
                        <td className="p-2 font-mono text-text-sub">{merchant.code}</td>
                        <td className="p-2 font-mono text-primary">
                          {merchant.name}
                          {!merchant.isActive && <span className="ml-2 text-text-hint">停用</span>}
                        </td>
                        <td className="p-2">
                          <Input
                            type="number"
                            min={1}
                            max={365}
                            className="h-8 w-24"
                            value={days}
                            onChange={(event) =>
                              setEditingDays({
                                ...editingDays,
                                [merchant.id]: Number(event.target.value),
                              })
                            }
                          />
                        </td>
                        <td className="p-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={save.isPending || invalid}
                            onClick={() => save.mutate({ id: merchant.id, days })}
                          >
                            保存
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                  {!items.length && (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-text-hint">
                        商品上还没有供应商简称。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          {!merchants.isLoading && (
            <ListPagination
              page={page}
              pageSize={pageSize}
              total={total}
              onPageChange={setPage}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
