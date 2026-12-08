/**
 * 按当前月生成一版全品类 V4.2 草稿（不发布）。
 * 用法：pnpm --filter @scm/web exec tsx scripts/regen-current-baseline.ts
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { generateBaselineForecastVersion } from '../server/lib/forecast-collaboration.js';
import { allocateStartMonthSequenceVersionName } from '../server/lib/forecast-version.js';
import { resolveBaselineGenerationAsOf } from '../server/lib/forecast-start-month.js';

const ROOT = resolve(import.meta.dirname, '../../..');
config({ path: resolve(ROOT, '.env') });
process.env.FORECAST_ALGO_MODE = 'allcat_v42';

async function main() {
  const { startMonth } = resolveBaselineGenerationAsOf({});
  const versionName = await allocateStartMonthSequenceVersionName(startMonth);
  console.log(`generating V4.2 startMonth=${startMonth} versionName=${versionName}`);
  const started = Date.now();
  const result = await generateBaselineForecastVersion({
    startMonth,
    monthCount: 6,
    forceNewVersion: true,
    versionName,
    excludeAccessories: true,
    algoMode: 'allcat_v42',
  });
  console.log(
    JSON.stringify(
      {
        versionId: result.version.id,
        versionNo: result.version.versionNo,
        versionName: result.version.versionName,
        startMonth: result.version.startMonth,
        status: result.version.status,
        forecastRows: result.forecastRows,
        reviewRows: result.reviewRows,
        elapsedSec: Math.round((Date.now() - started) / 1000),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
