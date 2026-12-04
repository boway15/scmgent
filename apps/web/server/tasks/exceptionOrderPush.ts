import { runExceptionOrderPush } from '../lib/exception-push/runner.js';
import { syncExceptionOrderSnapshots } from '../lib/exception-push/snapshot.js';
import type { ExceptionSourceKey } from '../lib/exception-push/sources.js';

export async function runExceptionOrderPushTask(options?: {
  dryRun?: boolean;
  force?: boolean;
  ruleCodes?: string[];
  taskRunId?: string | null;
  triggerMode?: 'cron' | 'manual' | 'dry_run';
}) {
  return runExceptionOrderPush({
    dryRun: options?.dryRun,
    force: options?.force,
    ruleCodes: options?.ruleCodes,
    taskRunId: options?.taskRunId,
    triggerMode: options?.triggerMode ?? (options?.dryRun ? 'dry_run' : 'cron'),
  });
}

export async function runExceptionOrderSnapshotSyncTask(options?: {
  sourceKeys?: ExceptionSourceKey[];
}) {
  return syncExceptionOrderSnapshots({ sourceKeys: options?.sourceKeys });
}
