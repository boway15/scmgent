type Props = {
  isStale?: boolean;
  selectedSnapshotDate?: string | null;
  syncedAt?: string | null;
  emptyMessage: string;
  /** partial 等非 published 提示（如调拨回退昨快照） */
  statusHint?: string | null;
};

/** 库存查询 Tab 共用的快照状态条（灰底 / 琥珀块，对齐库存周转） */
export function InventorySnapshotStatusLine({
  isStale,
  selectedSnapshotDate,
  syncedAt,
  emptyMessage,
  statusHint,
}: Props) {
  if (isStale && selectedSnapshotDate) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        今日尚未成功同步，当前展示 {selectedSnapshotDate} 快照
        {syncedAt ? `（同步于 ${new Date(syncedAt).toLocaleString()}）` : ''}
        {statusHint ? `。${statusHint}` : ''}
      </div>
    );
  }
  if (statusHint) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        {statusHint}
        {selectedSnapshotDate ? `（快照 ${selectedSnapshotDate}` : ''}
        {syncedAt ? `，同步于 ${new Date(syncedAt).toLocaleString()}` : ''}
        {selectedSnapshotDate ? '）' : ''}
      </div>
    );
  }
  if (syncedAt && selectedSnapshotDate) {
    return (
      <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-text-sub">
        快照 {selectedSnapshotDate}，同步于 {new Date(syncedAt).toLocaleString()}
      </div>
    );
  }
  return (
    <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-text-sub">
      {emptyMessage}
    </div>
  );
}
