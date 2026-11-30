import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveSalesWindowAsOf } from './inventory-sales-cube.js';
import {
  accumulateAlertSalesWindowRows,
  alertSalesWindowKey,
  pickAlertSalesWindow,
} from './alert-sales-windows.js';

describe('alert sales windows', () => {
  it('uses business-date minus 2 as the sales as-of cutoff', () => {
    assert.equal(resolveSalesWindowAsOf('2026-11-25'), '2026-11-23');
  });

  it('keys units by sku × region × platform', () => {
    assert.equal(alertSalesWindowKey('s1', 'us', 'amazon'), 's1::US::AMAZON');
  });

  it('merges channel aliases into platform and keeps region slices separate', () => {
    const { byUnit, bySku } = accumulateAlertSalesWindowRows([
      {
        skuId: 's1',
        region: 'US',
        channel: 'Amazon',
        sales7d: 10,
        sales14d: 20,
        sales30d: 30,
      },
      {
        skuId: 's1',
        region: 'US',
        channel: '亚马逊',
        sales7d: 2,
        sales14d: 3,
        sales30d: 4,
      },
      {
        skuId: 's1',
        region: 'US',
        channel: 'WAYFAIR',
        sales7d: 5,
        sales14d: 6,
        sales30d: 7,
      },
      {
        skuId: 's1',
        region: 'EU',
        channel: 'AMAZON',
        sales7d: 1,
        sales14d: 1,
        sales30d: 1,
      },
    ]);

    assert.deepEqual(byUnit.get('s1::US::AMAZON'), { sales7d: 12, sales14d: 23, sales30d: 34 });
    assert.deepEqual(byUnit.get('s1::US::WAYFAIR'), { sales7d: 5, sales14d: 6, sales30d: 7 });
    assert.deepEqual(byUnit.get('s1::EU::AMAZON'), { sales7d: 1, sales14d: 1, sales30d: 1 });
    assert.deepEqual(bySku.get('s1::::'), { sales7d: 18, sales14d: 30, sales30d: 42 });

    assert.deepEqual(
      pickAlertSalesWindow({ byUnit, bySku }, {
        skuId: 's1',
        fulfillmentRegion: 'US',
        platform: 'AMAZON',
      }),
      { sales7d: 12, sales14d: 23, sales30d: 34 },
    );
    assert.deepEqual(
      pickAlertSalesWindow({ byUnit, bySku }, {
        skuId: 's1',
        fulfillmentRegion: null,
        platform: null,
      }),
      { sales7d: 18, sales14d: 30, sales30d: 42 },
    );
  });
});
