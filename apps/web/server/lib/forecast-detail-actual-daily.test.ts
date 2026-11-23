import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCurrentMonthActual,
  currentMonthActualDailyAvg,
  currentMonthActualIdentityKey,
  currentMonthActualWindow,
  qtyForSalesRegion,
} from './forecast-detail-actual-daily.js';

describe('currentMonthActualWindow', () => {
  it('uses Shanghai business date minus 2 days inside the current month', () => {
    const window = currentMonthActualWindow(new Date('2026-11-23T04:00:00.000Z'));
    assert.deepEqual(window, { fromDate: '2026-11-01', toDate: '2026-11-21', days: 21 });
  });

  it('returns null when the cutoff is still in the previous month', () => {
    assert.equal(currentMonthActualWindow(new Date('2026-11-01T02:00:00.000Z')), null);
  });
});

describe('currentMonthActualDailyAvg', () => {
  it('divides month-to-date qty by elapsed days', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 210, asOf: new Date('2026-11-23T04:00:00.000Z') }),
      10,
    );
  });

  it('rounds half up to 2 decimals', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 1, asOf: new Date('2026-11-23T04:00:00.000Z') }),
      0.05,
    );
  });

  it('returns null when the cutoff is still in the previous month', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 10, asOf: new Date('2026-11-01T02:00:00.000Z') }),
      null,
    );
  });

  it('returns 0 when the window is open and qty is 0', () => {
    assert.equal(
      currentMonthActualDailyAvg({ qtySold: 0, asOf: new Date('2026-11-23T04:00:00.000Z') }),
      0,
    );
  });
});

describe('qtyForSalesRegion', () => {
  const points = [
    { qtySold: 10, salesRegion: 'US' },
    { qtySold: 3, salesRegion: 'eu' },
    { qtySold: 5, salesRegion: null },
  ];

  it('keeps only the requested region', () => {
    assert.equal(qtyForSalesRegion(points, 'us'), 10);
  });

  it('sums every region, including blank regions, for ALL', () => {
    assert.equal(qtyForSalesRegion(points, 'ALL'), 18);
    assert.equal(qtyForSalesRegion(points, ''), 18);
  });
});

describe('currentMonthActualIdentityKey', () => {
  it('normalizes region case and blank region', () => {
    assert.equal(
      currentMonthActualIdentityKey({ skuId: 'sku-1', platform: 'AMAZON', salesRegion: 'us' }),
      'sku-1::AMAZON::US',
    );
    assert.equal(
      currentMonthActualIdentityKey({ skuId: 'sku-1', platform: 'ALL', salesRegion: null }),
      'sku-1::ALL::ALL',
    );
  });
});

describe('applyCurrentMonthActual', () => {
  it('writes the matching value and null when the key is missing', () => {
    const items = [
      { skuId: 'sku-1', platform: 'AMAZON', salesRegion: 'us' },
      { skuId: 'sku-2', platform: 'ALL', salesRegion: null },
    ];
    const values = new Map<string, number | null>([['sku-1::AMAZON::US', 10]]);
    const applied = applyCurrentMonthActual(items, values);
    assert.equal(applied[0]?.currentMonthActualDailyAvg, 10);
    assert.equal(applied[1]?.currentMonthActualDailyAvg, null);
  });
});
