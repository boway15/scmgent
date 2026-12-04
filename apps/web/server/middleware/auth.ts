import type { Context, Next } from 'hono';
import { isAuthRequired } from '../lib/auth-policy.js';
import { getCurrentUserOptional } from '../lib/auth-context.js';
import { isRbacEnforced } from '../lib/rbac.js';

const PUBLIC_PREFIXES = [
  '/api/health',
  '/health',
  '/api/auth/',
  '/auth/',
  '/api/tasks/',
  '/tasks/',
];

function hasValidCronSecret(c: Context): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  const header = c.req.header('X-Cron-Secret')?.trim();
  return Boolean(secret && header && header === secret);
}

function isPublicApiPath(path: string): boolean {
  return PUBLIC_PREFIXES.some((p) => path.startsWith(p));
}

export async function authMiddleware(c: Context, next: Next) {
  const path = c.req.path;

  // Cron worker calls /api/tasks/* with X-Cron-Secret (no session cookie).
  if (isPublicApiPath(path) || hasValidCronSecret(c)) {
    return next();
  }

  if (!isAuthRequired()) {
    if (isRbacEnforced()) {
      const user = await getCurrentUserOptional(c);
      if (user) c.set('user', user);
    }
    return next();
  }

  const user = await getCurrentUserOptional(c);
  if (!user) {
    return c.json({ message: 'Unauthorized' }, 401);
  }

  c.set('user', user);
  return next();
}

export async function requireSuperAdmin(c: Context, next: Next) {
  const user = await getCurrentUserOptional(c);
  if (!user) return c.json({ message: 'Unauthorized' }, 401);
  if (user.role.code !== 'super_admin') {
    return c.json({ message: 'Forbidden' }, 403);
  }
  c.set('user', user);
  return next();
}
