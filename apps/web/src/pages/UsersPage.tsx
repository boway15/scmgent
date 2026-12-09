import { Fragment, useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/PageHeader';
import { ListPagination } from '@/components/ListPagination';
import { ListSearchBar } from '@/components/ListSearchBar';
import { ChecklistSearchSelect } from '@/components/ChecklistSearchSelect';

function formatProjectGroupLabel(code: string, name: string): string {
  return `${code} ${name}`;
}

export function UsersPage() {
  const qc = useQueryClient();
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [scopeUserId, setScopeUserId] = useState<string | null>(null);
  const [scopeDraft, setScopeDraft] = useState<string[]>([]);
  const [scopeMode, setScopeMode] = useState<'unset' | 'all' | 'restricted'>('unset');
  const [scopeSearch, setScopeSearch] = useState('');
  const [scopeOpen, setScopeOpen] = useState(false);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [scopeLabelMap, setScopeLabelMap] = useState<Record<string, string>>({});
  const [nameUserId, setNameUserId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['users', page, pageSize, appliedKeyword],
    queryFn: () => api.getUsers({ page, pageSize, q: appliedKeyword || undefined }),
  });
  const users = data?.items ?? [];
  const { data: roles = [] } = useQuery({ queryKey: ['roles'], queryFn: api.getRoles });

  const scopeQuery = useQuery({
    queryKey: ['user-data-scopes', scopeUserId],
    queryFn: () => api.getUserDataScopes(scopeUserId!),
    enabled: Boolean(scopeUserId),
  });

  const projectGroupOptionsQuery = useQuery({
    queryKey: ['user-project-groups', scopeSearch],
    queryFn: () => api.searchUserProjectGroups(scopeSearch || undefined),
    enabled: Boolean(scopeUserId),
  });

  useEffect(() => {
    if (!scopeQuery.data) return;
    setScopeDraft(scopeQuery.data.projectGroups);
    setScopeMode(scopeQuery.data.mode);
    setScopeError(null);
  }, [scopeQuery.data]);

  useEffect(() => {
    const opts = projectGroupOptionsQuery.data?.options;
    if (!opts?.length) return;
    setScopeLabelMap((prev) => {
      const next = { ...prev };
      for (const o of opts) {
        next[o.code] = formatProjectGroupLabel(o.code, o.name);
      }
      return next;
    });
  }, [projectGroupOptionsQuery.data?.options]);

  // 打开面板时查询往往已经缓存，effect 不会再跑。这里用当次结果直接补上名称。
  const scopeOptionLabels = useMemo(() => {
    const next = { ...scopeLabelMap };
    for (const option of projectGroupOptionsQuery.data?.options ?? []) {
      next[option.code] = formatProjectGroupLabel(option.code, option.name);
    }
    return next;
  }, [scopeLabelMap, projectGroupOptionsQuery.data]);

  const updateUser = useMutation({
    mutationFn: ({ id, roleId, isActive }: { id: string; roleId?: string; isActive?: boolean }) =>
      api.updateUser(id, { roleId, isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });

  const saveName = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.updateUser(id, { name }),
    onSuccess: () => {
      setNameUserId(null);
      setNameDraft('');
      setNameError(null);
      qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err: Error) => {
      setNameError(err.message);
    },
  });

  const resetPassword = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) => api.resetUserPassword(id, password),
    onSuccess: () => {
      setResetUserId(null);
      setNewPassword('');
      setResetError(null);
    },
    onError: (err: Error) => {
      setResetError(err.message);
    },
  });

  const saveScope = useMutation({
    mutationFn: ({
      id,
      mode,
      projectGroups,
    }: {
      id: string;
      mode: 'unset' | 'all' | 'restricted';
      projectGroups?: string[];
    }) => api.updateUserDataScopes(id, { mode, projectGroups }),
    onSuccess: () => {
      setScopeError(null);
      qc.invalidateQueries({ queryKey: ['user-data-scopes', scopeUserId] });
      setScopeUserId(null);
      setScopeOpen(false);
    },
    onError: (err: Error) => {
      setScopeError(err.message);
    },
  });

  const handleResetSubmit = (userId: string) => {
    setResetError(null);
    if (newPassword.length < 8) {
      setResetError('密码至少 8 位');
      return;
    }
    resetPassword.mutate({ id: userId, password: newPassword });
  };

  const openNameEditor = (user: (typeof users)[number]) => {
    setScopeUserId(null);
    setResetUserId(null);
    setResetError(null);
    setNewPassword('');
    if (nameUserId === user.id) {
      setNameUserId(null);
      setNameDraft('');
      setNameError(null);
      return;
    }
    setNameUserId(user.id);
    setNameDraft(user.name);
    setNameError(null);
  };

  const handleNameSubmit = (userId: string) => {
    setNameError(null);
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameError('姓名不能为空');
      return;
    }
    if (trimmed.length > 100) {
      setNameError('姓名不能超过 100 个字符');
      return;
    }
    saveName.mutate({ id: userId, name: trimmed });
  };

  const openScopeEditor = (userId: string) => {
    setResetUserId(null);
    setNameUserId(null);
    setNameError(null);
    setScopeUserId(scopeUserId === userId ? null : userId);
    setScopeSearch('');
    setScopeOpen(false);
    setScopeError(null);
  };

  if (isLoading) return <p className="text-text-sub">加载中...</p>;

  return (
    <div className="space-y-6">
      <PageHeader title="用户管理" />
      <Card>
        <CardHeader>
          <CardTitle>系统用户</CardTitle>
        </CardHeader>
        <CardContent>
          <ListSearchBar
            keyword={keyword}
            onKeywordChange={setKeyword}
            onSearch={() => {
              setAppliedKeyword(keyword.trim());
              setPage(1);
            }}
            placeholder="姓名 / 邮箱 / 飞书 ID"
          />
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-text-sub">
                <th className="p-2 font-normal">姓名</th>
                <th className="p-2 font-normal">邮箱</th>
                <th className="p-2 font-normal">飞书 ID</th>
                <th className="p-2 font-normal">角色</th>
                <th className="p-2 font-normal">状态</th>
                <th className="p-2 font-normal">操作</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <Fragment key={u.id}>
                  <tr className="border-b border-border/60">
                    <td className="p-2 text-text-main">{u.name}</td>
                    <td className="p-2 text-text-sub">{u.email}</td>
                    <td className="p-2 font-mono text-xs text-text-hint">{u.feishuUserId ?? '-'}</td>
                    <td className="p-2">
                      <select
                        className="h-9 rounded-md border border-input bg-card px-2 text-sm"
                        value={u.roleId}
                        onChange={(e) => updateUser.mutate({ id: u.id, roleId: e.target.value })}
                      >
                        {roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="p-2 text-text-main">{u.isActive ? '启用' : '禁用'}</td>
                    <td className="p-2">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => updateUser.mutate({ id: u.id, isActive: !u.isActive })}
                        >
                          {u.isActive ? '禁用' : '启用'}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openNameEditor(u)}>
                          {nameUserId === u.id ? '取消' : '编辑姓名'}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openScopeEditor(u.id)}>
                          {scopeUserId === u.id ? '收起范围' : '数据范围'}
                        </Button>
                        {u.hasPassword && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setScopeUserId(null);
                              setNameUserId(null);
                              setNameError(null);
                              setResetUserId(resetUserId === u.id ? null : u.id);
                              setNewPassword('');
                              setResetError(null);
                            }}
                          >
                            {resetUserId === u.id ? '取消' : '重置密码'}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {nameUserId === u.id && (
                    <tr className="border-b border-border/60 bg-muted/30">
                      <td colSpan={6} className="p-3">
                        {u.feishuUserId ? (
                          <div className="space-y-2 text-sm">
                            <p className="text-text-main">{u.name}</p>
                            <p className="text-text-sub">飞书用户姓名由飞书同步，不支持在此修改</p>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-end gap-3">
                            <div className="space-y-1">
                              <label className="text-xs text-text-sub">为 {u.email} 修改姓名</label>
                              <Input
                                value={nameDraft}
                                onChange={(e) => setNameDraft(e.target.value)}
                                placeholder="显示姓名"
                                className="w-64"
                                maxLength={100}
                              />
                            </div>
                            <Button
                              size="sm"
                              onClick={() => handleNameSubmit(u.id)}
                              disabled={saveName.isPending}
                            >
                              {saveName.isPending ? '保存中...' : '保存'}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openNameEditor(u)}
                              disabled={saveName.isPending}
                            >
                              取消
                            </Button>
                            {nameError && <p className="text-sm text-red-600">{nameError}</p>}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                  {scopeUserId === u.id && (
                    <tr className="border-b border-border/60 bg-muted/30">
                      <td colSpan={6} className="p-3">
                        <div className="space-y-3">
                          <div className="text-sm text-text-main">
                            为 <span className="font-medium">{u.name}</span> 配置可见
                            <span className="font-medium">逻辑项目组</span>。
                            保存所选后只看这些组，组内以后新增的类目和 SKU 仍可见。「设为全部」含以后新增的项目组。「清空」后相关列表为空。
                            合并改号后请在「系统设置 → 项目组」维护映射。
                            {u.roleCode === 'super_admin'
                              ? ' 超级管理员始终看全部，此处配置不改变查询结果。'
                              : ''}
                          </div>
                          {scopeQuery.isLoading ? (
                            <p className="text-sm text-text-sub">加载数据范围...</p>
                          ) : (
                            <>
                              <p className="text-xs text-text-sub">
                                当前：
                                {scopeMode === 'all' && scopeDraft.length === 0
                                  ? '全部（含以后新增的项目组）'
                                  : scopeDraft.length === 0
                                    ? u.roleCode === 'super_admin'
                                      ? '未分配（角色本身始终看全部）'
                                      : '未分配（看不到项目组数据）'
                                    : scopeDraft
                                        .map((code) => scopeOptionLabels[code] ?? code)
                                        .join('、')}
                              </p>
                              <ChecklistSearchSelect
                                value={scopeDraft}
                                onChange={(groups) => {
                                  setScopeDraft(groups);
                                  setScopeMode(groups.length > 0 ? 'restricted' : 'unset');
                                }}
                                options={projectGroupOptionsQuery.data?.items ?? []}
                                optionLabelByValue={scopeOptionLabels}
                                isFetching={projectGroupOptionsQuery.isFetching}
                                search={scopeSearch}
                                onSearchChange={setScopeSearch}
                                open={scopeOpen}
                                onOpenChange={setScopeOpen}
                                placeholder="搜索编号 / 名称…"
                                allLabel="清空已选"
                                clearAriaLabel="清空已选项目组"
                                emptyHint="暂无项目组候选"
                                noMatchHint="无匹配项目组"
                                className="max-w-xl"
                              />
                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => saveScope.mutate({ id: u.id, mode: 'all' })}
                                  disabled={
                                    saveScope.isPending ||
                                    (scopeQuery.data?.mode === 'all' && scopeDraft.length === 0)
                                  }
                                >
                                  设为全部
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => saveScope.mutate({ id: u.id, mode: 'unset' })}
                                  disabled={
                                    saveScope.isPending ||
                                    (scopeQuery.data?.mode === 'unset' && scopeDraft.length === 0)
                                  }
                                >
                                  清空
                                </Button>
                                <Button
                                  size="sm"
                                  onClick={() =>
                                    saveScope.mutate({
                                      id: u.id,
                                      mode: 'restricted',
                                      projectGroups: scopeDraft,
                                    })
                                  }
                                  disabled={saveScope.isPending || scopeDraft.length === 0}
                                >
                                  {saveScope.isPending ? '保存中...' : '保存所选项目组'}
                                </Button>
                                {scopeError && (
                                  <p className="text-sm text-red-600">{scopeError}</p>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                  {resetUserId === u.id && (
                    <tr className="border-b border-border/60 bg-muted/30">
                      <td colSpan={6} className="p-3">
                        <div className="flex flex-wrap items-end gap-3">
                          <div className="space-y-1">
                            <label className="text-xs text-text-sub">为 {u.email} 设置新密码</label>
                            <Input
                              type="password"
                              value={newPassword}
                              onChange={(e) => setNewPassword(e.target.value)}
                              placeholder="至少 8 位"
                              className="w-64"
                            />
                          </div>
                          <Button
                            size="sm"
                            onClick={() => handleResetSubmit(u.id)}
                            disabled={resetPassword.isPending}
                          >
                            {resetPassword.isPending ? '保存中...' : '确认重置'}
                          </Button>
                          {resetError && <p className="text-sm text-red-600">{resetError}</p>}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {!users.length && (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-text-hint">
                    暂无用户，注册或飞书登录后将自动创建
                  </td>
                </tr>
              )}
            </tbody>
          </table>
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
