import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  attachAlertPlanningEnrichment,
  enrichmentFromPlanningView,
} from './alert-planning-enrichment.js';

describe('enrichmentFromPlanningView', () => {
  it('maps planning view fields and keeps forecast daily separate', () => {
    const enrich = enrichmentFromPlanningView(
      {
        avgDaily: 12,
        suggestedQty: 300,
        suggestedDate: '2026-12-01',
        planningDemandSource: 'demand_plan',
      },
      8.5,
    );
    assert.equal(enrich.forecastAvgDaily, 8.5);
    assert.equal(enrich.planningAvgDaily, 12);
    assert.equal(enrich.planningDemandSource, 'demand_plan');
    assert.equal(enrich.suggestedQty, 300);
    assert.equal(enrich.suggestedDate, '2026-12-01');
    assert.equal(enrich.suggestedTransfer, null);
  });

  it('allows forecast and planning daily to differ when demand plan is adopted', () => {
    const enrich = enrichmentFromPlanningView(
      {
        avgDaily: 20,
        suggestedQty: 100,
        planningDemandSource: 'demand_plan',
      },
      5,
    );
    assert.notEqual(enrich.forecastAvgDaily, enrich.planningAvgDaily);
    assert.equal(enrich.forecastAvgDaily, 5);
    assert.equal(enrich.planningAvgDaily, 20);
  });

  it('returns empty planning fields when view is null but keeps forecast', () => {
    const enrich = enrichmentFromPlanningView(null, 3);
    assert.equal(enrich.forecastAvgDaily, 3);
    assert.equal(enrich.planningAvgDaily, null);
    assert.equal(enrich.suggestedQty, null);
  });

  it('falls back to timeline.reorderDate for suggestedDate', () => {
    const enrich = enrichmentFromPlanningView(
      {
        avgDaily: 1,
        suggestedQty: 0,
        timeline: { reorderDate: '2026-11-15' },
      },
      null,
    );
    assert.equal(enrich.suggestedDate, '2026-11-15');
  });
});

describe('attachAlertPlanningEnrichment', () => {
  it('attaches by skuId with EMPTY fallback', () => {
    const bySku = new Map([
      [
        'sku-1',
        enrichmentFromPlanningView(
          { avgDaily: 2, suggestedQty: 40, planningDemandSource: 'forecast' },
          2,
        ),
      ],
    ]);
    const rows = attachAlertPlanningEnrichment(
      [
        { skuId: 'sku-1', code: 'A' },
        { skuId: 'sku-2', code: 'B' },
      ],
      bySku,
    );
    assert.equal(rows[0].suggestedQty, 40);
    assert.equal(rows[1].suggestedQty, null);
    assert.equal(rows[1].forecastAvgDaily, null);
  });
});
