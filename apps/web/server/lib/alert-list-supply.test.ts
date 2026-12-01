import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveAlertListSupply } from './alert-list-supply.js';

const lots = { local: 120, overseas: 40, inTransit: 15 };

describe('resolveAlertListSupply', () => {
  it('uses open lots, pending suggestion, and the alert stockout date', () => {
    const supply = resolveAlertListSupply({
      alertStockoutDate: '2026-10-03',
      hasOpenLots: true,
      lotPools: lots,
      suggestionQty: 80,
      metrics: {
        timelineSuggestedQty: 50,
        timelineStockoutDate: '2026-11-01',
      },
    });
    assert.deepEqual(supply, {
      localQty: 120,
      overseasQty: 40,
      inTransitQty: 15,
      futureNeedQty: 80,
      projectedStockoutDate: '2026-10-03',
      networkLocalQty: null,
      networkOverseasQty: null,
      networkInTransitQty: null,
      networkFutureNeedQty: null,
      networkAvgDaily: null,
      networkForecastDaily: null,
      turnoverSales7d: null,
      turnoverSales14d: null,
      turnoverSales30d: null,
      warehouseAvgDaily: null,
      unitForecastAvgDaily: null,
      unitForecastPeriodAvg: null,
      unitForecastShare: null,
      totalLeadDays: null,
      inTransitUndatedQty: 0,
      inTransitWithin45: 0,
      inTransitWithin60: 0,
      networkInTransitWithin45: 0,
      networkInTransitWithin60: 0,
      networkInTransitUndatedQty: 0,
      forecastProfileClass: null,
      forecastP90Daily: null,
      moq: 0,
      awaitingInboundQty: 0,
      coverageBasis: null,
    });
  });

  it('falls back to timeline gap and stockout date when the alert has neither', () => {
    const supply = resolveAlertListSupply({
      alertStockoutDate: null,
      hasOpenLots: true,
      lotPools: { local: 0, overseas: 0, inTransit: 0 },
      suggestionQty: null,
      metrics: {
        timelineSuggestedQty: 36,
        timelineStockoutDate: '2026-09-28T00:00:00.000Z',
      },
    });
    assert.equal(supply.futureNeedQty, 36);
    assert.equal(supply.projectedStockoutDate, '2026-09-28');
    assert.equal(supply.localQty, 0);
    assert.equal(supply.networkOverseasQty, null);
  });

  it('keeps Feishu turnover as network totals when this warehouse has no stock', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: false,
      lotPools: { local: 0, overseas: 0, inTransit: 0 },
      suggestionQty: null,
      metrics: {
        inventoryPosition: {
          qtyAvailable: 0,
          qtyInTransit: 0,
          qtyInProduction: 0,
        },
      },
      turnover: {
        供应商订单: '1440',
        海外仓在库: '691',
        调拨在途合计: '329',
        本月预测日均销量: '23',
        采购周期: '50',
        预计海外仓断货时间: '2026-10-09T00:00:00.000Z',
        '7天销量': '42',
        '14天销量': '88',
        '30天销量': '190',
      },
    });
    assert.equal(supply.localQty, 0);
    assert.equal(supply.overseasQty, 0);
    assert.equal(supply.inTransitQty, 0);
    assert.equal(supply.futureNeedQty, null);
    assert.equal(supply.projectedStockoutDate, null);
    assert.equal(supply.networkLocalQty, 1440);
    assert.equal(supply.networkOverseasQty, 691);
    assert.equal(supply.networkInTransitQty, 329);
    assert.equal(supply.networkFutureNeedQty, 1150);
    assert.equal(supply.networkAvgDaily, 23);
    assert.equal(supply.coverageBasis, 'turnover');
    assert.equal(supply.turnoverSales7d, 42);
    assert.equal(supply.turnoverSales14d, 88);
    assert.equal(supply.turnoverSales30d, 190);
  });

  it('prefers SKU open-lot pools over Feishu turnover for network totals', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: true,
      lotPools: { local: 0, overseas: 194, inTransit: 240 },
      networkLotPools: { local: 0, overseas: 194, inTransit: 240 },
      suggestionQty: null,
      metrics: null,
      turnover: {
        供应商订单: '1440',
        海外仓在库: '691',
        调拨在途合计: '329',
      },
    });
    assert.equal(supply.networkLocalQty, 0);
    assert.equal(supply.networkOverseasQty, 194);
    assert.equal(supply.networkInTransitQty, 240);
  });

  it('falls back to published forecast daily when turnover omits avg daily', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: false,
      lotPools: { local: 0, overseas: 0, inTransit: 0 },
      suggestionQty: null,
      metrics: null,
      turnover: {
        供应商订单: '10',
        海外仓在库: '20',
        调拨在途合计: '0',
      },
      publishedNetworkAvgDaily: 2,
    });
    assert.equal(supply.networkAvgDaily, 2);
    assert.equal(supply.networkForecastDaily, null);
    assert.equal(supply.coverageBasis, 'forecast');
  });

  it('prefers published forecast daily over turnover monthly average', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: false,
      lotPools: { local: 0, overseas: 0, inTransit: 0 },
      suggestionQty: null,
      metrics: null,
      turnover: {
        本月预测日均销量: '23',
        海外仓在库: '10',
      },
      publishedNetworkAvgDaily: 4,
      publishedForecastDaily: { '2026-09': 4, '2026-10': 9 },
    });
    assert.equal(supply.networkAvgDaily, 4);
    assert.deepEqual(supply.networkForecastDaily, { '2026-09': 4, '2026-10': 9 });
    assert.equal(supply.coverageBasis, 'forecast');
  });

  it('marks coverage basis as demand plan when the curve comes from an adopted plan', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: false,
      lotPools: { local: 0, overseas: 0, inTransit: 0 },
      suggestionQty: null,
      metrics: null,
      publishedNetworkAvgDaily: 6,
      publishedForecastDaily: { '2026-11': 6 },
      coverageFromDemandPlan: true,
    });
    assert.equal(supply.coverageBasis, 'demand_plan');
    assert.equal(supply.networkAvgDaily, 6);
  });

  it('reads double-encoded health metrics', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: false,
      lotPools: { local: 0, overseas: 0, inTransit: 0 },
      suggestionQty: null,
      metrics: JSON.stringify({
        timelineSuggestedQty: 12,
        timelineStockoutDate: '2026-12-01',
        inventoryPosition: { qtyAvailable: 4, qtyInTransit: 2, qtyInProduction: 1 },
      }),
    });
    assert.equal(supply.overseasQty, 4);
    assert.equal(supply.inTransitQty, 2);
    assert.equal(supply.localQty, 1);
    assert.equal(supply.futureNeedQty, 12);
    assert.equal(supply.projectedStockoutDate, '2026-12-01');
    assert.equal(supply.networkOverseasQty, null);
  });

  it('uses the health snapshot position when this warehouse has no open lots', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: false,
      lotPools: { local: 999, overseas: 999, inTransit: 999 },
      suggestionQty: null,
      metrics: {
        inventoryPosition: {
          qtyAvailable: 20,
          qtyInTransit: 8,
          qtyInProduction: 5,
          qtyConfirmedOpen: 3,
        },
      },
    });
    assert.equal(supply.overseasQty, 20);
    assert.equal(supply.inTransitQty, 8);
    assert.equal(supply.localQty, 8);
    assert.equal(supply.futureNeedQty, null);
    assert.equal(supply.projectedStockoutDate, null);
    assert.equal(supply.networkLocalQty, null);
  });

  it('keeps network totals but blanks unit qty when channel share is unavailable', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: true,
      lotPools: { local: 100, overseas: 200, inTransit: 30 },
      networkLotPools: { local: 100, overseas: 200, inTransit: 30 },
      suggestionQty: null,
      metrics: null,
      unitQtyUnavailable: true,
      inTransitWindow: { within45: 1, within60: 2, undated: 3 },
      networkInTransitWindow: { within45: 10, within60: 20, undated: 5 },
    });
    assert.equal(supply.localQty, null);
    assert.equal(supply.overseasQty, null);
    assert.equal(supply.inTransitQty, null);
    assert.equal(supply.inTransitUndatedQty, null);
    assert.equal(supply.networkLocalQty, 100);
    assert.equal(supply.networkOverseasQty, 200);
    assert.equal(supply.networkInTransitQty, 30);
    assert.equal(supply.networkInTransitUndatedQty, 5);
    assert.equal(supply.unitForecastAvgDaily, null);
  });

  it('passes through unitForecastAvgDaily from published leaf', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: true,
      lotPools: { local: 0, overseas: 10, inTransit: 5 },
      suggestionQty: null,
      metrics: null,
      unitForecastAvgDaily: 3.2,
    });
    assert.equal(supply.unitForecastAvgDaily, 3.2);
    assert.equal(supply.unitForecastPeriodAvg, null);
  });

  it('keeps a zero unit period average because zeros count', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: true,
      lotPools: { local: 0, overseas: 10, inTransit: 5 },
      suggestionQty: null,
      metrics: null,
      unitForecastPeriodAvg: 0,
    });
    assert.equal(supply.unitForecastPeriodAvg, 0);
  });

  it('keeps the awaiting-inbound total instead of the platform share', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: true,
      lotPools: { local: 2, overseas: 0, inTransit: 2 },
      suggestionQty: null,
      metrics: null,
      awaitingInboundQty: 806,
    });
    assert.equal(supply.localQty, 2);
    assert.equal(supply.awaitingInboundQty, 806);
  });

  it('fills unit futureNeed from forecast daily × lead when suggestion is missing', () => {
    const supply = resolveAlertListSupply({
      hasOpenLots: true,
      lotPools: { local: 0, overseas: 10, inTransit: 5 },
      suggestionQty: null,
      metrics: null,
      unitForecastAvgDaily: 4,
      totalLeadDays: 50,
    });
    assert.equal(supply.futureNeedQty, 200);
  });
});

describe('alertSupplyKey', () => {
  it('includes region and platform for region×channel rows', async () => {
    const { alertSupplyKey } = await import('./alert-list-supply.js');
    assert.equal(alertSupplyKey('sku1', 'US-WEST'), 'sku1::US-WEST');
    assert.equal(alertSupplyKey('sku1', null, 'US', 'amazon'), 'sku1::US::AMAZON');
    assert.equal(alertSupplyKey('sku1', null, 'US', 'AMAZON'), 'sku1::US::AMAZON');
    assert.notEqual(
      alertSupplyKey('sku1', null, 'US', 'AMAZON'),
      alertSupplyKey('sku1', null, 'US', 'WAYFAIR'),
    );
  });
});

