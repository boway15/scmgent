import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseFactoryLeadDays, parseLeadTimeProfileInput } from './lead-time-profiles.js';

describe('lead-time profile input', () => {
  it('normalizes optional text and accepts non-negative day values', () => {
    assert.deepEqual(
      parseLeadTimeProfileInput({
        merchantCode: ' M1 ',
        originLocation: ' Shenzhen ',
        destinationWarehouseCode: ' US-WEST ',
        transportMode: 'fcl',
        productionDays: 12,
        domesticDays: 2,
        bookingDays: 3,
        transitDays: 18,
        customsDays: 4,
        inboundDays: 1,
        leadTimeStdDev: 5,
        isDefault: true,
      }),
      {
        ok: true,
        value: {
          merchantCode: 'M1',
          originLocation: 'Shenzhen',
          destinationWarehouseCode: 'US-WEST',
          transportMode: 'fcl',
          productionDays: 12,
          domesticDays: 2,
          bookingDays: 3,
          transitDays: 18,
          customsDays: 4,
          inboundDays: 1,
          leadTimeStdDev: 5,
          isDefault: true,
          sourceSystem: null,
          externalId: null,
        },
      },
    );
  });

  it('rejects missing warehouse and invalid day values', () => {
    assert.deepEqual(
      parseLeadTimeProfileInput({
        destinationWarehouseCode: ' ',
        productionDays: -1,
      }),
      {
        ok: false,
        message: 'destinationWarehouseCode is required',
      },
    );

    assert.deepEqual(
      parseLeadTimeProfileInput({
        destinationWarehouseCode: 'US-WEST',
        transitDays: 1.5,
      }),
      {
        ok: false,
        message: 'transitDays must be a non-negative integer',
      },
    );
  });

  it('rejects a default profile whose days all add up to zero', () => {
    assert.deepEqual(
      parseLeadTimeProfileInput({
        destinationWarehouseCode: 'US-WEST',
        isDefault: true,
      }),
      {
        ok: false,
        message: '参与计算的交期合计必须大于 0',
      },
    );
  });

  it('accepts factory lead days in the 1 to 365 range', () => {
    assert.deepEqual(parseFactoryLeadDays(50), { ok: true, days: 50 });
    assert.deepEqual(parseFactoryLeadDays(0), {
      ok: false,
      message: '工厂交期须为 1 到 365 的整数天',
    });
    assert.deepEqual(parseFactoryLeadDays(1.5), {
      ok: false,
      message: '工厂交期须为 1 到 365 的整数天',
    });
  });

  it('rejects unsupported transport modes', () => {
    assert.deepEqual(
      parseLeadTimeProfileInput({
        destinationWarehouseCode: 'US-WEST',
        transportMode: 'sea',
      }),
      {
        ok: false,
        message: 'transportMode is invalid',
      },
    );
  });
});
