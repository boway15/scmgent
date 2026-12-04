import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeSchedule,
  listMisalignedDailyTimes,
  snapToCronQuarter,
} from './formatters.ts';

describe('exception-push schedule alignment helpers', () => {
  it('flags minutes outside :00/:15/:30/:45', () => {
    assert.deepEqual(listMisalignedDailyTimes('10:00, 16:48, 16:45'), ['16:48']);
    assert.deepEqual(listMisalignedDailyTimes(['09:00', '16:00']), []);
  });

  it('snaps down to previous quarter', () => {
    assert.equal(snapToCronQuarter('16:48'), '16:45');
    assert.equal(snapToCronQuarter('16:00'), '16:00');
    assert.equal(snapToCronQuarter('16:14'), '16:00');
  });

  it('describeSchedule warns for misaligned daily times', () => {
    const text = describeSchedule('daily_times', { times: ['10:00', '16:48'] });
    assert.match(text, /16:48/);
    assert.match(text, /\*\/15|未对齐/);
  });
});
