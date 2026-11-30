const UUID_LIKE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** 未定仓行 → 可读调拨单号（优先 sourceDocNo，否则解析 sourceId 末段） */
export function resolveUnallocatedTransferDocNo(row: {
  sourceDocNo?: string | null;
  sourceId?: string | null;
}): string | null {
  const fromDoc = row.sourceDocNo?.trim();
  if (fromDoc) return fromDoc;

  const id = row.sourceId?.trim();
  if (!id) return null;
  // sourceId = `${skuId}:${stage}:${locationCode}:${sourceRef}`；sourceRef 可能含冒号（如 row:12）
  const parts = id.split(':');
  const sourceRef = parts.length >= 4 ? parts.slice(3).join(':').trim() : id;
  if (!sourceRef) return null;
  if (/^row:\d+$/i.test(sourceRef)) return null;
  if (/^rec[A-Za-z0-9]+$/.test(sourceRef)) return null;
  if (UUID_LIKE.test(sourceRef)) return null;
  return sourceRef;
}

export function transferDetailHref(q: string): string {
  const trimmed = q.trim();
  return trimmed
    ? `/inventory/overview?tab=transfer-detail&q=${encodeURIComponent(trimmed)}`
    : '/inventory/overview?tab=transfer-detail';
}

export function unallocatedDataSourceLabel(pool: string): string {
  if (pool === 'in_transit' || pool === 'overseas' || pool === 'local') {
    return '调拨明细';
  }
  return '调拨明细';
}
