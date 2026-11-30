import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  effectiveForecastExportHeaders,
  effectiveForecastMonths,
  effectiveForecastSeries,
  shiftYearMonth,
} from './effective-forecast-list.js';

describe('effective forecast series', () => {
  it('builds six month columns from the business month', () => {
    assert.deepEqual(effectiveForecastMonths('2026-11-30'), [
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
      '2027-03',
      '2027-04',
    ]);
    assert.equal(shiftYearMonth('2026-11', 2), '2027-01');
  });

  it('uses the business month as current daily and the last three positive months as the tail', () => {
    const map = new Map<string, number>([
      ['2026-11', 20],
      ['2026-12', 40],
      ['2027-01', 60],
      ['2027-02', 30],
    ]);
    const series = effectiveForecastSeries(map, effectiveForecastMonths('2026-11-30'));
    assert.equal(series.currentDaily, 20);
    assert.equal(series.values[0], 20);
    assert.equal(series.values[1], 40);
    assert.equal(series.values[3], 30);
    assert.equal(series.values[4], null);
    assert.equal(series.tailDaily, 43.33);
  });

  it('puts region and platform columns only on the leaf export', () => {
    const months = ['2026-11', '2026-12'];
    assert.deepEqual(effectiveForecastExportHeaders('network', months).slice(0, 4), [
      'SKU',
      '名称',
      '版本',
      '发布时间',
    ]);
    assert.deepEqual(effectiveForecastExportHeaders('leaf', months).slice(0, 6), [
      'SKU',
      '名称',
      '区域',
      '平台',
      '版本',
      '发布时间',
    ]);
  });
});
