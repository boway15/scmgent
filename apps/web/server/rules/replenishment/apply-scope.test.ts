import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coverDaysForWarehouses, enabledUnlessAnyOff } from './apply-scope.js';

describe('coverDaysForWarehouses', () => {
  it('uses the warehouse value when the region has one warehouse', () => {
    const out = coverDaysForWarehouses({ UK: 45 }, 30);
    assert.equal(out.coverDays, 45);
    assert.equal(out.mixed, false);
  });

  it('uses the shorter cover when warehouses disagree', () => {
    const out = coverDaysForWarehouses({ 'US-WEST': 45, 'US-EAST': 20 }, 30);
    assert.equal(out.coverDays, 20);
    assert.equal(out.mixed, true);
  });

  it('falls back when the unit has no warehouse', () => {
    assert.equal(coverDaysForWarehouses({}, 30).coverDays, 30);
  });
});

describe('enabledUnlessAnyOff', () => {
  it('stays on only when every warehouse is on', () => {
    assert.equal(enabledUnlessAnyOff([true, true], true), true);
    assert.equal(enabledUnlessAnyOff([true, false], true), false);
  });

  it('uses the fallback when there is no warehouse', () => {
    assert.equal(enabledUnlessAnyOff([], false), false);
    assert.equal(enabledUnlessAnyOff([], true), true);
  });
});
