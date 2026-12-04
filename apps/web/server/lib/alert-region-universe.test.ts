import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifySupplementRegionRow,
  isSyntheticAlertId,
  makeSyntheticRegionAlertId,
  normalizeAlertRegionCode,
  parseRegionsFromSalesCountry,
  parseRegionsFromTurnoverShare,
  resolveRegionsForSku,
} from './alert-region-universe.js';
import type { SkuNetworkClassified } from './alert-sku-network-classify.js';
import type { AlertListSupply } from './alert-list-supply.js';
import type { AlertDecisionPolicy } from '../rules/runtime.js';

const DEFAULT_POLICY: AlertDecisionPolicy = {
  safetyStockDays: 20,
  singleCoverDays: 45,
  orderBufferDays: 20,
  shipSlackUrgentDays: 10,
  shipSlackNormalDays: 20,
  healthyMaxDays: 150,
  mildOverstockMaxDays: 180,
  overstockMaxDays: 300,
};

function makeSku(overrides: Partial<SkuNetworkClassified> = {}): SkuNetworkClassified {
  return {
    id: 'sku:11111111-1111-4111-8111-111111111111',
    skuId: '11111111-1111-4111-8111-111111111111',
    skuCode: 'SKU-TEST-01',
    skuName: '测试商品',
    warehouseCode: 'US01',
    action: 'healthy',
    level: 'l1',
    hasShippableLots: true,
    networkAction: 'healthy',
    networkPriceReason: null,
    shippingLeadDays: 35,
    networkCoverageDays: 140,
    networkOnHandTransitDays: 90,
    projectGroup: '猫爬架组',
    ...overrides,
  };
}

function makeSupply(overrides: Partial<AlertListSupply> = {}): AlertListSupply {
  return {
    localQty: 0,
    inTransitQty: 0,
    overseasQty: 0,
    networkLocalQty: 0,
    networkInTransitQty: 0,
    networkOverseasQty: 0,
    networkInTransitWithin45: 0,
    networkInTransitWithin60: 0,
    unitForecastAvgDaily: null,
    warehouseAvgDaily: null,
    networkForecastDaily: null,
    networkAvgDaily: null,
    forecastProfileClass: null,
    forecastP90Daily: null,
    totalLeadDays: null,
    ...overrides,
  };
}

test('synthetic alert id helpers distinguish real UUIDs from synthetic IDs', () => {
  const realUuid = '2a7e4f8c-91b2-4e77-8a3b-1c2d3e4f5a6b';
  const syntheticRegion = makeSyntheticRegionAlertId(realUuid, 'ca');
  assert.equal(syntheticRegion, `region:${realUuid}:CA`);
  assert.equal(isSyntheticAlertId(realUuid), false);
  assert.equal(isSyntheticAlertId(syntheticRegion), true);
  assert.equal(isSyntheticAlertId(`sku:${realUuid}`), true);
  assert.equal(isSyntheticAlertId('not-a-uuid'), true);
});

test('normalizeAlertRegionCode maps aliases and ignores ALL/empty', () => {
  assert.equal(normalizeAlertRegionCode('us'), 'US');
  assert.equal(normalizeAlertRegionCode(' CA '), 'CA');
  assert.equal(normalizeAlertRegionCode('MX'), 'EU');
  assert.equal(normalizeAlertRegionCode('br'), 'EU');
  assert.equal(normalizeAlertRegionCode('ALL'), null);
  assert.equal(normalizeAlertRegionCode(''), null);
  assert.equal(normalizeAlertRegionCode(null), null);
});

test('parseRegionsFromSalesCountry resolves controlled country tokens in REGION_ORDER', () => {
  assert.deepEqual(parseRegionsFromSalesCountry('美国'), ['US']);
  assert.deepEqual(parseRegionsFromSalesCountry('法国,德国'), ['EU']);
  assert.deepEqual(parseRegionsFromSalesCountry('美国、英国 / 加拿大'), ['US', 'UK', 'CA']);
  assert.deepEqual(parseRegionsFromSalesCountry('DE;IT;ES;UK'), ['EU', 'UK']);
  assert.deepEqual(parseRegionsFromSalesCountry('未知地区'), []);
  assert.deepEqual(parseRegionsFromSalesCountry(null), []);
});

test('parseRegionsFromTurnoverShare reads positive shares from turnoverSnapshot', () => {
  assert.deepEqual(
    parseRegionsFromTurnoverShare({
      turnoverSnapshot: { 美西: '70%', 德国: '30%', 美东: '0%' },
    }),
    ['US', 'EU'],
  );
  assert.deepEqual(
    parseRegionsFromTurnoverShare(
      JSON.stringify({ turnoverSnapshot: { 德国: '100%' } }),
    ),
    ['EU'],
  );
  assert.deepEqual(parseRegionsFromTurnoverShare({ turnoverSnapshot: { 美西: '0%' } }), []);
  assert.deepEqual(parseRegionsFromTurnoverShare(null), []);
});

test('resolveRegionsForSku applies 4-tier priority order cleanly', () => {
  // 1. 事实区域优先
  assert.deepEqual(
    resolveRegionsForSku({
      factRegions: ['UK', 'US'],
      encodingMeta: { turnoverSnapshot: { 德国: '100%' } },
      salesCountry: '加拿大',
    }),
    ['US', 'UK'],
  );
  // 2. 无事实区域时取周转销售占比
  assert.deepEqual(
    resolveRegionsForSku({
      factRegions: [],
      encodingMeta: { turnoverSnapshot: { 德国: '60%', 美西: '40%' } },
      salesCountry: '英国',
    }),
    ['US', 'EU'],
  );
  // 3. 无事实与周转占比时取 sales_country
  assert.deepEqual(
    resolveRegionsForSku({
      factRegions: [],
      encodingMeta: null,
      salesCountry: '美国,英国',
    }),
    ['US', 'UK'],
  );
  // 4. 全空兜底 UNMAPPED
  assert.deepEqual(
    resolveRegionsForSku({
      factRegions: [],
      encodingMeta: null,
      salesCountry: null,
    }),
    ['UNMAPPED'],
  );
});

test('classifySupplementRegionRow classifies healthy region with real region supply & forecast', () => {
  const row = classifySupplementRegionRow({
    sku: makeSku({ networkAction: 'price', level: 'l3' }),
    region: 'CA',
    regionCountForSku: 2,
    existingAlertId: null,
    supply: makeSupply({
      localQty: 200,
      inTransitQty: 100,
      overseasQty: 400,
      unitForecastAvgDaily: 5,
    }),
    sales30d: null,
    shippingLeadDays: 35,
    today: '2026-12-03',
    policy: DEFAULT_POLICY,
  });
  assert.equal(row.id, 'region:11111111-1111-4111-8111-111111111111:CA');
  assert.equal(row.fulfillmentRegion, 'CA');
  assert.equal(row.action, 'healthy');
  assert.equal(row.onHandCoverageDays, 80);
  assert.equal(row.coverageDays, 140);
});

test('classifySupplementRegionRow preserves real alert id when rescuing noise-dropped stockout alert', () => {
  const existingUuid = '99999999-8888-4777-8666-555555555555';
  const row = classifySupplementRegionRow({
    sku: makeSku({
      networkAction: 'price',
      networkPriceReason: 'already_out',
      level: 'l3',
      networkOnHandTransitDays: 0,
      networkCoverageDays: 0,
    }),
    region: 'US',
    regionCountForSku: 1,
    existingAlertId: existingUuid,
    supply: makeSupply(),
    sales30d: 0,
    shippingLeadDays: 35,
    today: '2026-12-03',
    policy: DEFAULT_POLICY,
  });
  assert.equal(row.id, existingUuid);
  assert.equal(row.action, 'price');
  assert.equal(row.priceReason, 'already_out');
  assert.equal(row.level, 'l3');
});

test('classifySupplementRegionRow marks multi-region zero-demand stocked region as confirmed_slow', () => {
  const row = classifySupplementRegionRow({
    sku: makeSku({ networkAction: 'healthy', level: 'l1' }),
    region: 'EU',
    regionCountForSku: 2,
    existingAlertId: null,
    supply: makeSupply({
      overseasQty: 120,
      warehouseAvgDaily: 0,
    }),
    sales30d: 0,
    shippingLeadDays: 35,
    today: '2026-12-03',
    policy: DEFAULT_POLICY,
  });
  assert.equal(row.fulfillmentRegion, 'EU');
  assert.equal(row.action, 'confirmed_slow');
  assert.equal(row.coverageDays, 9999);
});
