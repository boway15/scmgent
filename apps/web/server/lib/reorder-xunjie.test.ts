import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aggregateSkuSuggestionsToXunjie,
  buildXunjieRemark,
  fallbackStockingRemark,
  defaultExpectedDeliveryFromLeadDays,
  emptyXunjieDraft,
  isProtectedManualSuggestion,
  parseXunjieDraft,
  resolveXunjiePlatformKey,
  validateXunjieRow,
  xunjieDraftToExportRow,
  XUNJIE_EXPORT_HEADERS,
} from './reorder-xunjie.js';

describe('reorder-xunjie', () => {
  it('maps listed platforms and keeps amazon on the total column', () => {
    assert.equal(resolveXunjiePlatformKey('Shopify').key, 'shopifyQty');
    assert.equal(resolveXunjiePlatformKey('Shopify').outsideTemplate, false);
    const amazon = resolveXunjiePlatformKey('Amazon');
    assert.equal(amazon.key, null);
    assert.equal(amazon.outsideTemplate, true);
    const outside = resolveXunjiePlatformKey('TikTok');
    assert.equal(outside.key, null);
    assert.equal(outside.outsideTemplate, true);
  });

  it('fills an empty remark with reason, region and platform', () => {
    assert.equal(
      fallbackStockingRemark({
        reason: '库存概览加入备货 · US 区域',
        fulfillmentRegion: 'US',
        platform: 'AMAZON',
      }),
      '备货原因: 库存概览加入备货 · US 区域；区域: US；平台: AMAZON',
    );
    assert.equal(fallbackStockingRemark({}), '');
  });

  it('builds remark without an amazon column', () => {
    assert.equal(
      buildXunjieRemark({ fulfillmentRegion: '美西', outsidePlatform: 'TikTok' }),
      '区域:美西; 平台:TikTok 数量记在亚马逊备货数量',
    );
  });

  it('defaults factory delivery date from lead days', () => {
    assert.equal(defaultExpectedDeliveryFromLeadDays(30, '2026-01-01'), '2026-01-31');
    assert.equal(defaultExpectedDeliveryFromLeadDays(null, '2026-01-01'), null);
  });

  it('allows non-amazon single-platform orders when amazon qty is 0', () => {
    const base = emptyXunjieDraft({ destWarehouse: 'HK-仓', sampleSealed: '否', isFree: '是' });
    assert.ok(validateXunjieRow('SKU1', 0, base));
    assert.equal(validateXunjieRow('SKU1', 0, { ...base, wayfairQty: 50 }), null);
    assert.equal(validateXunjieRow('SKU1', 10, { ...base, destWarehouse: '' })?.fields.includes('目的仓'), true);
    assert.equal(validateXunjieRow('SKU1', 10, base), null);
    assert.equal(
      validateXunjieRow('SKU1', 10, { ...base, sampleSealed: '' })?.fields.includes('是否封样'),
      true,
    );
  });

  it('aggregates multiple region rows for a SKU into main qty column with region and platform remark', () => {
    const agg = aggregateSkuSuggestionsToXunjie(
      [
        {
          skuId: 's1',
          skuCode: 'SKU-A',
          fulfillmentRegion: 'US',
          platform: null,
          warehouseCode: null,
          suggestedQty: 130,
          suggestedDate: '2026-12-08',
          healthStatus: 'red',
          coverageDays: 10,
          totalLeadDays: 50,
          latestOrderDays: 2,
          reason: 'US 区域合并覆盖不足',
          metrics: {
            triggerWarehouses: ['US-W1'],
            needsManualConfirm: true,
            demandGateFlags: ['wmape_fail'],
            platformShares: [
              { platform: 'AMAZON', weight: 0.7 },
              { platform: 'WAYFAIR', weight: 0.3 },
            ],
          },
        },
        {
          skuId: 's1',
          skuCode: 'SKU-A',
          fulfillmentRegion: 'EU',
          platform: null,
          warehouseCode: null,
          suggestedQty: 20,
          suggestedDate: '2026-12-15',
          healthStatus: 'yellow',
          coverageDays: 25,
          totalLeadDays: 45,
          latestOrderDays: 8,
          reason: 'EU 区域合并需备货',
          metrics: {
            triggerWarehouses: ['US-W1'],
            needsManualConfirm: false,
            demandGateFlags: [],
            platformShares: [{ platform: 'AMAZON', weight: 1 }],
          },
        },
      ],
      30,
      '2026-12-01',
    );
    // 所有区域建议量统一汇总至主备货数量列，其余平台列默认留空
    assert.equal(agg.suggestedQty, 150);
    assert.equal(agg.draft.wayfairQty, null);
    assert.equal(agg.draft.ebayQty, null);
    assert.equal(agg.platform, null);
    assert.equal(agg.draft.destWarehouse, 'US-W1');
    assert.equal(agg.draft.expectedDeliveryDate, '2026-12-31');
    assert.equal(agg.suggestedDate, '2026-12-08');
    assert.equal(agg.healthStatus, 'red');
    assert.equal(agg.needsManualConfirm, true);
    assert.ok(agg.draft.remark.includes('US=130(AMAZON 70%/WAYFAIR 30%)'));
    assert.ok(agg.draft.remark.includes('EU=20(AMAZON 100%)'));
    assert.ok(agg.draft.remark.includes('库存共用'));
    assert.ok(agg.draft.remark.includes('需复核(预测误差超标)'));
  });

  it('detects protected manual suggestions', () => {
    assert.equal(isProtectedManualSuggestion({ source: 'inventory_alerts' }), true);
    assert.equal(isProtectedManualSuggestion({ manuallyEdited: true }), true);
    assert.equal(isProtectedManualSuggestion({ source: 'replenishment_forecast' }), false);
  });

  it('exports the stocking sheet column order', () => {
    const draft = parseXunjieDraft({
      xunjie: {
        destWarehouse: 'WH',
        contractDate: '2026/10/30',
        overStandard: '是',
        newProduct: '新品首批',
        remark: '区域:美东',
        ebayQty: 2,
      },
    });
    assert.equal(draft.expectedDeliveryDate, '2026-10-30');
    assert.equal(draft.shipMethod, '海运');
    assert.equal(draft.sampleSealed, '是');
    assert.equal(draft.isFree, '是');
    const row = xunjieDraftToExportRow('ABC', 150, draft);
    assert.deepEqual(XUNJIE_EXPORT_HEADERS[0], '备货SKU');
    assert.equal(XUNJIE_EXPORT_HEADERS[1], '亚马逊备货数量*');
    assert.equal(XUNJIE_EXPORT_HEADERS[10], '合同期望交付日期');
    assert.equal(row[0], 'ABC');
    assert.equal(row[1], 150);
    assert.equal(row[2], 2);
    assert.equal(row[8], 'WH');
    assert.equal(row[9], '海运');
    assert.equal(row[10], '2026/10/30');
    assert.equal(row[11], '是');
    assert.equal(row[12], '是');
    assert.equal(row.length, XUNJIE_EXPORT_HEADERS.length);
  });
});
