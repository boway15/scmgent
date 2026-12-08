import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCategoryTrendSeries,
  CATEGORY_TREND_CLIP_MAX,
  CATEGORY_TREND_CLIP_MIN,
  computeLikeForLikeCategoryTrend,
  createCategoryTrendContext,
  type CategoryTrendSalePoint,
} from './forecast-category-trend.js';

describe('forecast-category-trend (V4.2 同口径类目趋势)', () => {
  it('cross-year 3-month window compares [cap-2..cap] vs [cap-14..cap-12] like-for-like', () => {
    const res = computeLikeForLikeCategoryTrend(
      [
        // Prior-year window for cap 2026-01: 2024-11, 2024-12, 2025-01
        { skuId: 's1', year: 2024, month: 11, qty: 1000 },
        { skuId: 's1', year: 2024, month: 12, qty: 2000 },
        { skuId: 's1', year: 2025, month: 1, qty: 1000 },
        // Current window for cap 2026-01: 2025-11, 2025-12, 2026-01
        { skuId: 's1', year: 2025, month: 11, qty: 1200 },
        { skuId: 's1', year: 2025, month: 12, qty: 2400 },
        { skuId: 's1', year: 2026, month: 1, qty: 1200 },
        // Future month (2026-02) must be ignored
        { skuId: 's1', year: 2026, month: 2, qty: 99999 },
      ],
      2026,
      1,
    );
    assert.ok(res);
    assert.equal(res.rawRatio, 1.2);
    assert.equal(res.sampleQty, 4000);
  });

  it('excludes newly launched SKUs with zero prior-year sales from like-for-like YoY', () => {
    const cap = new Date('2026-05-31T00:00:00Z');
    const points: CategoryTrendSalePoint[] = [
      // Old SKU: flat YoY (10000 vs 10000)
      { skuId: 'old-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2025, month: 3, qty: 4000 },
      { skuId: 'old-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2025, month: 4, qty: 3000 },
      { skuId: 'old-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2025, month: 5, qty: 3000 },
      { skuId: 'old-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2026, month: 3, qty: 4000 },
      { skuId: 'old-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2026, month: 4, qty: 3000 },
      { skuId: 'old-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2026, month: 5, qty: 3000 },
      // New SKU: huge current sales but 0 in prior year -> MUST NOT inflate CAT_A YoY
      { skuId: 'new-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2026, month: 3, qty: 50000 },
      { skuId: 'new-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2026, month: 4, qty: 50000 },
      { skuId: 'new-1', category: 'CAT_A', projectGroup: 'PG1', station: 'US', year: 2026, month: 5, qty: 50000 },
    ];
    const series = buildCategoryTrendSeries({ points, capYear: 2026, capMonth: 5 });
    const ctx = createCategoryTrendContext({ historyCapEnd: cap, series });
    const resolved = ctx.resolve({ category: 'CAT_A', projectGroup: 'PG1', salesCountry: 'US' });
    assert.equal(resolved.level, 'category');
    assert.equal(resolved.rawRatio, 1);
    assert.equal(resolved.factor, 1);
    assert.equal(resolved.sampleQty, 10000);
  });

  it('applies shrinkage and strict [0.80, 1.20] clipping', () => {
    const cap = new Date('2026-05-31T00:00:00Z');
    const points: CategoryTrendSalePoint[] = [
      // CAT_UP: 2.0x YoY with huge volume -> clipped to 1.20
      { skuId: 'u1', category: 'CAT_UP', projectGroup: 'PG1', station: 'US', year: 2025, month: 5, qty: 500000 },
      { skuId: 'u1', category: 'CAT_UP', projectGroup: 'PG1', station: 'US', year: 2026, month: 5, qty: 1000000 },
      // CAT_DN: 0.4x YoY with huge volume -> clipped to 0.80 (different station EU so station doesn't pull)
      { skuId: 'd1', category: 'CAT_DN', projectGroup: 'PG2', station: 'EU', year: 2025, month: 5, qty: 500000 },
      { skuId: 'd1', category: 'CAT_DN', projectGroup: 'PG2', station: 'EU', year: 2026, month: 5, qty: 200000 },
    ];
    const series = buildCategoryTrendSeries({ points, capYear: 2026, capMonth: 5 });
    const ctx = createCategoryTrendContext({ historyCapEnd: cap, series, k: 5000 });
    const up = ctx.resolve({ category: 'CAT_UP', projectGroup: 'PG1', salesCountry: 'US' });
    assert.ok(up.factor <= CATEGORY_TREND_CLIP_MAX && up.factor >= 1.19, `expected ~1.20, got ${up.factor}`);

    const dn = ctx.resolve({ category: 'CAT_DN', projectGroup: 'PG2', salesCountry: 'DE' });
    assert.ok(dn.factor >= CATEGORY_TREND_CLIP_MIN && dn.factor <= 0.81, `expected ~0.80, got ${dn.factor}`);
  });

  it('falls back through hierarchy category -> project_group -> station -> flat', () => {
    const cap = new Date('2026-05-31T00:00:00Z');
    const points: CategoryTrendSalePoint[] = [
      { skuId: 'x1', category: 'EXISTING_CAT', projectGroup: 'PG_FALLBACK', station: 'US', year: 2025, month: 5, qty: 20000 },
      { skuId: 'x1', category: 'EXISTING_CAT', projectGroup: 'PG_FALLBACK', station: 'US', year: 2026, month: 5, qty: 22000 },
    ];
    const series = buildCategoryTrendSeries({ points, capYear: 2026, capMonth: 5 });
    const ctx = createCategoryTrendContext({ historyCapEnd: cap, series });

    const byPg = ctx.resolve({ category: 'MISSING_CAT', projectGroup: 'PG_FALLBACK', salesCountry: 'US' });
    assert.equal(byPg.level, 'project_group');
    assert.ok(byPg.factor > 1.0 && byPg.factor <= 1.2);

    const byStation = ctx.resolve({ category: 'MISSING_CAT', projectGroup: 'MISSING_PG', salesCountry: 'US' });
    assert.equal(byStation.level, 'station');
    assert.ok(byStation.factor > 1.0 && byStation.factor <= 1.2);

    const flat = ctx.resolve({ category: 'MISSING_CAT', projectGroup: 'MISSING_PG', salesCountry: 'DE' });
    assert.equal(flat.level, 'flat');
    assert.equal(flat.factor, 1);
  });
});
