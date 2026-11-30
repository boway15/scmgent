import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { ChecklistSearchSelect } from '@/components/ChecklistSearchSelect';

function formatProjectGroupLabel(code: string, name: string): string {
  return `${code} ${name}`;
}

type ProjectGroupSearchSelectProps = {
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  className?: string;
  /** forecast=SKU 中间段搜索；scoped=当前用户可见逻辑组 */
  source?: 'forecast' | 'scoped';
};

export function ProjectGroupSearchSelect({
  value,
  onChange,
  placeholder = '搜索项目组…',
  className,
  source = 'forecast',
}: ProjectGroupSearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [scopedLabelByValue, setScopedLabelByValue] = useState<Record<string, string>>({});

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const forecastQuery = useQuery({
    queryKey: ['sku-project-groups-search', debouncedSearch, open],
    queryFn: () => api.getSalesForecastProjectGroups(debouncedSearch || undefined, 50),
    enabled: open && source === 'forecast',
    staleTime: 30_000,
  });

  const scopedQuery = useQuery({
    queryKey: ['me-project-groups-search', debouncedSearch, open],
    queryFn: () => api.getMyProjectGroups(debouncedSearch || undefined),
    enabled: open && source === 'scoped',
    staleTime: 30_000,
  });

  useEffect(() => {
    if (source !== 'scoped') return;
    const items = scopedQuery.data?.items;
    if (!items?.length) return;
    setScopedLabelByValue((prev) => {
      const next = { ...prev };
      for (const item of items) {
        next[item.code] = formatProjectGroupLabel(item.code, item.name);
      }
      return next;
    });
  }, [scopedQuery.data?.items, source]);

  const options = useMemo(() => {
    if (source === 'scoped') {
      return (scopedQuery.data?.items ?? []).map((item) => item.code);
    }
    return forecastQuery.data ?? [];
  }, [forecastQuery.data, scopedQuery.data?.items, source]);

  const isFetching = source === 'scoped' ? scopedQuery.isFetching : forecastQuery.isFetching;

  return (
    <ChecklistSearchSelect
      value={value}
      onChange={onChange}
      options={options}
      isFetching={isFetching}
      search={search}
      onSearchChange={setSearch}
      open={open}
      onOpenChange={setOpen}
      placeholder={placeholder}
      allLabel="全部项目组"
      clearAriaLabel="清除项目组"
      emptyHint="输入关键词搜索项目组"
      noMatchHint="无匹配项目组"
      className={className}
      selectedDisplay="summary"
      maxSelection={50}
      optionLabelByValue={source === 'scoped' ? scopedLabelByValue : undefined}
    />
  );
}