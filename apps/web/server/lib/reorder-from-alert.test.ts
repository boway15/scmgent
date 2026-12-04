import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildAlertStockingRemark,
  collapseAlertStockingInputs,
  isNetworkScopeSuggestion,
} from './reorder-from-alert.js';

describe('isNetworkScopeSuggestion', () => {
  it('treats null/empty region and platform as network scope', () => {
    assert.equal(isNetworkScopeSuggestion({}), true);
    assert.equal(isNetworkScopeSuggestion({ fulfillmentRegion: null, platform: null }), true);
    assert.equal(isNetworkScopeSuggestion({ fulfillmentRegion: '', platform: '  ' }), true);
  });

  it('rejects region or platform scoped suggestions', () => {
    assert.equal(
      isNetworkScopeSuggestion({ fulfillmentRegion: 'US', platform: null }),
      false,
    );
    assert.equal(
      isNetworkScopeSuggestion({ fulfillmentRegion: null, platform: 'Amazon' }),
      false,
    );
    assert.equal(
      isNetworkScopeSuggestion({ fulfillmentRegion: 'EU', platform: 'Shopify' }),
      false,
    );
  });
});

describe('buildAlertStockingRemark', () => {
  it('includes focused region and platform shares when added from region row', () => {
    const shares = new Map([
      [
        'US',
        [
          { platform: 'AMAZON', weight: 0.65 },
          { platform: 'WAYFAIR', weight: 0.35 },
        ],
      ],
    ]);
    const remark = buildAlertStockingRemark({ fulfillmentRegion: 'US', regionShares: shares });
    assert.ok(remark.includes('区域: US'));
    assert.ok(remark.includes('AMAZON 65%/WAYFAIR 35%'));
    assert.ok(remark.includes('库存共用'));
  });

  it('lists all regions and platform shares when added from network row', () => {
    const shares = new Map([
      ['US', [{ platform: 'AMAZON', weight: 0.6 }, { platform: 'WAYFAIR', weight: 0.4 }]],
      ['EU', [{ platform: 'AMAZON', weight: 1 }]],
    ]);
    const remark = buildAlertStockingRemark({ fulfillmentRegion: null, regionShares: shares });
    assert.ok(remark.includes('EU(AMAZON 100%)'));
    assert.ok(remark.includes('US(AMAZON 60%/WAYFAIR 40%)'));
    assert.ok(remark.includes('库存共用'));
  });

  it('includes stocking reason, health and suggested qty', () => {
    const remark = buildAlertStockingRemark({
      fulfillmentRegion: 'EU',
      regionShares: new Map([['EU', [{ platform: 'AMAZON', weight: 1 }]]]),
      reason: '库存概览加入备货 · EU 区域',
      suggestedQty: 48,
      healthStatus: 'red',
      coverageDays: 12.34,
      suggestedDate: '2026-12-03',
    });
    assert.ok(remark.includes('备货原因: 库存概览加入备货 · EU 区域'));
    assert.ok(remark.includes('建议备货 48'));
    assert.ok(remark.includes('健康: 红灯'));
    assert.ok(remark.includes('覆盖 12.3 天'));
    assert.ok(remark.includes('建议下单日 2026-12-03'));
    assert.ok(remark.includes('区域: EU'));
  });
});

describe('collapseAlertStockingInputs', () => {
  it('keeps one row per sku and uses network scope when several regions are selected', () => {
    const collapsed = collapseAlertStockingInputs([
      { skuId: 'a', fulfillmentRegion: 'US' },
      { skuId: 'a', fulfillmentRegion: 'eu' },
      { skuId: 'b', fulfillmentRegion: null },
      { skuId: '  ', fulfillmentRegion: 'US' },
    ]);
    assert.deepEqual(collapsed, [
      { skuId: 'a', fulfillmentRegion: null },
      { skuId: 'b', fulfillmentRegion: null },
    ]);
  });

  it('keeps the only selected region', () => {
    assert.deepEqual(collapseAlertStockingInputs([{ skuId: 'a', fulfillmentRegion: ' uk ' }]), [
      { skuId: 'a', fulfillmentRegion: 'UK' },
    ]);
  });
});
