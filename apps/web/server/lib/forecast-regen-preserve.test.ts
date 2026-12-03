import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildForecastRegenTouchedKey,
  buildSystemOnlyForecastUpdate,
  classifyRegenStaleRow,
  isLargeCalibrationGap,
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

describe('buildSystemOnlyForecastUpdate', () => {
  it('rejects calibration fields', () => {
    assert.throws(
      () =>
        buildSystemOnlyForecastUpdate({
          forecastDailyAvg: '1',
          manualDailyAvg: '2',
        }),
      /manualDailyAvg/,
    );
  });

  it('keeps only system keys', () => {
    const patch = buildSystemOnlyForecastUpdate({
      forecastDailyAvg: '3',
      baselineDailyAvg: '2',
      extra: 'drop',
    });
    assert.deepEqual(patch, {
      forecastDailyAvg: '3',
      baselineDailyAvg: '2',
    });
  });
});

describe('buildForecastRegenTouchedKey', () => {
  it('formats sku region platform year-month', () => {
    assert.equal(
      buildForecastRegenTouchedKey({
        skuId: 'sku-1',
        salesRegion: 'US',
        platform: 'AMAZON',
        forecastYear: 2026,
        month: 8,
      }),
      'sku-1::US::AMAZON::2026-08',
    );
  });
});

describe('isLargeCalibrationGap', () => {
  it('flags relative gap >= 50% when manual positive', () => {
    assert.equal(isLargeCalibrationGap(10, 20), true);
    assert.equal(isLargeCalibrationGap(16, 20), false);
    assert.equal(isLargeCalibrationGap(5, 0), false);
  });
});