import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isLedgerInCooldown, isRuleDue } from './schedule.js';

describe('exception-push schedule', () => {
  it('interval due after minutes elapsed', () => {
    const now = new Date('2026-12-03T10:00:00+08:00');
    assert.equal(
      isRuleDue({
        scheduleType: 'interval',
        scheduleConfig: { minutes: 30 },
        lastRunAt: new Date('2026-12-03T09:20:00+08:00'),
        now,
      }),
      true,
    );
    assert.equal(
      isRuleDue({
        scheduleType: 'interval',
        scheduleConfig: { minutes: 30 },
        lastRunAt: new Date('2026-12-03T09:45:00+08:00'),
        now,
      }),
      false,
    );
  });

  it('cooldown blocks within window; zero hours means once-only; -1 means never cool', () => {
    const now = new Date('2026-12-03T12:00:00+08:00');
    assert.equal(
      isLedgerInCooldown({
        lastPushedAt: new Date('2026-12-03T10:00:00+08:00'),
        cooldownHours: 4,
        now,
      }),
      true,
    );
    assert.equal(
      isLedgerInCooldown({
        lastPushedAt: new Date('2026-12-03T07:00:00+08:00'),
        cooldownHours: 4,
        now,
      }),
      false,
    );
    assert.equal(
      isLedgerInCooldown({
        lastPushedAt: new Date('2026-12-01T00:00:00+08:00'),
        cooldownHours: 0,
        now,
      }),
      true,
    );
    assert.equal(
      isLedgerInCooldown({
        lastPushedAt: new Date('2026-12-03T11:59:00+08:00'),
        cooldownHours: -1,
        now,
      }),
      false,
    );
  });

  it('supports weekdaysOnly and simple cron expressions', () => {
    // 2026-12-05 is Saturday
    const sat = new Date('2026-12-05T09:00:00+08:00');
    assert.equal(
      isRuleDue({
        scheduleType: 'interval',
        scheduleConfig: { minutes: 30, weekdaysOnly: true },
        lastRunAt: null,
        now: sat,
      }),
      false,
    );

    // 2026-12-03 is Thursday 09:05 -> matches 0 9 * * 1-5 within 15m window
    const thu = new Date('2026-12-03T09:05:00+08:00');
    assert.equal(
      isRuleDue({
        scheduleType: 'cron',
        scheduleConfig: { cron: '0 9 * * 1-5' },
        lastRunAt: null,
        now: thu,
      }),
      true,
    );

    // Already ran at 09:01 today -> skip
    assert.equal(
      isRuleDue({
        scheduleType: 'cron',
        scheduleConfig: { cron: '0 9 * * 1-5' },
        lastRunAt: new Date('2026-12-03T09:01:00+08:00'),
        now: thu,
      }),
      false,
    );
  });

  it('daily_times: 16:15 cron tick still hits 16:00 slot; skips if already ran today', () => {
    const at1600Window = new Date('2026-12-30T16:14:59.930+08:00');
    assert.equal(
      isRuleDue({
        scheduleType: 'daily_times',
        scheduleConfig: { times: ['16:00'], weekdaysOnly: true },
        lastRunAt: new Date('2026-12-28T16:15:09+08:00'),
        now: at1600Window,
      }),
      true,
    );

    const at1615Late = new Date('2026-12-30T16:15:00.040+08:00');
    assert.equal(
      isRuleDue({
        scheduleType: 'daily_times',
        scheduleConfig: { times: ['16:00'], weekdaysOnly: true },
        lastRunAt: new Date('2026-12-28T16:15:09+08:00'),
        now: at1615Late,
      }),
      true,
    );

    assert.equal(
      isRuleDue({
        scheduleType: 'daily_times',
        scheduleConfig: { times: ['16:00'], weekdaysOnly: true },
        lastRunAt: new Date('2026-12-30T16:14:59+08:00'),
        now: at1615Late,
      }),
      false,
    );

    const beforeSlot = new Date('2026-12-30T15:59:59.943+08:00');
    assert.equal(
      isRuleDue({
        scheduleType: 'daily_times',
        scheduleConfig: { times: ['16:00'], weekdaysOnly: true },
        lastRunAt: new Date('2026-12-28T16:15:09+08:00'),
        now: beforeSlot,
      }),
      false,
    );
  });
});
