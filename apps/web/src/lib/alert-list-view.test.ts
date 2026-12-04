import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatAlertAvgDaily,
  planningMetricExportValues,
  SKU_LIST_HEADER,
  WAREHOUSE_LIST_HEADER,
  skuListRowValues,
  warehouseListRowValues,
} from './alert-list-view.js';

const baseItem = {
  skuCode: 'SKU-1',
  action: 'order',
  priceReason: null,
  hasShippableLots: false,
  hasUnallocatedLocal: false,
  turnoverSales7d: 1,
  turnoverSales14d: 2,
  turnoverSales30d: 3,
  networkLocalQty: 10,
  networkInTransitQty: 5,
  networkOverseasQty: 20,
  networkBandDays: 30,
  networkOnHandTransitDays: 25,
  networkStockoutDate: '2026-12-01',
  demand150: 100,
  demand120: 80,
  demand90: 60,
  gap90: 10,
  gap120: 20,
  gap150: 30,
  orderWindowCovered: false,
  orderNow: true,
  orderByDate: '2026-11-20',
  orderQty: 50,
  shipNow: false,
  shipByDate: null,
  shipWindowCovered: false,
  localQty: 1,
  awaitingInboundQty: 12,
  inTransitQty: 2,
  overseasQty: 3,
  onHandCoverageDays: 4,
  inTransitCoverageDays: 5,
  warehouseOnHandTransitDays: 6,
  inTransitUndatedQty: 0,
  futureNeedQty: 7,
  projectedStockoutDate: '2026-11-10',
  networkFutureNeedQty: 8,
  bandDays: 9,
  fulfillmentRegion: 'US',
  platform: 'Amazon',
  unitForecastPeriodAvg: 3.5,
  unitForecastShare: 0.25,
  shipQty: 80,
  domesticUntransferredQty: 40,
  forecastAvgDaily: 1.25,
  planningAvgDaily: 2.5,
  coverageBasis: 'forecast',
  networkAvgDaily: 4,
  suggestedQty: 120,
} as Parameters<typeof skuListRowValues>[0];

describe('planning metric export', () => {
  it('formats avg daily with two fraction digits', () => {
    assert.equal(formatAlertAvgDaily(1.256), '1.26');
    assert.equal(formatAlertAvgDaily(null), '—');
  });

  it('exports forecast, suggested replenishment and ship qty as transfer qty', () => {
    assert.deepEqual(planningMetricExportValues(baseItem), ['1.25', '120', '-']);
    assert.deepEqual(
      planningMetricExportValues({ ...baseItem, shipQty: 100, shipWindowCovered: false, transferQty: 30 }),
      ['1.25', '120', '30'],
    );
  });

  it('includes planning group in SKU and warehouse headers', () => {
    const skuCover = SKU_LIST_HEADER.find((h) => h.label === '预计可售天数');
    const skuPlan = SKU_LIST_HEADER.find((h) => h.label === '规划（网络口径）');
    const whPlan = WAREHOUSE_LIST_HEADER.find((h) => h.label === '规划（区域口径）');
    assert.deepEqual(skuCover?.children, ['依据', '当期日均', '含工厂', '海外+在途', '预计断货']);
    assert.deepEqual(skuPlan?.children, ['预测日均', '建议备货', '建议调拨']);
    assert.deepEqual(whPlan?.children, ['预测日均', '建议备货', '建议调拨']);
    assert.equal(WAREHOUSE_LIST_HEADER.some((h) => h.label === '平台'), false);
  });

  it('appends planning metrics to SKU and warehouse rows', () => {
    const skuRow = skuListRowValues(baseItem);
    const whRow = warehouseListRowValues(baseItem);
    assert.equal(skuRow[8], '销售预测');
    assert.equal(skuRow[9], '4');
    assert.deepEqual(skuRow.slice(-3), ['1.25', '120', '-']);
    assert.equal(whRow[7], '12');
    assert.deepEqual(whRow.slice(-3), ['3.5', '30', '10']);
  });
});
