import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDomesticSkuFact,
  inactiveDomesticOverview,
  isDomesticOverviewApplicable,
  summarizeDomesticSkuFacts,
} from './inventory-sales-domestic.js';

describe('buildDomesticSkuFact', () => {
  it('keeps network sales and drops zero qty', () => {
    const fact = buildDomesticSkuFact({
      skuId: 'sku-1',
      skuCode: 'SKU-001',
      productScope: 'goods',
      lifecycle: null,
      salesCountry: 'US',
      qtyDomesticUnshipped: 15,
      networkSales30d: 90,
    });
    assert.deepEqual(fact, {
      skuId: 'sku-1',
      skuCode: 'SKU-001',
      productScope: 'goods',
      lifecycle: null,
      salesCountry: 'US',
      qtyDomesticUnshipped: 15,
      networkSales30d: 90,
    });
    assert.equal(
      buildDomesticSkuFact({
        skuId: 'sku-0',
        skuCode: 'SKU-000',
        productScope: 'goods',
        lifecycle: '在售',
        salesCountry: null,
        qtyDomesticUnshipped: 0,
        networkSales30d: 90,
      }),
      null,
    );
  });
});

describe('summarizeDomesticSkuFacts', () => {
  it('weights cover by pieces and keeps zero-velocity qty out of the days', () => {
    const summary = summarizeDomesticSkuFacts([
      { qtyDomesticUnshipped: 30, networkSales30d: 30 },
      { qtyDomesticUnshipped: 10, networkSales30d: 60 },
      { qtyDomesticUnshipped: 8, networkSales30d: 0 },
    ]);
    assert.equal(summary.applicable, true);
    assert.equal(summary.qtySum, 48);
    assert.equal(summary.skuCount, 3);
    assert.equal(summary.withVelocitySkuCount, 2);
    assert.equal(summary.velocityQtySum, 40);
    assert.equal(summary.noVelocityQtySum, 8);
    assert.equal(summary.weightedCoverDays, (40 * 30) / 90);
    assert.equal(summary.medianCoverDays, 17.5);
  });

  it('uses the middle SKU as the median when the velocity count is odd', () => {
    const summary = summarizeDomesticSkuFacts([
      { qtyDomesticUnshipped: 10, networkSales30d: 30 },
      { qtyDomesticUnshipped: 20, networkSales30d: 30 },
      { qtyDomesticUnshipped: 90, networkSales30d: 30 },
    ]);
    assert.equal(summary.weightedCoverDays, 40);
    assert.equal(summary.medianCoverDays, 20);
    assert.equal(summary.velocityQtySum, 120);
    assert.equal(summary.noVelocityQtySum, 0);
  });

  it('returns null days when every domestic SKU has no sales', () => {
    const summary = summarizeDomesticSkuFacts([
      { qtyDomesticUnshipped: 4, networkSales30d: 0 },
    ]);
    assert.equal(summary.qtySum, 4);
    assert.equal(summary.skuCount, 1);
    assert.equal(summary.withVelocitySkuCount, 0);
    assert.equal(summary.velocityQtySum, 0);
    assert.equal(summary.noVelocityQtySum, 4);
    assert.equal(summary.weightedCoverDays, null);
    assert.equal(summary.medianCoverDays, null);
  });
});

describe('isDomesticOverviewApplicable', () => {
  it('turns off only for warehouse or fulfillment region', () => {
    assert.equal(isDomesticOverviewApplicable({}), true);
    assert.equal(isDomesticOverviewApplicable({ warehouseCodes: ['  '] }), true);
    assert.equal(isDomesticOverviewApplicable({ fulfillmentRegion: '' }), true);
    assert.equal(isDomesticOverviewApplicable({ warehouseCodes: ['US-EAST'] }), false);
    assert.equal(isDomesticOverviewApplicable({ fulfillmentRegion: 'EU' }), false);
    assert.equal(isDomesticOverviewApplicable({ fulfillmentRegion: ' OTHER ' }), false);
    assert.deepEqual(inactiveDomesticOverview(), {
      applicable: false,
      qtySum: null,
      skuCount: null,
      weightedCoverDays: null,
      medianCoverDays: null,
      velocityQtySum: null,
      noVelocityQtySum: null,
      withVelocitySkuCount: null,
    });
  });
});