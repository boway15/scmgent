import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateUpstreamGate,
  formatUpstreamGateSummary,
  shanghaiDayStartUtc,
  waitForUpstreamSourcesReady,
  type UpstreamTaskSnapshot,
} from './pipeline-upstream-gate.js';

function snap(
  taskName: string,
  status: UpstreamTaskSnapshot['status'],
): UpstreamTaskSnapshot {
  return { taskName, status, startedAt: new Date(), finishedAt: null };
}

describe('shanghaiDayStartUtc', () => {
  it('maps Shanghai midnight to UTC-8 hours', () => {
    assert.equal(shanghaiDayStartUtc('2026-12-02').toISOString(), '2026-12-01T16:00:00.000Z');
  });
});

describe('evaluateUpstreamGate', () => {
  it('returns ready when all upstream tasks succeeded', () => {
    const decision = evaluateUpstreamGate([
      snap('inventory_query_pull', 'success'),
      snap('transfer_detail_pull', 'success'),
      snap('inventory_turnover_pull', 'success'),
      snap('sales_daily_feishu_pull', 'success'),
    ]);
    assert.equal(decision.status, 'ready');
    assert.equal(decision.degradedSources.length, 0);
  });

  it('returns waiting when any task is still running', () => {
    const decision = evaluateUpstreamGate([
      snap('inventory_query_pull', 'success'),
      snap('transfer_detail_pull', 'running'),
      snap('inventory_turnover_pull', 'failed'),
      snap('sales_daily_feishu_pull', null),
    ]);
    assert.equal(decision.status, 'waiting');
    assert.deepEqual(decision.runningTasks, ['transfer_detail_pull']);
  });

  it('returns degraded when tasks are missing or failed', () => {
    const decision = evaluateUpstreamGate([
      snap('inventory_query_pull', 'success'),
      snap('transfer_detail_pull', 'failed'),
    ]);
    assert.equal(decision.status, 'degraded');
    assert.deepEqual(decision.degradedSources, [
      'transfer_detail_pull',
      'inventory_turnover_pull',
      'sales_daily_feishu_pull',
    ]);
  });
});

describe('waitForUpstreamSourcesReady', () => {
  it('polls while waiting then returns ready', async () => {
    let calls = 0;
    const result = await waitForUpstreamSourcesReady({
      now: new Date('2026-12-02T02:00:00.000Z'),
      maxWaitMs: 5_000,
      pollIntervalMs: 1,
      sleep: async () => undefined,
      loadSnapshots: async () => {
        calls += 1;
        if (calls < 3) {
          return [
            snap('inventory_query_pull', 'success'),
            snap('transfer_detail_pull', 'running'),
            snap('inventory_turnover_pull', 'success'),
            snap('sales_daily_feishu_pull', 'success'),
          ];
        }
        return [
          snap('inventory_query_pull', 'success'),
          snap('transfer_detail_pull', 'success'),
          snap('inventory_turnover_pull', 'success'),
          snap('sales_daily_feishu_pull', 'success'),
        ];
      },
    });
    assert.equal(result.status, 'ready');
    assert.ok(calls >= 3);
    assert.equal(result.businessDate, '2026-12-02');
  });

  it('degrades after timeout while still waiting', async () => {
    const result = await waitForUpstreamSourcesReady({
      now: new Date('2026-12-02T02:00:00.000Z'),
      maxWaitMs: 0,
      pollIntervalMs: 1,
      sleep: async () => undefined,
      loadSnapshots: async () => [
        snap('inventory_query_pull', 'running'),
        snap('transfer_detail_pull', 'success'),
        snap('inventory_turnover_pull', 'success'),
        snap('sales_daily_feishu_pull', 'success'),
      ],
    });
    assert.equal(result.status, 'degraded');
    assert.ok(result.degradedSources.includes('inventory_query_pull'));
  });
});

describe('formatUpstreamGateSummary', () => {
  it('formats ready and degraded summaries', () => {
    assert.equal(
      formatUpstreamGateSummary({
        status: 'ready',
        readyTasks: [],
        runningTasks: [],
        degradedSources: [],
        waitedMs: 1200,
        businessDate: '2026-12-02',
      }),
      'ready; waited=1s',
    );
    assert.equal(
      formatUpstreamGateSummary({
        status: 'degraded',
        readyTasks: [],
        runningTasks: [],
        degradedSources: ['sales_daily_feishu_pull'],
        waitedMs: 0,
        businessDate: '2026-12-02',
      }),
      'degraded:sales_daily_feishu_pull; waited=0s',
    );
  });
});
