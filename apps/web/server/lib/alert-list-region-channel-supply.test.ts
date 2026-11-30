import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allocatePoolsByWeights,
  buildRegionSupplyPools,
  resolveUnitAllocatedSupply,
} from './alert-list-region-channel-supply.js';
import {
  IN_PRODUCTION_WAREHOUSE,
  UNALLOCATED_TRANSIT_WAREHOUSE,
} from './inventory-constants.js';
import type { RegionMappingTables } from './region-mapping.js';

const tables: Pick<RegionMappingTables, 'warehouses'> = {
  warehouses: new Map([
    ['US-WEST', 'US'],
    ['US-EAST', 'US'],
    ['DE-MAIN', 'EU'],
  ]),
};

describe('allocatePoolsByWeights', () => {
  it('conserves pool qty across channels (largest remainder)', () => {
    const pools = { local: 101, overseas: 50, inTransit: 10 };
    const weights = { AMAZON: 0.7, WAYFAIR: 0.3 };
    const amazon = allocatePoolsByWeights(pools, weights, 'AMAZON');
    const wayfair = allocatePoolsByWeights(pools, weights, 'WAYFAIR');
    assert.equal(amazon.local + wayfair.local, 101);
    assert.equal(amazon.overseas + wayfair.overseas, 50);
    assert.equal(amazon.inTransit + wayfair.inTransit, 10);
    assert.ok(amazon.local > wayfair.local);
  });
});

describe('buildRegionSupplyPools', () => {
  it('maps warehouses to regions and apportions shared pools by region demand', () => {
    const { byRegion } = buildRegionSupplyPools({
      warehouseSlices: [
        { warehouseCode: 'US-WEST', pools: { local: 0, overseas: 100, inTransit: 0 } },
        { warehouseCode: 'DE-MAIN', pools: { local: 0, overseas: 40, inTransit: 0 } },
        {
          warehouseCode: IN_PRODUCTION_WAREHOUSE,
          pools: { local: 30, overseas: 0, inTransit: 0 },
        },
        {
          warehouseCode: UNALLOCATED_TRANSIT_WAREHOUSE,
          pools: { local: 0, overseas: 0, inTransit: 20 },
        },
      ],
      tables,
      regionDemandWeights: { US: 3, EU: 1 },
    });
    const us = byRegion.get('US')!;
    const eu = byRegion.get('EU')!;
    assert.equal(us.pools.overseas, 100);
    assert.equal(eu.pools.overseas, 40);
    assert.equal(us.pools.local + eu.pools.local, 30);
    assert.equal(us.pools.inTransit + eu.pools.inTransit, 20);
    assert.ok(us.pools.local >= eu.pools.local);
    assert.ok(us.pools.inTransit >= eu.pools.inTransit);
  });
});

describe('resolveUnitAllocatedSupply', () => {
  it('returns null when channel share is empty', () => {
    const result = resolveUnitAllocatedSupply({
      regionPools: { local: 10, overseas: 20, inTransit: 5 },
      regionTransit: { within45: 1, within60: 2, undated: 3 },
      channelWeights: {},
      channelShareSource: 'empty',
      platform: 'AMAZON',
    });
    assert.equal(result, null);
  });

  it('splits region pools by channel so peers sum to region', () => {
    const regionPools = { local: 751, overseas: 919, inTransit: 40 };
    const weights = { AMAZON: 0.6, WAYFAIR: 0.4 };
    const amazon = resolveUnitAllocatedSupply({
      regionPools,
      regionTransit: { within45: 0, within60: 0, undated: 10 },
      channelWeights: weights,
      channelShareSource: 'forecast',
      platform: 'AMAZON',
    })!;
    const wayfair = resolveUnitAllocatedSupply({
      regionPools,
      regionTransit: { within45: 0, within60: 0, undated: 10 },
      channelWeights: weights,
      channelShareSource: 'forecast',
      platform: 'WAYFAIR',
    })!;
    assert.notEqual(amazon.pools.overseas, wayfair.pools.overseas);
    assert.equal(amazon.pools.local + wayfair.pools.local, 751);
    assert.equal(amazon.pools.overseas + wayfair.pools.overseas, 919);
    assert.equal(amazon.pools.inTransit + wayfair.pools.inTransit, 40);
    assert.equal(amazon.transit.undated + wayfair.transit.undated, 10);
  });
});
