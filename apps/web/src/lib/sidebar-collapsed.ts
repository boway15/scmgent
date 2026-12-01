export const SIDEBAR_COLLAPSED_KEY = 'scm.sidebar.collapsed';

export function readSidebarCollapsed(storage: { getItem(key: string): string | null }): boolean {
  try {
    return storage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(
  storage: { setItem(key: string, value: string): void },
  collapsed: boolean,
): void {
  try {
    storage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    // 隐私模式或配额满时只保留本次内存状态
  }
}