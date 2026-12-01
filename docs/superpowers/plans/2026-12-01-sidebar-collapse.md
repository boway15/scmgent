# 左侧菜单整栏展开收起 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让左侧菜单在 256px 宽菜单与 64px 图标栏之间切换，收起后点击分组图标弹出一层子菜单。

**Architecture:** 收起状态放在 `Sidebar` 内，用 `sessionStorage` 记住当前标签。弹出层用 `position: fixed`，位置由纯函数按图标矩形计算。分组展开仍用现有 `expandedIds`，只在宽菜单和弹出层内部生效。

**Tech Stack:** React 18、React Router 6、Tailwind、lucide-react、`node:test` + `tsx --test`

**Spec:** `docs/superpowers/specs/2026-12-01-sidebar-collapse-design.md`

## Global Constraints

- 展开宽 256px（`w-64`），收起宽 64px（`w-16`），宽度过渡约 200ms
- 存储键 `scm.sidebar.collapsed`：`"1"` 收起，`"0"` 展开；读失败按展开；写失败忽略，当次点击仍切换
- 弹出层 `position: fixed`，宽 240px，与图标间距 4px，视口内边距 8px，最大高度 `min(24rem, calc(100vh - 16px))`
- 同时只开一个弹出层；更深层级在弹出层内就地展开，不叠第二层浮层
- 不改 `AppLayout`、菜单接口、`menusForSidebar`；不使用 `placeFixedPopover`
- 侧栏根节点不用 `transform`，也不要对整个 `<aside>` 设 `overflow: hidden`
- 用户未明确要求时不要 git commit；下面的 commit 步跳过，或等用户指示后再做

---

## File Structure

| 文件 | 职责 |
|------|------|
| `apps/web/src/lib/sidebar-collapsed.ts` | 读写 `sessionStorage` |
| `apps/web/src/lib/sidebar-collapsed.test.ts` | 存储读写与异常 |
| `apps/web/src/lib/place-sidebar-flyout.ts` | 按图标位置计算弹出层 `top` / `left` |
| `apps/web/src/lib/place-sidebar-flyout.test.ts` | 右侧、上移、贴右、贴左 |
| `apps/web/src/components/Sidebar.tsx` | 切换按钮、图标栏、弹出层、关闭条件 |

`SidebarFlyout` 与 `MenuItem` 留在 `Sidebar.tsx`。弹出层要复用未导出的 `MenuItem`，单独拆文件会多出一层导出，没有独立调用方。

---

### Task 1: 收起状态的 sessionStorage

**Files:**
- Create: `apps/web/src/lib/sidebar-collapsed.ts`
- Test: `apps/web/src/lib/sidebar-collapsed.test.ts`

**Interfaces:**
- Consumes: 无
- Produces:
  - `export const SIDEBAR_COLLAPSED_KEY = 'scm.sidebar.collapsed'`
  - `export function readSidebarCollapsed(storage: { getItem(key: string): string | null }): boolean`
  - `export function writeSidebarCollapsed(storage: { setItem(key: string, value: string): void }, collapsed: boolean): void`

- [ ] **Step 1: 写失败测试**

创建 `apps/web/src/lib/sidebar-collapsed.test.ts`：

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readSidebarCollapsed, writeSidebarCollapsed, SIDEBAR_COLLAPSED_KEY } from './sidebar-collapsed.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
  };
}

describe('readSidebarCollapsed', () => {
  it('reads "1" as collapsed', () => {
    const storage = memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: '1' });
    assert.equal(readSidebarCollapsed(storage), true);
  });

  it('treats missing, "0", and other values as expanded', () => {
    assert.equal(readSidebarCollapsed(memoryStorage()), false);
    assert.equal(readSidebarCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: '0' })), false);
    assert.equal(readSidebarCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: 'true' })), false);
  });

  it('returns expanded when getItem throws', () => {
    const storage = {
      getItem() {
        throw new Error('denied');
      },
    };
    assert.equal(readSidebarCollapsed(storage), false);
  });
});

describe('writeSidebarCollapsed', () => {
  it('writes "1" or "0"', () => {
    const storage = memoryStorage();
    writeSidebarCollapsed(storage, true);
    assert.equal(storage.data[SIDEBAR_COLLAPSED_KEY], '1');
    writeSidebarCollapsed(storage, false);
    assert.equal(storage.data[SIDEBAR_COLLAPSED_KEY], '0');
  });

  it('swallows setItem errors', () => {
    const storage = {
      setItem() {
        throw new Error('denied');
      },
    };
    assert.doesNotThrow(() => writeSidebarCollapsed(storage, true));
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm --filter @scm/web exec tsx --test src/lib/sidebar-collapsed.test.ts`

Expected: FAIL，`Cannot find module` 或 `ERR_MODULE_NOT_FOUND`（实现文件还不存在）。

- [ ] **Step 3: 写最小实现**

创建 `apps/web/src/lib/sidebar-collapsed.ts`：

```ts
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
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `pnpm --filter @scm/web exec tsx --test src/lib/sidebar-collapsed.test.ts`

Expected: 退出码 0，输出含 `# fail 0`。

- [ ] **Step 5: Commit**

用户未要求提交时跳过。若用户要求提交：

```bash
git add apps/web/src/lib/sidebar-collapsed.ts apps/web/src/lib/sidebar-collapsed.test.ts
git commit -m "feat(web): remember sidebar collapse for the current tab"
```

---

### Task 2: 弹出层定位

**Files:**
- Create: `apps/web/src/lib/place-sidebar-flyout.ts`
- Test: `apps/web/src/lib/place-sidebar-flyout.test.ts`

**Interfaces:**
- Consumes: 无（不调用 `placeFixedPopover`）
- Produces:
  - `export type FlyoutRect = { top: number; left: number; right: number; bottom: number }`
  - `export function placeSidebarFlyout({ trigger, panelWidth, panelHeight, viewportWidth, viewportHeight, gap?, padding? }): { top: number; left: number }`
  - 默认 `gap = 4`，`padding = 8`

- [ ] **Step 1: 写失败测试**

创建 `apps/web/src/lib/place-sidebar-flyout.test.ts`：

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placeSidebarFlyout } from './place-sidebar-flyout.js';

describe('placeSidebarFlyout', () => {
  it('places the panel to the right of the icon, top-aligned', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 80, left: 12, right: 64, bottom: 112 },
        panelWidth: 240,
        panelHeight: 160,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 80, left: 68 },
    );
  });

  it('shifts up when the panel would pass the bottom padding', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 700, left: 12, right: 64, bottom: 732 },
        panelWidth: 240,
        panelHeight: 200,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 592, left: 68 },
    );
  });

  it('clamps to the right padding when the panel would leave the viewport', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 80, left: 1100, right: 1160, bottom: 112 },
        panelWidth: 240,
        panelHeight: 160,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 80, left: 1032 },
    );
  });

  it('clamps left to the padding when the preferred left is under 8px', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 40, left: 0, right: 2, bottom: 72 },
        panelWidth: 240,
        panelHeight: 160,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 40, left: 8 },
    );
  });

  it('clamps top to the padding when the panel is taller than the viewport', () => {
    assert.deepEqual(
      placeSidebarFlyout({
        trigger: { top: 100, left: 12, right: 64, bottom: 132 },
        panelWidth: 240,
        panelHeight: 900,
        viewportWidth: 1280,
        viewportHeight: 800,
      }),
      { top: 8, left: 68 },
    );
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `pnpm --filter @scm/web exec tsx --test src/lib/place-sidebar-flyout.test.ts`

Expected: FAIL，`Cannot find module` 或 `ERR_MODULE_NOT_FOUND`。

- [ ] **Step 3: 写最小实现**

创建 `apps/web/src/lib/place-sidebar-flyout.ts`：

```ts
export type FlyoutRect = {
  top: number;
  left: number;
  right: number;
  bottom: number;
};

export function placeSidebarFlyout({
  trigger,
  panelWidth,
  panelHeight,
  viewportWidth,
  viewportHeight,
  gap = 4,
  padding = 8,
}: {
  trigger: FlyoutRect;
  panelWidth: number;
  panelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  padding?: number;
}): { top: number; left: number } {
  let left = trigger.right + gap;
  if (left + panelWidth > viewportWidth - padding) {
    left = viewportWidth - panelWidth - padding;
  }
  if (left < padding) left = padding;

  let top = trigger.top;
  if (top + panelHeight > viewportHeight - padding) {
    top = viewportHeight - padding - panelHeight;
  }
  if (top < padding) top = padding;

  return { top, left };
}
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `pnpm --filter @scm/web exec tsx --test src/lib/place-sidebar-flyout.test.ts`

Expected: 退出码 0，输出含 `# fail 0`。

- [ ] **Step 5: Commit**

用户未要求提交时跳过。若用户要求提交：

```bash
git add apps/web/src/lib/place-sidebar-flyout.ts apps/web/src/lib/place-sidebar-flyout.test.ts
git commit -m "feat(web): place the sidebar flyout beside its icon"
```

---

### Task 3: 图标栏与弹出层

**Files:**
- Modify: `apps/web/src/components/Sidebar.tsx`（整文件替换）

**Interfaces:**
- Consumes:
  - `readSidebarCollapsed` / `writeSidebarCollapsed`（Task 1）
  - `placeSidebarFlyout` / `FlyoutRect`（Task 2）
  - 现有 `collectMenuIds`、`getAncestorIds`、`getMenuIcon`、`normalizePath`、`MenuNode`、`cn`
- Produces: `export function Sidebar({ menus }: { menus: MenuNode[] })`，调用方 `AppLayout` 不用改

行为要点（实现时不要漏）：

- 初始状态用 `readSidebarCollapsed(window.sessionStorage)`，避免先展开再跳成收起
- 切换时先算下一个布尔值，调用 `writeSidebarCollapsed`，并清空弹出层
- 收起时一级有子菜单的按钮只调用 `onOpenFlyout`，不调用 `onToggle`
- 没有可显示子项（自身无 `path`，子孙也无 `path`）时不打开弹出层
- 点另一个一级图标：关掉当前层并打开新的
- 关闭：再点同一图标、层外 `pointerdown`、Esc、叶子 `NavLink` 的点击、路由变化、展开整栏、侧栏 `<nav>` 滚动、`window` `resize`
- 弹出层内部滚动不关闭。Esc 不改变整栏收起状态
- 弹出层里的子树用 `iconOnly={false}` 的 `MenuItem`，下级分组继续走 `expandedIds`
- 宽菜单下的分组展开、当前路由自动展开祖先，保持现在的 `useEffect`

- [ ] **Step 1: 用下面的完整内容替换 `apps/web/src/components/Sidebar.tsx`**

```tsx
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ChevronDown, ChevronRight, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import {
  collectMenuIds,
  getAncestorIds,
  getMenuIcon,
  normalizePath,
} from '@/lib/menu-utils';
import { placeSidebarFlyout, type FlyoutRect } from '@/lib/place-sidebar-flyout';
import { readSidebarCollapsed, writeSidebarCollapsed } from '@/lib/sidebar-collapsed';
import type { MenuNode } from '@/lib/api';
import { cn } from '@/lib/utils';

const FLYOUT_WIDTH_PX = 240;

function findBestMatchingMenu(menus: MenuNode[], path: string): MenuNode | undefined {
  const target = normalizePath(path);
  let best: MenuNode | undefined;
  let bestLen = -1;

  const walk = (items: MenuNode[]) => {
    for (const menu of items) {
      if (menu.path) {
        const p = normalizePath(menu.path);
        if (target === p || target.startsWith(`${p}/`)) {
          if (p.length > bestLen) {
            best = menu;
            bestLen = p.length;
          }
        }
      }
      if (menu.children?.length) walk(menu.children);
    }
  };

  walk(menus);
  return best;
}

function hasVisibleEntry(menu: MenuNode): boolean {
  if (menu.path) return true;
  return (menu.children ?? []).some(hasVisibleEntry);
}

function hasVisibleChild(menu: MenuNode): boolean {
  return (menu.children ?? []).some(hasVisibleEntry);
}

function menuMatchesPath(menu: MenuNode, pathname: string): boolean {
  return findBestMatchingMenu([menu], pathname) != null;
}

function MenuItem({
  menu,
  depth = 0,
  expandedIds,
  onToggle,
  iconOnly = false,
  flyoutMenuId,
  onOpenFlyout,
  onNavigate,
}: {
  menu: MenuNode;
  depth?: number;
  expandedIds: Set<string>;
  onToggle: (id: string) => void;
  iconOnly?: boolean;
  flyoutMenuId?: string | null;
  onOpenFlyout?: (menu: MenuNode, rect: FlyoutRect) => void;
  onNavigate?: () => void;
}) {
  const location = useLocation();
  const Icon = getMenuIcon(menu.icon);
  const hasChildren = Boolean(menu.children?.length);
  const isExpanded = expandedIds.has(menu.id);
  const active = menuMatchesPath(menu, location.pathname);

  if (iconOnly) {
    const iconClass = cn(
      'mx-auto flex h-10 w-10 items-center justify-center rounded-md transition-colors',
      active ? 'bg-accent font-medium text-primary' : 'text-text-sub hover:bg-muted hover:text-text-main',
    );
    if (hasChildren) {
      return (
        <button
          type="button"
          data-sidebar-flyout-trigger={menu.id}
          aria-label={menu.name}
          aria-expanded={flyoutMenuId === menu.id}
          title={menu.name}
          className={iconClass}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            onOpenFlyout?.(menu, {
              top: rect.top,
              left: rect.left,
              right: rect.right,
              bottom: rect.bottom,
            });
          }}
        >
          <Icon className="h-4 w-4 shrink-0" />
        </button>
      );
    }
    if (!menu.path) return null;
    return (
      <NavLink to={menu.path} title={menu.name} aria-label={menu.name} className={iconClass} onClick={onNavigate}>
        <Icon className="h-4 w-4 shrink-0" />
      </NavLink>
    );
  }

  if (hasChildren) {
    return (
      <div className="space-y-1">
        <button
          type="button"
          onClick={() => onToggle(menu.id)}
          aria-expanded={isExpanded}
          className="flex w-full min-w-0 items-center gap-2 rounded-md px-3 py-2 text-xs font-semibold uppercase tracking-wider text-text-hint transition-colors hover:bg-muted hover:text-text-sub"
          style={{ paddingLeft: `${depth * 12 + 12}px` }}
        >
          <Icon className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">{menu.name}</span>
          {isExpanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
        </button>
        {isExpanded &&
          menu.children!.map((child) => (
            <MenuItem
              key={child.id}
              menu={child}
              depth={depth + 1}
              expandedIds={expandedIds}
              onToggle={onToggle}
              onNavigate={onNavigate}
            />
          ))}
      </div>
    );
  }

  if (!menu.path) return null;

  return (
    <NavLink
      to={menu.path}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          'flex min-w-0 items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
          isActive
            ? 'bg-accent font-medium text-primary'
            : 'text-text-sub hover:bg-muted hover:text-text-main',
        )
      }
      style={{ paddingLeft: `${depth * 12 + 12}px` }}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="min-w-0 truncate">{menu.name}</span>
    </NavLink>
  );
}

function SidebarFlyout({
  menu,
  trigger,
  expandedIds,
  onToggle,
  onNavigate,
}: {
  menu: MenuNode;
  trigger: FlyoutRect;
  expandedIds: Set<string>;
  onToggle: (id: string) => void;
  onNavigate: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const expandedKey = [...expandedIds].sort().join(',');

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    setPos(
      placeSidebarFlyout({
        trigger,
        panelWidth: panel.offsetWidth,
        panelHeight: panel.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }),
    );
  }, [trigger, menu, expandedKey]);

  return (
    <div
      ref={panelRef}
      data-sidebar-flyout=""
      className="z-50 flex max-h-[min(24rem,calc(100vh-16px))] w-60 flex-col overflow-hidden rounded-md border border-border/60 bg-card shadow-card"
      style={{
        position: 'fixed',
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        width: FLYOUT_WIDTH_PX,
        visibility: pos ? 'visible' : 'hidden',
      }}
    >
      <div className="shrink-0 border-b border-border/60 px-3 py-2 text-xs font-semibold uppercase tracking-wider text-text-hint">
        {menu.name}
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {(menu.children ?? []).map((child) => (
          <MenuItem
            key={child.id}
            menu={child}
            expandedIds={expandedIds}
            onToggle={onToggle}
            onNavigate={onNavigate}
          />
        ))}
      </div>
    </div>
  );
}

export function Sidebar({ menus }: { menus: MenuNode[] }) {
  const location = useLocation();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState(() =>
    typeof window === 'undefined' ? false : readSidebarCollapsed(window.sessionStorage),
  );
  const [flyout, setFlyout] = useState<{ menuId: string; rect: FlyoutRect } | null>(null);

  useEffect(() => {
    const matched = findBestMatchingMenu(menus, location.pathname);
    if (!matched) return;

    const menuMap = collectMenuIds(menus);
    const ancestors = getAncestorIds(matched.id, menuMap);
    if (ancestors.length === 0) return;

    setExpandedIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of ancestors) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [location.pathname, menus]);

  useEffect(() => {
    setFlyout(null);
  }, [location.pathname]);

  useEffect(() => {
    if (!flyout) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-sidebar-flyout]')) return;
      const trigger = target.closest('[data-sidebar-flyout-trigger]');
      if (trigger instanceof HTMLElement && trigger.dataset.sidebarFlyoutTrigger === flyout.menuId) return;
      setFlyout(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFlyout(null);
    };
    const onResize = () => setFlyout(null);
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [flyout]);

  const onToggle = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const onToggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      writeSidebarCollapsed(window.sessionStorage, next);
      return next;
    });
    setFlyout(null);
  };

  const onOpenFlyout = (menu: MenuNode, rect: FlyoutRect) => {
    if (!hasVisibleChild(menu)) return;
    setFlyout((prev) => (prev?.menuId === menu.id ? null : { menuId: menu.id, rect }));
  };

  const flyoutMenu = flyout ? menus.find((menu) => menu.id === flyout.menuId) : undefined;

  return (
    <aside
      className={cn(
        'flex shrink-0 flex-col border-r border-border/60 bg-card shadow-card transition-[width] duration-200',
        collapsed ? 'w-16' : 'w-64',
      )}
    >
      <div
        className={cn(
          'flex h-14 items-center border-b border-border/60',
          collapsed ? 'justify-center px-2' : 'justify-between gap-2 px-4',
        )}
      >
        {!collapsed && <span className="min-w-0 truncate text-lg font-bold text-primary">AJ-Agent</span>}
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开菜单' : '收起菜单'}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-text-sub transition-colors hover:bg-muted hover:text-text-main"
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </button>
      </div>
      <nav
        className="flex-1 space-y-1 overflow-y-auto p-2"
        onScroll={() => {
          if (flyout) setFlyout(null);
        }}
      >
        {menus.map((menu) => (
          <MenuItem
            key={menu.id}
            menu={menu}
            expandedIds={expandedIds}
            onToggle={onToggle}
            iconOnly={collapsed}
            flyoutMenuId={flyout?.menuId}
            onOpenFlyout={onOpenFlyout}
          />
        ))}
      </nav>
      {collapsed && flyout && flyoutMenu && (
        <SidebarFlyout
          menu={flyoutMenu}
          trigger={flyout.rect}
          expandedIds={expandedIds}
          onToggle={onToggle}
          onNavigate={() => setFlyout(null)}
        />
      )}
    </aside>
  );
}
```

- [ ] **Step 2: 再跑纯函数测试，确认没有被改坏**

Run: `pnpm --filter @scm/web exec tsx --test src/lib/sidebar-collapsed.test.ts src/lib/place-sidebar-flyout.test.ts`

Expected: 退出码 0，输出含 `# fail 0`。

- [ ] **Step 3: 按规格做页面验收**

本地已有登录环境时，在运行中的页面核对：

1. 点击切换后，侧栏在 256px 与 64px 之间变化，主内容区跟着变宽或变窄。Logo 文案在收起时隐藏。按钮的可访问名称在「收起菜单」与「展开菜单」之间切换。
2. 同一标签刷新后保持收起或展开；新开标签进入为展开。
3. 收起时叶子图标可跳转，悬停能看到菜单名。有子菜单的图标打开一层弹出层；点另一个图标会换层。层内下级可展开，点击子项进入页面并关闭弹出层。没有可进入页面的子项时不出现空面板。
4. 点弹出层外部、按 Esc、滚动侧栏菜单列表、改变窗口大小、展开整栏，都会关闭弹出层。弹出层内部滚动不关闭。Esc 后侧栏仍保持收起。
5. 展开为宽菜单时，分组展开收起和当前页自动展开所属分组与改动前一致。当前页及其上级分组在图标栏里使用 `bg-accent` / `text-primary`。

本任务没有组件单测。页面验收就是这一任务的通过标准。

- [ ] **Step 4: 本地 Docker 重建**

页面验收通过后，在仓库根目录执行：

```bash
pnpm docker:up
```

确认 `web` 为 Up。本次只改了 `apps/web` 的前端与其单测，cron 镜像可以不单独重建；`pnpm docker:up` 会按仓库脚本同时构建 web 与 cron。

- [ ] **Step 5: Commit**

用户未要求提交时跳过。若用户要求提交：

```bash
git add apps/web/src/components/Sidebar.tsx
git commit -m "feat(web): collapse the sidebar to an icon rail"
```
