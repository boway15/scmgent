import type { ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { cn } from '@/lib/utils';

export type PageTab = {
  id: string;
  label: string;
  render: () => ReactNode;
  /** 可选视觉分组标签；相邻同组只显示一次弱化分隔 */
  group?: string;
};

/** 合并菜单的页签容器：?tab= 选中页签，第一个为默认页签（不写入 URL）。 */
export function TabbedPage({ tabs }: { tabs: PageTab[] }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('tab');
  const active = tabs.find((t) => t.id === requested) ?? tabs[0]!;

  const selectTab = (id: string) => {
    if (id === active.id) return;
    const next = new URLSearchParams(searchParams);
    if (id === tabs[0]!.id) next.delete('tab');
    else next.set('tab', id);
    setSearchParams(next, { replace: false });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-1 border-b border-border" role="tablist">
        {tabs.map((tab, index) => {
          const selected = tab.id === active.id;
          const prevGroup = index > 0 ? tabs[index - 1]?.group : undefined;
          const showGroupLabel = Boolean(tab.group && tab.group !== prevGroup);
          return (
            <div key={tab.id} className="flex items-end gap-1">
              {showGroupLabel ? (
                <>
                  {index > 0 ? <span className="mx-1 mb-2 h-4 w-px bg-border" aria-hidden /> : null}
                  <span className="mb-2 px-1 text-[10px] font-medium uppercase tracking-wider text-text-hint">
                    {tab.group}
                  </span>
                </>
              ) : null}
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                className={cn(
                  '-mb-px border-b-2 px-3 py-2 text-sm transition-colors',
                  selected
                    ? 'border-primary font-medium text-primary'
                    : 'border-transparent text-text-sub hover:text-text-main',
                )}
                onClick={() => selectTab(tab.id)}
              >
                {tab.label}
              </button>
            </div>
          );
        })}
      </div>
      <div key={active.id}>{active.render()}</div>
    </div>
  );
}

/** 旧菜单路径 → 合并页对应页签，保留原有查询参数。 */
export function LegacyTabRedirect({ to, tab }: { to: string; tab?: string }) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  if (tab) params.set('tab', tab);
  const query = params.toString();
  return <Navigate to={`${to}${query ? `?${query}` : ''}`} replace />;
}
