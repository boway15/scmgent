import type { Context, Next } from 'hono';
import { isAuditLogged, writeAuditLog, type AuditLogInput } from './audit-log.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const SKIP_PREFIXES = ['/api/auth/', '/auth/', '/api/tasks/', '/tasks/', '/api/health', '/health'];

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_SEGMENT = new RegExp(`^${UUID_SOURCE}$`, 'i');

export function shouldAuditMutation(method: string, path: string): boolean {
  if (!MUTATING_METHODS.has(method.toUpperCase())) return false;
  return !SKIP_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function normalizeAuditPath(path: string): string {
  const pathname = (path.split('?')[0] ?? path).replace(/^\/api(?=\/)/, '') || '/';
  return pathname.replace(new RegExp(UUID_SOURCE, 'gi'), ':id').replace(/\/\d+(?=\/|$)/g, '/:id');
}

export function extractAuditResourceId(path: string): string | undefined {
  const pathname = path.split('?')[0] ?? path;
  const segments = pathname.split('/').filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (!segment) continue;
    if (UUID_SEGMENT.test(segment) || /^\d+$/.test(segment)) return segment.slice(0, 100);
  }
  return undefined;
}

export function buildMutationAuditInput(method: string, path: string, status: number): AuditLogInput {
  const normalized = normalizeAuditPath(path);
  const resourceType = normalized.split('/').filter(Boolean)[0]?.slice(0, 50);
  const action = `${method.toLowerCase()} ${normalized}`.slice(0, 100);
  const failed = status < 200 || status >= 400;
  return {
    action,
    resourceType,
    resourceId: extractAuditResourceId(path),
    detail: {
      status,
      result: failed ? 'failed' : 'success',
    },
  };
}

export async function auditMutationMiddleware(c: Context, next: Next): Promise<void> {
  let status = 500;
  try {
    await next();
    status = c.res.status;
  } catch (err) {
    status = 500;
    throw err;
  } finally {
    if (!isAuditLogged(c) && shouldAuditMutation(c.req.method, c.req.path)) {
      await writeAuditLog(c, buildMutationAuditInput(c.req.method, c.req.path, status));
    }
  }
}
