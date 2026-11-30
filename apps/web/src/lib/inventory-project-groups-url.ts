import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

const PARAM_KEY = 'projectGroups';

export function parseProjectGroupsParam(raw: string | null): string[] {
  if (raw == null || raw === '') return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

/** 无选中时返回 null，便于从 URL 删除该键 */
export function serializeProjectGroupsParam(codes: string[]): string | null {
  const normalized = codes.map((code) => code.trim()).filter(Boolean);
  if (!normalized.length) return null;
  return normalized.join(',');
}

export function useInventoryProjectGroupsParam(): {
  projectGroups: string[];
  setProjectGroups: (codes: string[]) => void;
} {
  const [searchParams, setSearchParams] = useSearchParams();

  const projectGroups = useMemo(
    () => parseProjectGroupsParam(searchParams.get(PARAM_KEY)),
    [searchParams],
  );

  const setProjectGroups = useCallback(
    (codes: string[]) => {
      const next = new URLSearchParams(searchParams);
      const serialized = serializeProjectGroupsParam(codes);
      if (serialized == null) next.delete(PARAM_KEY);
      else next.set(PARAM_KEY, serialized);
      setSearchParams(next, { replace: false });
    },
    [searchParams, setSearchParams],
  );

  return { projectGroups, setProjectGroups };
}