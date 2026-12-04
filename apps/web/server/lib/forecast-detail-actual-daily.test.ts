import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCurrentMonthActual,
  applyClosedMonthActual,
  closedMonthActualDailyAvg,
  closedMonthActualWindow,
  currentMonthActualDailyAvg,
  currentMonthActualIdentityKey,
  currentMonthActualWindow,
  detailActualDailyForMonth,
  qtyForSalesRegion,
  shanghaiYearMonthLabel,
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

describe('applyClosedMonthActual', () => {
  it('writes the month map for the matching identity', () => {
    const items = [
      { skuId: 'sku-1', platform: 'ALL', salesRegion: 'ALL' },
      { skuId: 'sku-2', platform: 'ALL', salesRegion: null },
    ];
    const values = new Map<string, Record<string, number | null>>([
      ['sku-1::ALL::ALL', { '2026-11': 12.5 }],
    ]);
    const applied = applyClosedMonthActual(items, values);
    assert.deepEqual(applied[0]?.closedMonthActualDailyAvg, { '2026-11': 12.5 });
    assert.deepEqual(applied[1]?.closedMonthActualDailyAvg, {});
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

describe('closedMonthActualWindow', () => {
  it('uses the full calendar month once the cutoff has moved into a later month', () => {
    assert.deepEqual(closedMonthActualWindow('2026-11', new Date('2026-12-03T04:00:00.000Z')), {
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      days: 30,
    });
  });

  it('stops at the sales cutoff when that cutoff is still inside the closed month', () => {
    assert.deepEqual(closedMonthActualWindow('2026-11', new Date('2026-12-01T04:00:00.000Z')), {
      fromDate: '2026-11-01',
      toDate: '2026-11-29',
      days: 29,
    });
  });

  it('returns null for the current month and future months', () => {
    const asOf = new Date('2026-12-03T04:00:00.000Z');
    assert.equal(closedMonthActualWindow('2026-12', asOf), null);
    assert.equal(closedMonthActualWindow('2027-01', asOf), null);
  });
});

describe('closedMonthActualDailyAvg', () => {
  it('divides closed-month qty by the settled days', () => {
    assert.equal(
      closedMonthActualDailyAvg({
        qtySold: 300,
        monthLabel: '2026-11',
        asOf: new Date('2026-12-03T04:00:00.000Z'),
      }),
      10,
    );
  });

  it('uses the shorter cutoff window at the start of the next month', () => {
    assert.equal(
      closedMonthActualDailyAvg({
        qtySold: 290,
        monthLabel: '2026-11',
        asOf: new Date('2026-12-01T04:00:00.000Z'),
      }),
      10,
    );
  });

  it('returns 0 when the month is closed and qty is 0', () => {
    assert.equal(
      closedMonthActualDailyAvg({
        qtySold: 0,
        monthLabel: '2026-11',
        asOf: new Date('2026-12-03T04:00:00.000Z'),
      }),
      0,
    );
  });

  it('returns null for the current month', () => {
    assert.equal(
      closedMonthActualDailyAvg({
        qtySold: 100,
        monthLabel: '2026-12',
        asOf: new Date('2026-12-03T04:00:00.000Z'),
      }),
      null,
    );
  });
});

describe('detailActualDailyForMonth', () => {
  const asOf = new Date('2026-11-23T04:00:00.000Z');

  it('keeps current-month actual only for the Shanghai business month', () => {
    assert.equal(shanghaiYearMonthLabel(asOf), '2026-11');
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2026-11',
        currentMonthActualDailyAvg: 19.16,
        asOf,
      }),
      19.16,
    );
  });

  it('shows the closed-month actual on a past forecast month', () => {
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2026-10',
        currentMonthActualDailyAvg: 19.16,
        closedMonthActualDailyAvg: 8.5,
        asOf,
      }),
      8.5,
    );
  });

  it('does not copy the current-month actual onto a past month', () => {
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2026-10',
        currentMonthActualDailyAvg: 19.16,
        asOf,
      }),
      null,
    );
  });

  it('returns null for future months even when the row carries a current-month value', () => {
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2026-12',
        currentMonthActualDailyAvg: 19.16,
        asOf,
      }),
      null,
    );
  });

  it('returns null when current-month qty is zero or missing', () => {
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2026-11',
        currentMonthActualDailyAvg: 0,
        asOf,
      }),
      null,
    );
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2026-11',
        currentMonthActualDailyAvg: null,
        asOf,
      }),
      null,
    );
  });
});
