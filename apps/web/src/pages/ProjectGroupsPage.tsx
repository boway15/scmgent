import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ProjectGroupDetailDrawer,
  type ProjectGroupDetailTarget,
} from '@/components/ProjectGroupDetailDrawer';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

export function ProjectGroupsPage() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [newName, setNewName] = useState('');
  const [drawerGroup, setDrawerGroup] = useState<ProjectGroupDetailTarget | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const groupsQuery = useQuery({
    queryKey: ['logical-project-groups', 'active', page, pageSize, appliedKeyword],
    queryFn: () =>
      api.getLogicalProjectGroups({
        status: 'active',
        q: appliedKeyword || undefined,
        page,
        pageSize,
      }),
  });

  const unmappedQuery = useQuery({
    queryKey: ['project-group-unmapped'],
    queryFn: () => api.getUnmappedProjectGroupSourceKeys(),
  });

  const groups = groupsQuery.data?.items ?? [];
  const total = groupsQuery.data?.total ?? 0;
  const unmappedCount = unmappedQuery.data?.items?.length ?? 0;

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['logical-project-groups'] });
    qc.invalidateQueries({ queryKey: ['project-group-unmapped'] });
    qc.invalidateQueries({ queryKey: ['project-group-source-maps'] });
    qc.invalidateQueries({ queryKey: ['project-group-category-options'] });
    qc.invalidateQueries({ queryKey: ['user-project-groups'] });
  };

  const openDrawer = (g: ProjectGroupDetailTarget) => {
    setDrawerGroup(g);
    setDrawerOpen(true);
    setError(null);
    setMessage(null);
  };

  const runSearch = () => {
    setAppliedKeyword(keyword.trim());
    setPage(1);
  };

  const createMut = useMutation({
    mutationFn: () => api.createLogicalProjectGroup({ name: newName }),
    onSuccess: (res) => {
      setNewName('');
      setError(null);
      setMessage(`已创建「${res.item.name}」，编号 ${res.item.code}`);
      setPage(1);
      invalidateAll();
      openDrawer({
        id: res.item.id,
        code: res.item.code,
        name: res.item.name,
        sourceKeyCount: 0,
      });
    },
    onError: (err: Error) => setError(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => api.deleteLogicalProjectGroup(id),
    onSuccess: (res, id) => {
      setMessage(`已删除项目组，${res.releasedCategories} 个类目回到未分配`);
      setError(null);
      if (drawerGroup?.id === id) {
        setDrawerOpen(false);
        setDrawerGroup(null);
      }
      invalidateAll();
    },
    onError: (err: Error) => setError(err.message),
  });

  const refreshUnmappedMut = useMutation({
    mutationFn: () => api.syncProjectGroupIdentityMaps(),
    onSuccess: (res) => {
      setMessage(
        `自动关联 ${res.createdMaps} 条；仍未识别 ${res.unmatchedCount ?? res.unmappedCount ?? 0} 条（需人工）`,
      );
      invalidateAll();
    },
    onError: (err: Error) => setError(err.message),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="项目组"
        description="编号由系统自 100 起自动生成。在详情中管理类目关联；删除后类目回到未分配。"
      />

      {(error || message) && (
        <p className={`text-sm ${error ? 'text-red-600' : 'text-text-main'}`}>{error ?? message}</p>
      )}

      <Card className="shadow-card">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>项目组列表</CardTitle>
          <div className="flex flex-wrap items-center gap-2 text-sm text-text-sub">
            <span>未分配类目 {unmappedCount}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => refreshUnmappedMut.mutate()}
              disabled={refreshUnmappedMut.isPending}
            >
              自动关联未分配
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <ListSearchBar
            keyword={keyword}
            onKeywordChange={setKeyword}
            onSearch={runSearch}
            placeholder="编号 / 名称"
          >
            <Input
              className="h-9 w-56"
              placeholder="新建：项目名称"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newName.trim()) createMut.mutate();
              }}
            />
            <Button
              size="sm"
              onClick={() => createMut.mutate()}
              disabled={!newName.trim() || createMut.isPending}
            >
              新建项目组
            </Button>
          </ListSearchBar>

          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-text-sub">
                <th className="p-2 font-normal">项目编号</th>
                <th className="p-2 font-normal">项目名称</th>
                <th className="p-2 font-normal">管理类目数量</th>
                <th className="p-2 font-normal">操作</th>
              </tr>
            </thead>
            <tbody>
              {groupsQuery.isLoading && (
                <tr>
                  <td colSpan={4} className="p-4 text-center text-text-hint">
                    加载中…
                  </td>
                </tr>
              )}
              {!groupsQuery.isLoading &&
                groups.map((g) => (
                  <tr key={g.id} className="border-b border-border/60">
                    <td className="p-2 font-mono text-xs text-text-sub">{g.code}</td>
                    <td className="p-2 text-text-main">{g.name}</td>
                    <td className="p-2 font-numeric tabular-nums text-text-main">
                      {g.sourceKeyCount}
                    </td>
                    <td className="p-2">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            openDrawer({
                              id: g.id,
                              code: g.code,
                              name: g.name,
                              sourceKeyCount: g.sourceKeyCount,
                            })
                          }
                        >
                          查看详情
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-red-300 text-red-700 hover:bg-red-50"
                          disabled={deleteMut.isPending}
                          onClick={() => {
                            if (
                              !window.confirm(
                                `确认删除「${g.name}」（${g.code}）？其 ${g.sourceKeyCount} 个类目将变为未分配。`,
                              )
                            ) {
                              return;
                            }
                            deleteMut.mutate(g.id);
                          }}
                        >
                          删除项目
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              {!groupsQuery.isLoading && !groups.length && (
                <tr>
                  <td colSpan={4} className="p-4 text-center text-text-hint">
                    暂无项目组
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <ListPagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </CardContent>
      </Card>

      <ProjectGroupDetailDrawer
        open={drawerOpen}
        group={drawerGroup}
        onClose={() => {
          setDrawerOpen(false);
          setDrawerGroup(null);
        }}
        onSaved={invalidateAll}
      />
    </div>
  );
}
