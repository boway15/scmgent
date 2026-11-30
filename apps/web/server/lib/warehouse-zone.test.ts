import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  classifyWarehouseZone,
  cubeWarehouseLabel,
  fulfillmentRegionForCubeWarehouse,
  resolveCubeSalesRegion,
  warehouseZoneByCode,
} from './warehouse-zone.js';

const csvPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../docs/samples/warehouse-fulfillment-region-map.csv',
);

describe('warehouse zone classification', () => {
  it('places the confirmed exceptions', () => {
    assert.equal(classifyWarehouseZone('HK-SLM美东芝加哥仓-转运仓')?.zoneCode, 'US-EAST');
    assert.equal(classifyWarehouseZone('HK-环世美国退件TL02仓-001-自发货')?.zoneCode, 'RETURN-SAMPLE');
    assert.equal(classifyWarehouseZone('HK-海外部样品仓')?.zoneCode, 'RETURN-SAMPLE');
    assert.equal(classifyWarehouseZone('HK-4PX法国巴黎仓-909849-自发货')?.zoneCode, 'DE');
    assert.equal(classifyWarehouseZone('HK-4PX法国巴黎仓-909849-自发货')?.fulfillmentRegion, 'EU');
    assert.equal(classifyWarehouseZone('HK-4PX澳洲仓-909849-自发货')?.fulfillmentRegion, 'EU');
    assert.equal(classifyWarehouseZone('HK-4PX日本仓-909849-自发货')?.zoneCode, 'DE');
    assert.equal(classifyWarehouseZone('HK-华贸加拿大多伦多TOR01仓-001-自发货')?.zoneCode, 'CA-OVERSEAS');
    assert.equal(classifyWarehouseZone('HK-4PX英国仓-909849-自发货')?.zoneCode, 'UK-OVERSEAS');
    assert.equal(classifyWarehouseZone('HK-FBA英国仓')?.zoneCode, 'PLATFORM-UK');
    assert.equal(classifyWarehouseZone('HK-FBA加拿大仓')?.zoneCode, 'PLATFORM-CA');
    assert.equal(classifyWarehouseZone('HK-FBA墨西哥仓')?.zoneCode, 'PLATFORM-EU');
    assert.equal(classifyWarehouseZone('HK-FBA墨西哥仓')?.fulfillmentRegion, 'EU');
    assert.equal(classifyWarehouseZone('HK-FBA巴西仓')?.zoneCode, 'PLATFORM-EU');
    assert.equal(classifyWarehouseZone('HK-FBA巴西仓')?.fulfillmentRegion, 'EU');
    assert.equal(classifyWarehouseZone('HK-FBA日本仓')?.fulfillmentRegion, 'EU');
    assert.equal(classifyWarehouseZone('HK-FBA低价商城仓')?.zoneCode, 'UNKNOWN');
    assert.equal(classifyWarehouseZone('HK-东莞仓')?.zoneCode, 'DOMESTIC-UNSHIPPED');
    assert.equal(classifyWarehouseZone('HK-ZZ国内样品仓')?.stockRole, 'domestic_unshipped');
    assert.equal(classifyWarehouseZone('SZ-在途仓')?.zoneCode, 'OCEAN-TRANSIT');
    assert.equal(classifyWarehouseZone('平台仓_美')?.zoneCode, 'PLATFORM-US');
    assert.equal(classifyWarehouseZone('平台仓_欧')?.zoneCode, 'PLATFORM-EU');
    assert.equal(classifyWarehouseZone('HK-西邮美东南GA4仓-001-自发货')?.zoneCode, 'US-SOUTHEAST');
    assert.equal(classifyWarehouseZone('HK-西邮美东新泽西NJ1仓-001-自发货')?.zoneCode, 'US-EAST');
    assert.equal(classifyWarehouseZone('全新未登记仓'), null);
  });

  it('classifies every warehouse in the master list', () => {
    const names = fs
      .readFileSync(csvPath, 'utf8')
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.split(',')[0]?.trim())
      .filter(Boolean);
    const counts = new Map<string, number>();
    for (const name of names) {
      const classified = classifyWarehouseZone(name);
      assert.ok(classified, name);
      assert.equal(warehouseZoneByCode(classified.zoneCode)?.stockRole, classified.stockRole);
      counts.set(classified.zoneCode, (counts.get(classified.zoneCode) ?? 0) + 1);
    }
    assert.equal(names.length, 195);
    assert.equal(counts.get('US-EAST'), 31);
    assert.equal(counts.get('US-WEST'), 44);
    assert.equal(counts.get('US-SOUTH'), 16);
    assert.equal(counts.get('US-SOUTHEAST'), 13);
    assert.equal(counts.get('DE'), 34);
    assert.equal(counts.get('CA-OVERSEAS'), 6);
    assert.equal(counts.get('UK-OVERSEAS'), 14);
    assert.equal(counts.get('PLATFORM-US'), 5);
    assert.equal(counts.get('PLATFORM-EU'), 10);
    assert.equal(counts.get('PLATFORM-UK'), 4);
    assert.equal(counts.get('PLATFORM-CA'), 1);
    assert.equal(counts.get('RETURN-SAMPLE'), 2);
    assert.equal(counts.get('DOMESTIC-UNSHIPPED'), 13);
    assert.equal(counts.get('OCEAN-TRANSIT'), 1);
    assert.equal(counts.get('UNKNOWN'), 1);
    assert.equal(counts.get('US-CENTRAL') ?? 0, 0);
  });
});

describe('cube sales region', () => {
  it('folds Mexico and Brazil into Europe and labels turnover zones', () => {
    assert.equal(resolveCubeSalesRegion('US', 'Amazon墨西哥'), 'EU');
    assert.equal(resolveCubeSalesRegion('BR', 'Amazon巴西'), 'EU');
    assert.equal(resolveCubeSalesRegion('MX', ''), 'EU');
    assert.equal(resolveCubeSalesRegion('US', 'Amazon美国'), 'US');
    assert.equal(resolveCubeSalesRegion(null, 'Amazon美国'), 'UNMAPPED');
    assert.equal(fulfillmentRegionForCubeWarehouse('US-EAST'), 'US');
    assert.equal(fulfillmentRegionForCubeWarehouse('DE'), 'EU');
    assert.equal(fulfillmentRegionForCubeWarehouse('PLATFORM-EU'), 'EU');
    assert.equal(fulfillmentRegionForCubeWarehouse('OVERSEAS'), 'OTHER');
    assert.equal(cubeWarehouseLabel('US-EAST'), '美东');
    assert.equal(cubeWarehouseLabel('PLATFORM-EU'), '平台仓_欧');
    assert.equal(cubeWarehouseLabel('OVERSEAS'), '未分仓');
  });
});
