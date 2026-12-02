import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatDailyPipelineResultSummary,
  resolveStockAlertPipelineOptions,
} from './dailyInventoryPipeline.js';
import type { SkuHealthRow } from '../lib/inventory-health-service.js';

describe('formatDailyPipelineResultSummary', () => {
  it('includes ok/fail and second-level duration', () => {
    const summary = formatDailyPipelineResultSummary([
      { name: 'supply_lot_sync', success: true, summary: 'lots=1', durationMs: 6100 },
      { name: 'replenishment_forecast', success: false, error: 'boom', durationMs: 125_000 },
    ]);
    assert.equal(summary, 'supply_lot_sync:ok:6s; replenishment_forecast:fail:125s');
  });
});

describe('resolveStockAlertPipelineOptions', () => {
  const sampleHealth = [{ skuId: 'sku-1' }] as SkuHealthRow[];

  it('reuses health rows and skips snapshot write when replenishment succeeded', () => {
    const options = resolveStockAlertPipelineOptions(true, sampleHealth);
    assert.equal(options.skipSupplyLotSync, true);
    assert.equal(options.skipHealthSnapshotWrite, true);
    assert.equal(options.precomputedHealthRows, sampleHealth);
  });

  it('only skips supply lot sync when replenishment succeeded with empty health', () => {
    const options = resolveStockAlertPipelineOptions(true, []);
    assert.deepEqual(options, { skipSupplyLotSync: true });
  });

  it('falls back to independent stock alert when replenishment failed', () => {
    const options = resolveStockAlertPipelineOptions(false, sampleHealth);
    assert.deepEqual(options, {});
  });
});
