import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detailActualDailyForMonth } from './forecast-detail-actual-display.js';

describe('detailActualDailyForMonth (frontend display)', () => {
  const asOf = new Date('2026-11-23T04:00:00.000Z');

  it('shows actual only for current Shanghai month', () => {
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

  it('hides actual on future months', () => {
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2027-04',
        currentMonthActualDailyAvg: 19.16,
        asOf,
      }),
      null,
    );
  });

  it('hides zero or missing sales', () => {
    assert.equal(
      detailActualDailyForMonth({
        monthLabel: '2026-11',
        currentMonthActualDailyAvg: 0,
        asOf,
      }),
      null,
    );
  });
});
