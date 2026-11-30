import type { Context } from 'hono';

type QueryContext = {
  req: {
    query: (k: string) => string | undefined;
    queries?: (k: string) => string[];
  };
};

/** 读取 URL 上的项目组（多选 projectGroups 或单值 projectGroup）。 */
export function readProjectGroupsQuery(c: QueryContext): string[] | undefined {
  const fromMulti = [
    ...new Set((c.req.queries?.('projectGroups') ?? []).map((item) => item.trim()).filter(Boolean)),
  ];
  const single = c.req.query('projectGroup')?.trim();
  const projectGroups = fromMulti.length ? fromMulti : single ? [single] : [];
  return projectGroups.length ? projectGroups : undefined;
}

/** Hono Context 适配（各 inventory 列表路由复用）。 */
export function readProjectGroupsFromHono(c: Context): string[] | undefined {
  return readProjectGroupsQuery(c);
}