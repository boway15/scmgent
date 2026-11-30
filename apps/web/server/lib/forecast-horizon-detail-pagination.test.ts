import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  paginateForecastDetailWindow,
  sliceHorizonItemsForDetailPage,
} from './forecast-horizon-detail-pagination.js';

describe('paginateForecastDetailWindow', () => {
  it('counts identity × month as total detail rows', () => {
    const window = paginateForecastDetailWindow({
      identityCount: 4531,
      monthCount: 6,
      page: 1,
      pageSize: 50,
    });
    assert.equal(window.total, 4531 * 6);
    assert.equal(window.identityOffset, 0);
    assert.equal(window.identityLimit, 9);
    assert.equal(window.firstIdentityMonthStart, 0);
    assert.equal(window.lastIdentityMonthEnd, 2); // rows 0..49 → identity 8 months 0..1
  });

  it('spans a mid-page that starts mid-identity', () => {
    const window = paginateForecastDetailWindow({
      identityCount: 10,
      monthCount: 6,
      page: 2,
      pageSize: 50,
    });
    // page1 takes 50 rows → offset 50 → identity 8 month 2
    assert.equal(window.identityOffset, 8);
    assert.equal(window.firstIdentityMonthStart, 2);
    assert.equal(window.identityLimit, 2); // identities 8..9 → 10 months left? 4+6=10, pageSize 50 so end=min(60,100)=60
    // total=60, end=60, last index 59 → identity 9 month 5 → lastIdentityMonthEnd=6
    assert.equal(window.lastIdentityMonthEnd, 6);
  });

  it('returns empty window past the end', () => {
    const window = paginateForecastDetailWindow({
      identityCount: 2,
      monthCount: 6,
      page: 3,
      pageSize: 50,
    });
    assert.equal(window.total, 12);
    assert.equal(window.identityLimit, 0);
  });
});

describe('sliceHorizonItemsForDetailPage', () => {
  it('trims first and last identity months on a single-identity page', () => {
    const items = [
      { id: 'a', months: ['m0', 'm1', 'm2', 'm3', 'm4', 'm5'] },
    ];
    const sliced = sliceHorizonItemsForDetailPage(items, {
      firstIdentityMonthStart: 2,
      lastIdentityMonthEnd: 5,
    });
    assert.deepEqual(sliced[0]?.months, ['m2', 'm3', 'm4']);
  });

  it('trims ends across multiple identities', () => {
    const items = [
      { id: 'a', months: ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'] },
      { id: 'b', months: ['b0', 'b1', 'b2', 'b3', 'b4', 'b5'] },
      { id: 'c', months: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'] },
    ];
    const sliced = sliceHorizonItemsForDetailPage(items, {
      firstIdentityMonthStart: 4,
      lastIdentityMonthEnd: 2,
    });
    assert.deepEqual(
      sliced.map((row) => row.months),
      [['a4', 'a5'], ['b0', 'b1', 'b2', 'b3', 'b4', 'b5'], ['c0', 'c1']],
    );
  });
});
