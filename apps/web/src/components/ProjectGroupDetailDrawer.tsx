import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListPagination } from '@/components/ListPagination';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

const DRAWER_PAGE_SIZE = 20;

export type ProjectGroupDetailTarget = {
  id: string;
  code: string;
  name: string;
  sourceKeyCount: number;
};

type Props = {
  open: boolean;
  group: ProjectGroupDetailTarget | null;
  onClose: () => void;
  onSaved?: () => void;
};

function BreakablePath({ text }: { text: string }) {
  const parts = text.split(/([/\-])/);
  return parts.map((part, index) =>
    part === '/' || part === '-' ? (
      <span key={index}>
        {part}
        <wbr />
      </span>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}

export function ProjectGroupDetailDrawer({ open, group, onClose, onSaved }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const qc = useQueryClient();
  /** 草稿：已关联类目（保存时整组提交） */
  const [linked, setLinked] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [linkedPage, setLinkedPage] = useState(1);
  const [unselectedPage, setUnselectedPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const groupId = group?.id ?? null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !groupId) return;
    setSearch('');
    setLinkedPage(1);
    setUnselectedPage(1);
    setError(null);
    setMessage(null);
  }, [open, groupId]);

  const mapsQuery = useQuery({
    queryKey: ['project-group-source-maps', groupId],
    queryFn: () => api.getProjectGroupSourceMaps(groupId ?? undefined),
    enabled: Boolean(open && groupId),
  });

  useEffect(() => {
    if (!mapsQuery.data) return;
    setLinked(mapsQuery.data.items.map((m) => m.sourceKey));
  }, [mapsQuery.data]);

  /** 候选 = 未分配 ∪ 本组已挂；展示「未选择」时再扣掉草稿已关联 */
  const optionsQuery = useQuery({
    queryKey: ['project-group-category-options', groupId, search],
    queryFn: () => api.getProjectGroupCategoryOptions(groupId!, search || undefined),
    enabled: Boolean(open && groupId),
  });

  const linkedSet = useMemo(() => new Set(linked), [linked]);

  const unselected = useMemo(() => {
    const items = optionsQuery.data?.items ?? [];
    return items.filter((key) => !linkedSet.has(key));
  }, [optionsQuery.data?.items, linkedSet]);

  const linkedPageItems = useMemo(() => {
    const start = (linkedPage - 1) * DRAWER_PAGE_SIZE;
    return linked.slice(start, start + DRAWER_PAGE_SIZE);
  }, [linked, linkedPage]);

  const unselectedPageItems = useMemo(() => {
    const start = (unselectedPage - 1) * DRAWER_PAGE_SIZE;
    return unselected.slice(start, start + DRAWER_PAGE_SIZE);
  }, [unselected, unselectedPage]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(linked.length / DRAWER_PAGE_SIZE) || 1);
    if (linkedPage > maxPage) setLinkedPage(maxPage);
  }, [linked.length, linkedPage]);

  useEffect(() => {
    setUnselectedPage(1);
  }, [search]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(unselected.length / DRAWER_PAGE_SIZE) || 1);
    if (unselectedPage > maxPage) setUnselectedPage(maxPage);
  }, [unselected.length, unselectedPage]);

  const addCategory = (key: string) => {
    setLinked((prev) => (prev.includes(key) ? prev : [...prev, key]));
    setMessage(null);
    setError(null);
  };

  const removeCategory = (key: string) => {
    setLinked((prev) => prev.filter((k) => k !== key));
    setMessage(null);
    setError(null);
  };

  const saveMut = useMutation({
    mutationFn: () => api.replaceProjectGroupSourceMaps(groupId!, linked),
    onSuccess: (res) => {
      setError(null);
      setMessage(`已保存：关联 ${res.written}，移除 ${res.removed}`);
      qc.invalidateQueries({ queryKey: ['logical-project-groups'] });
      qc.invalidateQueries({ queryKey: ['project-group-unmapped'] });
      qc.invalidateQueries({ queryKey: ['project-group-source-maps'] });
      qc.invalidateQueries({ queryKey: ['project-group-category-options'] });
      qc.invalidateQueries({ queryKey: ['user-project-groups'] });
      onSaved?.();
    },
    onError: (err: Error) => {
      setMessage(null);
      setError(err.message);
    },
  });

  return (
    <dialog
      ref={dialogRef}
      className="m-0 ml-auto h-full max-h-full w-full max-w-2xl border-l border-border bg-card p-0 shadow-card backdrop:bg-black/30"
      onClose={onClose}
    >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-border p-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-text-main">
              {group?.name ?? '项目组详情'}
            </h2>
            {group ? (
              <p className="mt-0.5 font-mono text-sm text-text-sub">编号 {group.code}</p>
            ) : null}
          </div>
          <Button variant="outline" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-4">
          {(error || message) && (
            <p className={`text-sm ${error ? 'text-red-600' : 'text-text-main'}`}>
              {error ?? message}
            </p>
          )}

          <section className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-text-main">已关联</h3>
              <span className="font-numeric text-xs text-text-sub">{linked.length} 个</span>
            </div>
            <p className="text-xs text-text-sub">可删除关联；点「保存类目」后生效。</p>
            <ul className="max-h-56 space-y-1 overflow-auto rounded-md border border-border/60 bg-layout/40 p-2">
              {mapsQuery.isLoading ? (
                <li className="px-1 py-2 text-sm text-text-hint">加载中…</li>
              ) : linkedPageItems.length ? (
                linkedPageItems.map((key) => (
                  <li
                    key={key}
                    className="flex items-start justify-between gap-2 rounded-md bg-card px-2 py-1.5"
                  >
                    <span
                      className="min-w-0 flex-1 break-words font-mono text-xs leading-5 text-text-main"
                      title={key}
                    >
                      <BreakablePath text={key} />
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 border-red-300 px-2 text-xs text-red-700 hover:bg-red-50"
                      onClick={() => removeCategory(key)}
                    >
                      删除
                    </Button>
                  </li>
                ))
              ) : (
                <li className="px-1 py-2 text-sm text-text-hint">暂无已关联类目</li>
              )}
            </ul>
            {linked.length > 0 ? (
              <ListPagination
                page={linkedPage}
                pageSize={DRAWER_PAGE_SIZE}
                total={linked.length}
                onPageChange={setLinkedPage}
              />
            ) : null}
          </section>

          <section className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-text-main">未选择</h3>
              <span className="font-numeric text-xs text-text-sub">{unselected.length} 个</span>
            </div>
            <p className="text-xs text-text-sub">
              搜索未分配类目并添加；添加后进入上方已关联，保存后写入。
            </p>
            <Input
              className="h-9"
              placeholder="搜索类目路径…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <ul className="max-h-72 space-y-1 overflow-auto rounded-md border border-border/60 bg-layout/40 p-2">
              {optionsQuery.isFetching && !unselected.length ? (
                <li className="px-1 py-2 text-sm text-text-hint">搜索中…</li>
              ) : unselectedPageItems.length ? (
                unselectedPageItems.map((key) => (
                  <li
                    key={key}
                    className="flex items-start justify-between gap-2 rounded-md bg-card px-2 py-1.5"
                  >
                    <span
                      className="min-w-0 flex-1 break-words font-mono text-xs leading-5 text-text-main"
                      title={key}
                    >
                      <BreakablePath text={key} />
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 px-2 text-xs"
                      onClick={() => addCategory(key)}
                    >
                      添加
                    </Button>
                  </li>
                ))
              ) : (
                <li className="px-1 py-2 text-sm text-text-hint">
                  {search.trim() ? '无匹配类目' : '暂无可添加类目'}
                </li>
              )}
            </ul>
            {unselected.length > 0 ? (
              <ListPagination
                page={unselectedPage}
                pageSize={DRAWER_PAGE_SIZE}
                total={unselected.length}
                onPageChange={setUnselectedPage}
              />
            ) : null}
          </section>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border p-4">
          <Button variant="outline" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={!groupId || saveMut.isPending || mapsQuery.isLoading}
            onClick={() => saveMut.mutate()}
          >
            保存类目
          </Button>
        </div>
      </div>
    </dialog>
  );
}
