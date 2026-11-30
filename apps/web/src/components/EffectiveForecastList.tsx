import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ProductScopeSwitch } from '@/components/ProductScopeSwitch';
import { ProjectGroupSearchSelect } from '@/components/ProjectGroupSearchSelect';
import { SegmentedControl } from '@/components/SegmentedControl';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { formatForecastDateTime } from '@/lib/forecast-version-utils';
import type { ProductScope } from '@/lib/product-scope';

type Grain = 'network' | 'leaf';

const GRAIN_OPTIONS = [
  { id: 'network' as const, label: '全网' },
  { id: 'leaf' as const, label: '区域×平台' },
];

const FILTER_SELECT_CLASS = 'h-9 rounded-md border border-border bg-card px-2 text-sm';

function formatDaily(value: number | null): string {
  if (value == null) return '—';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function EffectiveForecastList() {
  const [grain, setGrain] = useState<Grain>('network');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [versionNo, setVersionNo] = useState('');
  const [appliedVersionNo, setAppliedVersionNo] = useState('');
  const [region, setRegion] = useState('');
  const [platform, setPlatform] = useState('');
  const [projectGroups, setProjectGroups] = useState<string[]>([]);
  const [productScope, setProductScope] = useState<ProductScope>('goods');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [exporting, setExporting] = useState(false);

  const optionsQuery = useQuery({
    queryKey: ['effective-forecast-options', projectGroups, productScope],
    queryFn: () => api.getEffectiveForecastOptions({ projectGroups, productScope }),
    enabled: grain === 'leaf',
  });

  const query = useQuery({
    queryKey: [
      'effective-forecasts',
      grain,
      appliedKeyword,
      appliedVersionNo,
      region,
      platform,
      projectGroups,
      productScope,
      page,
      pageSize,
    ],
    queryFn: () =>
      api.getEffectiveForecasts({
        grain,
        q: appliedKeyword || undefined,
        versionNo: appliedVersionNo || undefined,
        region: grain === 'leaf' ? region || undefined : undefined,
        platform: grain === 'leaf' ? platform || undefined : undefined,
        projectGroups,
        productScope,
        page,
        pageSize,
      }),
  });

  const applySearch = () => {
    setAppliedKeyword(keyword.trim());
    setAppliedVersionNo(versionNo.trim());
    setPage(1);
  };

  const exportCsv = async () => {
    const nextKeyword = keyword.trim();
    const nextVersionNo = versionNo.trim();
    setAppliedKeyword(nextKeyword);
    setAppliedVersionNo(nextVersionNo);
    setPage(1);
    setExporting(true);
    try {
      await api.exportEffectiveForecasts({
        grain,
        q: nextKeyword || undefined,
        versionNo: nextVersionNo || undefined,
        region: grain === 'leaf' ? region || undefined : undefined,
        platform: grain === 'leaf' ? platform || undefined : undefined,
        projectGroups,
        productScope,
      });
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const data = query.data;
  const leaf = grain === 'leaf';
  const regions = optionsQuery.data?.regions ?? [];
  const platforms = optionsQuery.data?.platforms ?? [];

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <p className="text-sm leading-6 text-text-sub">
          只读。全网是库存概览「预计可售天数」使用的已发布曲线；区域×平台是同一版本拆开的叶子。同一 SKU
          取最近一次发布。当期日均是业务日所在月，期后日均是曲线结束后继续扣库存用的最近 3 个有销量月份均值。
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl
            label="视图"
            aria-label="生效预测视图"
            value={grain}
            options={GRAIN_OPTIONS}
            onChange={(next) => {
              setGrain(next);
              setPage(1);
            }}
          />
          <ProductScopeSwitch productScope={productScope} onProductScopeChange={(next) => {
            setProductScope(next);
            setPage(1);
          }} />
        </div>
        <ListSearchBar
          keyword={keyword}
          onKeywordChange={setKeyword}
          onSearch={applySearch}
          placeholder="SKU 编码或名称"
        >
          <Input
            className="h-9 w-52"
            placeholder="版本号"
            aria-label="版本号"
            value={versionNo}
            onChange={(event) => setVersionNo(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') applySearch();
            }}
          />
          <ProjectGroupSearchSelect
            source="scoped"
            value={projectGroups}
            onChange={(next) => {
              setProjectGroups(next);
              setPage(1);
            }}
            placeholder="项目组"
            className="w-56"
          />
          {leaf ? (
            <>
              <select
                className={`${FILTER_SELECT_CLASS} w-32`}
                aria-label="销售区域"
                value={region}
                onChange={(event) => {
                  setRegion(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">全部区域</option>
                {region && !regions.includes(region) ? <option value={region}>{region}</option> : null}
                {regions.map((code) => (
                  <option key={code} value={code}>{code}</option>
                ))}
              </select>
              <select
                className={`${FILTER_SELECT_CLASS} w-40`}
                aria-label="销售平台"
                value={platform}
                onChange={(event) => {
                  setPlatform(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">全部平台</option>
                {platform && !platforms.some((item) => item.code === platform) ? (
                  <option value={platform}>{platform}</option>
                ) : null}
                {platforms.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.name && item.name !== item.code ? `${item.name}（${item.code}）` : item.code}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <Button type="button" variant="outline" size="sm" disabled={exporting} onClick={() => void exportCsv()}>
            {exporting ? '导出中…' : '导出'}
          </Button>
        </ListSearchBar>

        {query.isLoading ? <p className="text-sm text-text-sub">加载中…</p> : null}
        {query.isError ? <p className="text-sm text-destructive">生效预测加载失败，请稍后重试。</p> : null}

        {data ? (
          <>
            <p className="text-sm text-text-hint">业务日 {data.businessDate}，按 SKU 分页。导出按当前筛选进入下载中心。</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] border-collapse text-sm">
                <thead>
                  <tr className="border-b text-left text-text-sub">
                    <th className="px-2 py-2 font-medium">SKU</th>
                    <th className="px-2 py-2 font-medium">名称</th>
                    {leaf ? <th className="px-2 py-2 font-medium">区域</th> : null}
                    {leaf ? <th className="px-2 py-2 font-medium">平台</th> : null}
                    <th className="px-2 py-2 font-medium">版本</th>
                    <th className="px-2 py-2 font-medium">发布时间</th>
                    <th className="px-2 py-2 text-right font-medium">当期日均</th>
                    {data.months.map((month) => (
                      <th key={month} className="px-2 py-2 text-right font-medium">{month}</th>
                    ))}
                    <th className="px-2 py-2 text-right font-medium">期后日均</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.length === 0 ? (
                    <tr>
                      <td
                        className="px-2 py-6 text-text-hint"
                        colSpan={leaf ? data.months.length + 8 : data.months.length + 6}
                      >
                        没有符合条件的已发布销售预测。
                      </td>
                    </tr>
                  ) : (
                    data.items.map((row) => (
                      <tr key={`${row.skuId}-${row.salesRegion ?? ''}-${row.platform ?? ''}`} className="border-b">
                        <td className="px-2 py-2 font-medium">{row.skuCode}</td>
                        <td className="max-w-[180px] truncate px-2 py-2" title={row.skuName ?? undefined}>
                          {row.skuName || '—'}
                        </td>
                        {leaf ? <td className="px-2 py-2">{row.salesRegion || '—'}</td> : null}
                        {leaf ? <td className="px-2 py-2">{row.platform || '—'}</td> : null}
                        <td className="px-2 py-2">
                          {row.versionId && row.versionNo ? (
                            <Link className="text-primary hover:underline" to={`/data/forecast/${row.versionId}`}>
                              {row.versionNo}
                            </Link>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2">{formatForecastDateTime(row.publishedAt)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{formatDaily(row.currentDaily)}</td>
                        {row.values.map((value, index) => (
                          <td key={`${row.skuId}-${data.months[index]}`} className="px-2 py-2 text-right tabular-nums">
                            {formatDaily(value)}
                          </td>
                        ))}
                        <td className="px-2 py-2 text-right tabular-nums">{formatDaily(row.tailDaily)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {data.total > 0 ? (
              <ListPagination
                page={page}
                pageSize={pageSize}
                total={data.total}
                totalUnit="个 SKU"
                onPageChange={setPage}
                onPageSizeChange={(next) => {
                  setPageSize(next);
                  setPage(1);
                }}
              />
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
