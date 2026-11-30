import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildXunjieRemark,
  emptyXunjieDraft,
  parseXunjieDraft,
  resolveXunjiePlatformKey,
  validateXunjieRow,
  xunjieDraftToExportRow,
} from './reorder-xunjie.js';

describe('reorder-xunjie', () => {
  it('maps known platforms and merges outsiders into amazon', () => {
    assert.equal(resolveXunjiePlatformKey('Shopify').key, 'shopifyQty');
    assert.equal(resolveXunjiePlatformKey('Shopify').outsideTemplate, false);
    const outside = resolveXunjiePlatformKey('TikTok');
    assert.equal(outside.key, 'amazonQty');
    assert.equal(outside.outsideTemplate, true);
  });

  it('builds remark with region and outside platform', () => {
    assert.equal(
      buildXunjieRemark({ fulfillmentRegion: '美西', outsidePlatform: 'TikTok' }),
      '区域:美西; 平台:TikTok 已并入亚马逊列',
    );
  });

  it('validates amazon or shopify qty', () => {
    const base = emptyXunjieDraft({ destWarehouse: 'HK-仓' });
    assert.ok(validateXunjieRow('SKU1', base));
    assert.equal(
      validateXunjieRow('SKU1', { ...base, amazonQty: 10 }),
      null,
    );
    assert.equal(
      validateXunjieRow('SKU1', { ...base, shopifyQty: 3, amazonQty: null }),
      null,
    );
  });

  it('parses metrics and exports row order', () => {
    const draft = parseXunjieDraft({
      xunjie: { amazonQty: 12, destWarehouse: 'WH', remark: '区域:美东' },
    });
    assert.equal(draft.amazonQty, 12);
    assert.equal(draft.shipMethod, '海运');
    const row = xunjieDraftToExportRow('ABC', draft);
    assert.equal(row[0], 'ABC');
    assert.equal(row[1], 12);
    assert.equal(row[9], '海运');
    assert.equal(row[11], '是');
    assert.equal(row[12], '否');
  });
});
