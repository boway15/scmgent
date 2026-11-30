import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SCHEDULED_TASKS } from '../../src/lib/scheduled-tasks.js';
import {
  activeTaskRunIdsSnapshot,
  forecastSlotHolder,
  isProcessStopping,
  markProcessStopping,
  releaseForecastSlot,
  resetTaskRunLifecycleForTests,
  trackTaskRun,
  tryAcquireForecastSlot,
  untrackTaskRun,
} from './task-run-lifecycle.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('forecast slot', () => {
  beforeEach(() => {
    resetTaskRunLifecycleForTests();
  });

  it('blocks a second replenishment while the daily pipeline holds the slot', () => {
    assert.equal(tryAcquireForecastSlot('daily_inventory_pipeline'), true);
    assert.equal(tryAcquireForecastSlot('replenishment_forecast'), false);
    assert.equal(forecastSlotHolder(), 'daily_inventory_pipeline');
    releaseForecastSlot();
    assert.equal(tryAcquireForecastSlot('replenishment_forecast'), true);
  });
});

describe('active task runs', () => {
  beforeEach(() => {
    resetTaskRunLifecycleForTests();
  });

  it('tracks only the current process and clears on untrack', () => {
    trackTaskRun('run-1');
    trackTaskRun('run-2');
    assert.deepEqual(activeTaskRunIdsSnapshot().sort(), ['run-1', 'run-2']);
    untrackTaskRun('run-1');
    assert.deepEqual(activeTaskRunIdsSnapshot(), ['run-2']);
  });

  it('marks the process stopping so a late finish does not overwrite an interrupt', () => {
    assert.equal(isProcessStopping(), false);
    markProcessStopping();
    assert.equal(isProcessStopping(), true);
  });
});

describe('replenishment schedule', () => {
  it('keeps Monday replenishment out of the active crontab', () => {
    const crontab = readFileSync(join(repoRoot, 'deploy/cron/crontab'), 'utf8');
    const active = crontab
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    assert.equal(
      active.some((line) => line.includes('replenishment-forecast')),
      false,
    );
  });

  it('shows replenishment as part of the daily pipeline, not a separate Monday cron', () => {
    const task = SCHEDULED_TASKS.find((item) => item.id === 'replenishment_forecast');
    assert.ok(task);
    assert.match(task.cronLabel, /已并入每日流水线/);
    assert.doesNotMatch(task.cronLabel, /每周一 09:00/);
  });
});
