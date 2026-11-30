import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fulfillmentRegionFilterOptionsFromMaps } from './region-mapping.js';

describe('fulfillmentRegionFilterOptionsFromMaps', () => {
  it('uses warehouse map regions and always includes UNMAPPED, drops unused MX/BR', () => {
    const warehouses = new Map([
      ['US-EAST', 'US' as const],
      ['DE', 'EU' as const],
      ['UK-OVERSEAS', 'UK' as const],
      ['CA-OVERSEAS', 'CA' as const],
      ['OTHER-1', 'OTHER' as const],
    ]);
    assert.deepEqual(fulfillmentRegionFilterOptionsFromMaps({ warehouses }), [
      'US',
      'CA',
      'EU',
      'UK',
      'OTHER',
      'UNMAPPED',
    ]);
  });
});
