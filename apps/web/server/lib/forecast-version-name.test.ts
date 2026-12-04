import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBaselineDraftVersionName,
  formatForecastVersionSequenceName,
} from './forecast-version-label.js';
import {
  FORECAST_VERSION_NAME_MAX_LEN,
  FORECAST_VERSION_NO_MAX_LEN,
  clampDraftVersionName,
  isSafeForecastVersionNo,
} from './forecast-version.js';

describe('forecast draft version identity', () => {
  it('keeps yyyy-mm-NNN names short enough for version_name and readable as codes', () => {
    const name = formatForecastVersionSequenceName('2026-12', 12);
    assert.equal(name, '2026-12-012');
    assert.ok(name.length <= FORECAST_VERSION_NO_MAX_LEN);
    assert.ok(name.length <= FORECAST_VERSION_NAME_MAX_LEN);
  });

  it('documents that long project group labels exceed version_no varchar(50)', () => {
    const name = buildBaselineDraftVersionName({
      monthCount: 6,
      platform: 'ALL',
      projectGroup: 'Amazon项目6组-第二曲线-US-客厅-电视柜 TV Stands',
      now: new Date('2026-07-23T00:00:00.000Z'),
    });
    assert.ok(name.length > FORECAST_VERSION_NO_MAX_LEN);
    assert.equal(isSafeForecastVersionNo(name), false);
  });

  it('clamps draft version_name to column limit and keeps room for uniqueness suffix', () => {
    const long = `品类 ${'很长品类路径'.repeat(40)} · 2026-07-23`;
    const clamped = clampDraftVersionName(long);
    assert.ok(clamped.length <= FORECAST_VERSION_NAME_MAX_LEN);
    assert.ok(clamped.length < long.length);

    const withSuffix = clampDraftVersionName(`${long} · #2`);
    assert.ok(withSuffix.length <= FORECAST_VERSION_NAME_MAX_LEN);
    assert.match(withSuffix, /· #2$/);
  });

  it('accepts short DRAFT-* codes as version_no', () => {
    assert.equal(isSafeForecastVersionNo(`DRAFT-${Date.now()}`), true);
    assert.equal(isSafeForecastVersionNo('DRAFT-1783563749953'), true);
  });
});
