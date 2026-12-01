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