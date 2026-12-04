### Task 5: 重算保校准 — 落选清理纯函数 + 跳过 purge

**Files:**
- Create: `apps/web/server/lib/forecast-regen-preserve.ts`
- Create: `apps/web/server/lib/forecast-regen-preserve.test.ts`
- Modify: `apps/web/server/lib/forecast-collaboration.ts`

**Interfaces:**
- Produces:
  - `classifyRegenStaleRow(row: { hasManual: boolean }): 'keep_zero_system' | 'delete'`
  - `buildSystemOnlyForecastUpdate(values)` — 断言 keys 不含 manual/adjustReason
  - `generateBaseline...` 增加 `preserveCalibrations?: boolean`（正式草稿重算默认 true）

- [ ] **Step 1: Failing tests**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyRegenStaleRow,
  SYSTEM_FORECAST_UPDATE_KEYS,
} from './forecast-regen-preserve.js';

describe('classifyRegenStaleRow', () => {
  it('keeps calibrated rows', () => {
    assert.equal(classifyRegenStaleRow({ hasManual: true }), 'keep_zero_system');
  });
  it('deletes uncalibrated stale rows', () => {
    assert.equal(classifyRegenStaleRow({ hasManual: false }), 'delete');
  });
});

describe('SYSTEM_FORECAST_UPDATE_KEYS', () => {
  it('never includes calibration fields', () => {
    assert.equal(SYSTEM_FORECAST_UPDATE_KEYS.includes('manualDailyAvg'), false);
    assert.equal(SYSTEM_FORECAST_UPDATE_KEYS.includes('adjustReason'), false);
  });
});
```

- [ ] **Step 2: Implement**

```ts
export type RegenStaleAction = 'keep_zero_system' | 'delete';

export function classifyRegenStaleRow(input: { hasManual: boolean }): RegenStaleAction {
  return input.hasManual ? 'keep_zero_system' : 'delete';
}

export const SYSTEM_FORECAST_UPDATE_KEYS = [
  'forecastDailyAvg',
  'baselineDailyAvg',
  'lifecycle',
  'confidenceLevel',
  'horizonFactors',
  'forecastProfileClass',
  'profileSegment',
  'horizonBand',
  'continuity12m',
  'cv12m',
  'forecastDailyP10',
  'forecastDailyP90',
  'forecastModel',
  'source',
  'updatedAt',
] as const;
```

- [ ] **Step 3: Collaboration changes**

1. `upsertForecastMonthlyRow` 已只 set 系统列 — 保持；加注释引用 `SYSTEM_FORECAST_UPDATE_KEYS`。
2. 当 `input.preserveCalibrations === true`（或 `existingVersionId` 且全量正式重算）：
   - **跳过** `purgeForecastVersionScope` / `purgeSkuForecastScopeForVersion`。
   - 生成过程收集 `touchedKeys: Set<string>`（`skuId::region::platform::year-month`）。
   - 结束后扫描版本内叶子行：不在 touched 且 `classify === delete` → DELETE；`keep_zero_system` → UPDATE `forecast_daily_avg='0'`（及 baseline 等系统列置 0），**保留 manual**。
3. 返回摘要字段：

```ts
regenSummary?: {
  updated: number;
  inserted: number;
  keptCalibratedStale: number;
  deletedStale: number;
  largeCalibrationGapSamples: number; // |sys-manual|/manual >= 0.5 且 manual>0
}
```

4. SI reshape 路径确认不写 `manual_daily_avg`（若有写入则改为系统列 only）。

- [ ] **Step 4: Run tests + Commit**

```bash
git add apps/web/server/lib/forecast-regen-preserve.ts apps/web/server/lib/forecast-regen-preserve.test.ts apps/web/server/lib/forecast-collaboration.ts
git commit -m "feat: regenerate forecast system values without clearing calibrations"
```

---

