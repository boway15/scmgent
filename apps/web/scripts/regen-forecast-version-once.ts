/**
 * One-off: kick regenerate for a stuck draft (preserves calibrations).
 * Usage: pnpm --filter @scm/web exec tsx scripts/regen-forecast-version-once.ts <versionId>
 */
import { getForecastVersionById, getForecastVersionWithStats } from '../server/lib/forecast-version.js';
import {
  parseAndValidateForecastStartMonth,
  resolveForecastStartMonthAsOf,
} from '../server/lib/forecast-start-month.js';
import { FORECAST_HORIZON_MONTHS } from '../server/lib/forecast-limits.js';
import { startTaskRun } from '../server/lib/task-runs.js';
import { runBaselineForecastTask } from '../server/lib/forecast-baseline-task.js';
import { setForecastVersionPipelineStatus } from '../server/lib/forecast-version.js';

const versionId = process.argv[2]?.trim();
if (!versionId) {
  console.error('Usage: regen-forecast-version-once.ts <versionId>');
  process.exit(1);
}

const version = await getForecastVersionById(versionId);
if (!version) {
  console.error('version not found');
  process.exit(1);
}
if (version.status !== 'draft') {
  console.error(`status=${version.status}, only draft can regenerate`);
  process.exit(1);
}

const startMonth = version.startMonth?.trim();
if (!startMonth) {
  console.error('missing startMonth');
  process.exit(1);
}

let effectiveAsOf: Date;
try {
  effectiveAsOf = parseAndValidateForecastStartMonth(startMonth).asOf;
} catch {
  effectiveAsOf = resolveForecastStartMonthAsOf(startMonth);
}

const withStats = await getForecastVersionWithStats(versionId);
const monthCount =
  withStats?.stats.monthCount && withStats.stats.monthCount > 0
    ? withStats.stats.monthCount
    : FORECAST_HORIZON_MONTHS;

await setForecastVersionPipelineStatus(versionId, 'ready');

const run = await startTaskRun('forecast_baseline', version.createdBy ?? undefined);
console.log(`started task ${run.id} for ${version.versionName} (${versionId})`);

await runBaselineForecastTask(run.id, {
  platform: 'ALL',
  versionName: version.versionName,
  monthCount,
  startMonth,
  today: effectiveAsOf,
  createdBy: version.createdBy ?? undefined,
  existingVersionId: version.id,
  forceNewVersion: false,
  preserveCalibrations: true,
  excludeAccessories: version.excludeAccessories !== false,
});

console.log('regen finished');
process.exit(0);
