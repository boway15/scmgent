import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  coverageDaysFromQtyStrict,
  effectiveShipDaysWithOpenTransit,
  resolveUnitAvgDaily,
  resolveUnitSupplyCoverage,
} from './alert-unit-supply-coverage.js';
import { addDaysIso } from './inventory-iso-date.js';

describe('coverageDaysFromQtyStrict', () => {
  it('returns null when avg is missing instead of 9999', () => {
    assert.equal(coverageDaysFromQtyStrict(192, null), null);
    assert.equal(coverageDaysFromQtyStrict(192, 0), null);
  });

  it('divides qty by avg daily', () => {
    const days = coverageDaysFromQtyStrict(192, 155 / 30);
    assert.ok(days != null && days > 30 && days < 50);
  });
});

describe('resolveUnitAvgDaily', () => {
  it('prefers forecast leaf daily over sales', () => {
    assert.equal(
      resolveUnitAvgDaily({
        unitForecastAvgDaily: 4.5,
        sales30d: 155,
        warehouseAvgDaily: 1,
      }),
      4.5,
    );
  });

  it('falls back to sales30/30 then warehouse avg', () => {
    assert.equal(resolveUnitAvgDaily({ sales30d: 150 }), 5);
    assert.equal(resolveUnitAvgDaily({ warehouseAvgDaily: 2.2 }), 2.2);
    assert.equal(resolveUnitAvgDaily({}), null);
  });
});

describe('resolveUnitSupplyCoverage', () => {
  it('links bandDays and stockoutDate from allocated pools', () => {
    const today = '2026-11-25';
    const avgDaily = 5;
    const cov = resolveUnitSupplyCoverage({
      localQty: 0,
      overseasQty: 155,
      inTransitQty: 192,
      avgDaily,
      today,
    });
    const expectedDays = 347 / 5;
    assert.ok(cov.bandDays != null && Math.abs(cov.bandDays - expectedDays) < 0.01);
    assert.equal(cov.stockoutDate, addDaysIso(today, Math.floor(expectedDays)));
    assert.ok(cov.inTransitDays != null && Math.abs(cov.inTransitDays - 192 / 5) < 0.01);
    assert.ok(cov.onHandTransitDays != null && Math.abs(cov.onHandTransitDays - 347 / 5) < 0.01);
  });

  it('returns nulls when any pool is null or avg missing', () => {
    assert.equal(
      resolveUnitSupplyCoverage({
        localQty: null,
        overseasQty: 10,
        inTransitQty: 10,
        avgDaily: 2,
        today: '2026-11-25',
      }).bandDays,
      null,
    );
    assert.equal(
      resolveUnitSupplyCoverage({
        localQty: 0,
        overseasQty: 100,
        inTransitQty: 50,
        avgDaily: null,
        today: '2026-11-25',
      }).onHandTransitDays,
      null,
    );
  });
});

describe('effectiveShipDaysWithOpenTransit', () => {
  it('keeps already_out when no open overseas/in-transit', () => {
    assert.deepEqual(
      effectiveShipDaysWithOpenTransit({
        confirmedShipDays: 0,
        overseasQty: 0,
        inTransitQty: 0,
        avgDaily: 5,
      }),
      { shipDays: 0, onHandAlreadyOut: false },
    );
  });

  it('replaces zero ship days when open transit/overseas remains', () => {
    const got = effectiveShipDaysWithOpenTransit({
      confirmedShipDays: 0,
      overseasQty: 100,
      inTransitQty: 50,
      avgDaily: 5,
    });
    assert.equal(got.onHandAlreadyOut, true);
    assert.ok(got.shipDays != null && got.shipDays > 0);
  });
});
