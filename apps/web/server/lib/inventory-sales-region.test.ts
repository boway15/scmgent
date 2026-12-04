import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildRegionSummaryForSku,
  fallbackRegionSummaryFromCubeRows,
  resolveRegionCollabStatus,
  toRegionSummaryDto,
} from './inventory-sales-region.js';

describe('buildRegionSummaryForSku', () => {
  it('aggregates US/EU cube rows with both on-hand and total cover days plus min/max range', () => {
    const facts = buildRegionSummaryForSku({
      skuId: 'sku-1',
      skuCode: 'SKU-001',
      cubeRows: [
        {
          warehouseCode: 'US-EAST',
          qtyAvailable: 10,
          qtyInTransit: 20,
          effectiveQty: 30,
          sales7d: 7,
          sales14d: 14,
          sales30d: 60,
          coverDays: 15,
        },
        {
          warehouseCode: 'US-WEST',
          qtyAvailable: 170,
          qtyInTransit: 40,
          effectiveQty: 210,
          sales7d: 7,
          sales14d: 14,
          sales30d: 60,
          coverDays: 105,
        },
        {
          warehouseCode: 'DE',
          qtyAvailable: 30,
          qtyInTransit: 30,
          effectiveQty: 60,
          sales7d: 5,
          sales14d: 10,
          sales30d: 30,
          coverDays: 60,
        },
      ],
      nativeByWarehouse: new Map([
        ['US-EAST', { qtyAvailable: 10, qtyInTransit: 20, qtyInProduction: 0 }],
        ['IN-PRODUCTION', { qtyAvailable: 0, qtyInTransit: 0, qtyInProduction: 500 }],
      ]),
      salesByRegion: [
        { region: 'US', sales7d: 14, sales14d: 28, sales30d: 120 },
        { region: 'EU', sales7d: 5, sales14d: 10, sales30d: 30 },
      ],
      totalLeadDaysByWarehouse: new Map([
        ['US-EAST', 60],
        ['US-WEST', 45],
        ['DE', 80],
      ]),
      defaultTotalLeadDays: 117,
    });

    assert.equal(facts.length, 2);
    const us = facts[0]!;
    assert.equal(us.region, 'US');
    assert.equal(us.warehouseCount, 2);
    // 不重复计入 nativeByWarehouse 中已在 cubeRows 里的 US-EAST，也不计入 IN-PRODUCTION
    assert.equal(us.qtyAvailable, 180);
    assert.equal(us.qtyInTransit, 60);
    assert.equal(us.effectiveQty, 240);
    assert.equal(us.sales30d, 120);
    assert.equal(us.avgDaily30d, 4);
    assert.equal(us.onHandCoverDays, 45);
    assert.equal(us.coverDays, 60);
    assert.equal(us.minWarehouseCoverDays, 15);
    assert.equal(us.minWarehouseCode, 'US-EAST');
    assert.equal(us.maxWarehouseCoverDays, 105);
    assert.equal(us.maxWarehouseCode, 'US-WEST');
    assert.equal(us.regionLeadDays, 60);
    assert.equal(us.stockSource, 'cube_rows');

    const eu = facts[1]!;
    assert.equal(eu.region, 'EU');
    assert.equal(eu.qtyAvailable, 30);
    assert.equal(eu.qtyInTransit, 30);
    assert.equal(eu.effectiveQty, 60);
    assert.equal(eu.onHandCoverDays, 30);
    assert.equal(eu.coverDays, 60);
    assert.equal(eu.regionLeadDays, 80);
  });

  it('supplements UK/CA native warehouses and keeps UNMAPPED sales separate in stable order', () => {
    const facts = buildRegionSummaryForSku({
      skuId: 'sku-2',
      skuCode: 'SKU-002',
      cubeRows: [
        {
          warehouseCode: 'US-EAST',
          qtyAvailable: 90,
          qtyInTransit: 0,
          effectiveQty: 90,
          sales7d: 7,
          sales14d: 14,
          sales30d: 30,
          coverDays: 90,
        },
      ],
      nativeByWarehouse: new Map([
        ['US-EAST', { qtyAvailable: 90, qtyInTransit: 0 }],
        ['UK-OVERSEAS', { qtyAvailable: 20, qtyInTransit: 40 }],
        ['PLATFORM-UK', { qtyAvailable: 10, qtyInTransit: 0 }],
        ['CA-OVERSEAS', { qtyAvailable: 15, qtyInTransit: 0 }],
      ]),
      salesByRegion: [
        { region: 'US', sales7d: 7, sales14d: 14, sales30d: 30 },
        { region: 'UK', sales7d: 10, sales14d: 20, sales30d: 60 },
        { region: 'UNMAPPED', sales7d: 2, sales14d: 4, sales30d: 12 },
      ],
      totalLeadDaysByWarehouse: new Map([
        ['US-EAST', 60],
        ['UK-OVERSEAS', 75],
      ]),
      defaultTotalLeadDays: 117,
    });

    assert.deepEqual(
      facts.map((f) => f.region),
      ['US', 'UK', 'CA', 'UNMAPPED'],
    );

    const uk = facts.find((f) => f.region === 'UK')!;
    assert.equal(uk.warehouseCount, 2);
    assert.equal(uk.qtyAvailable, 30);
    assert.equal(uk.qtyInTransit, 40);
    assert.equal(uk.effectiveQty, 70);
    assert.equal(uk.sales30d, 60);
    assert.equal(uk.avgDaily30d, 2);
    assert.equal(uk.onHandCoverDays, 15);
    assert.equal(uk.coverDays, 35);
    assert.equal(uk.stockSource, 'native_supplemented');
    assert.equal(uk.regionLeadDays, 75);

    const ca = facts.find((f) => f.region === 'CA')!;
    assert.equal(ca.effectiveQty, 15);
    assert.equal(ca.sales30d, 0);
    assert.equal(ca.coverDays, null);
    assert.equal(ca.onHandCoverDays, null);
    assert.equal(ca.stockSource, 'native_supplemented');

    const unmapped = facts.find((f) => f.region === 'UNMAPPED')!;
    assert.equal(unmapped.effectiveQty, 0);
    assert.equal(unmapped.sales30d, 12);
    assert.equal(unmapped.stockSource, 'sales_only');
    assert.equal(unmapped.regionLeadDays, null);
  });
});

describe('resolveRegionCollabStatus', () => {
  const base = {
    region: 'US',
    warehouseCount: 2,
    effectiveQty: 200,
    qtyInTransit: 50,
    sales30d: 60,
    avgDaily30d: 2,
    onHandCoverDays: 75,
    coverDays: 100,
    minWarehouseCoverDays: 80,
    regionLeadDays: 60,
    defaultLeadDays: 117,
    overstockThresholdDays: 180,
  };

  it('classifies each regional collaboration scenario', () => {
    assert.equal(resolveRegionCollabStatus(base), 'healthy');
    assert.equal(
      resolveRegionCollabStatus({ ...base, region: 'UNMAPPED', effectiveQty: 0 }),
      'unmapped_sales',
    );
    assert.equal(
      resolveRegionCollabStatus({ ...base, effectiveQty: 0, coverDays: 0, onHandCoverDays: 0 }),
      'stockout',
    );
    assert.equal(
      resolveRegionCollabStatus({ ...base, sales30d: 0, avgDaily30d: null, coverDays: null }),
      'no_velocity',
    );
    assert.equal(
      resolveRegionCollabStatus({ ...base, coverDays: 45 }),
      'tight',
    );
    assert.equal(
      resolveRegionCollabStatus({ ...base, coverDays: 100, minWarehouseCoverDays: 12 }),
      'imbalance',
    );
    assert.equal(
      resolveRegionCollabStatus({ ...base, coverDays: 100, onHandCoverDays: 10, qtyInTransit: 180 }),
      'onhand_tight',
    );
    assert.equal(
      resolveRegionCollabStatus({ ...base, coverDays: 210 }),
      'overstock',
    );
  });

  it('maps DTO and supports fallback aggregation from cube rows', () => {
    const dtos = fallbackRegionSummaryFromCubeRows({
      skuId: 'sku-3',
      skuCode: 'SKU-003',
      rows: [
        {
          warehouseCode: 'US-EAST',
          qtyAvailable: 10,
          qtyInTransit: 0,
          effectiveQty: 10,
          sales7d: 7,
          sales14d: 14,
          sales30d: 30,
          coverDays: 10,
        },
        {
          warehouseCode: 'US-WEST',
          qtyAvailable: 290,
          qtyInTransit: 0,
          effectiveQty: 290,
          sales7d: 7,
          sales14d: 14,
          sales30d: 30,
          coverDays: 290,
        },
      ],
      defaultLeadDays: 60,
      overstockThresholdDays: 180,
    });
    assert.equal(dtos.length, 1);
    const us = dtos[0]!;
    assert.equal(us.regionLabel, '美国');
    assert.equal(us.effectiveQty, 300);
    assert.equal(us.coverDays, 150);
    assert.equal(us.onHandCoverDays, 150);
    assert.equal(us.collabStatus, 'imbalance');

    const directDto = toRegionSummaryDto(
      {
        region: 'EU',
        warehouseCount: 1,
        qtyAvailable: 10,
        qtyInTransit: 190,
        effectiveQty: 200,
        sales7d: 7,
        sales14d: 14,
        sales30d: 30,
        avgDaily30d: 1,
        onHandCoverDays: 10,
        coverDays: 200,
        sellThrough30d: 30 / 230,
        minWarehouseCoverDays: 200,
        maxWarehouseCoverDays: 200,
        minWarehouseCode: 'DE',
        maxWarehouseCode: 'DE',
        regionLeadDays: 80,
        stockSource: 'cube_rows',
      },
      { defaultLeadDays: 117, overstockThresholdDays: 180 },
    );
    assert.equal(directDto.regionLabel, '欧洲');
    assert.equal(directDto.collabStatus, 'onhand_tight');
  });
});
