import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasCalibrationClearScope,
  horizonFiltersToCalibrationClear,
} from './forecast-calibration-clear.js';

describe('horizonFiltersToCalibrationClear', () => {
  it('does not map pendingCalibration to profileSegment T99', () => {
    assert.equal(
      horizonFiltersToCalibrationClear({ pendingCalibration: true }),
      undefined,
    );
    assert.equal(
      horizonFiltersToCalibrationClear({
        pendingCalibration: true,
        profileSegment: 'T1',
      })?.profileSegment,
      'T1',
    );
  });

  it('maps explicit profileSegment for filtered clear', () => {
    assert.deepEqual(horizonFiltersToCalibrationClear({ profileSegment: 'T2' }), {
      profileSegment: 'T2',
    });
  });
});

describe('hasCalibrationClearScope', () => {
  it('is false when only pendingCalibration is set', () => {
    assert.equal(hasCalibrationClearScope({ pendingCalibration: true }), false);
  });

  it('is true when sku filter is set', () => {
    assert.equal(hasCalibrationClearScope({ skuCode: 'ABC' }), true);
  });
});