import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findLatestFormalPublishedVersionId,
  pickLatestPublishedVersionPerSku,
  pickPublishedVersionStrategy,
  resolvePublishedSkuProfileSegment,
  resolveT99FallbackDiscountFromFactors,
  T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT,
} from './forecast-published-resolve.js';

describe('forecast-published-resolve', () => {
  it('pickLatestPublishedVersionPerSku uses latest publishedAt per sku', () => {
    const map = pickLatestPublishedVersionPerSku([
      { skuId: 'sku-a', versionId: 'v-old', publishedAt: new Date('2026-06-01T00:00:00.000Z') },
      { skuId: 'sku-a', versionId: 'v-new', publishedAt: new Date('2026-07-01T00:00:00.000Z') },
      { skuId: 'sku-b', versionId: 'v-only', publishedAt: new Date('2026-05-01T00:00:00.000Z') },
    ]);
    assert.equal(map.get('sku-a'), 'v-new');
    assert.equal(map.get('sku-b'), 'v-only');
  });

  it('pickLatestPublishedVersionPerSku ignores rows without publishedAt when newer exists', () => {
    const map = pickLatestPublishedVersionPerSku([
      { skuId: 'sku-a', versionId: 'v-null', publishedAt: null },
      { skuId: 'sku-a', versionId: 'v-dated', publishedAt: new Date('2026-07-01T00:00:00.000Z') },
    ]);
    assert.equal(map.get('sku-a'), 'v-dated');
  });

  it('resolveT99FallbackDiscountFromFactors defaults to legacy 0.6 when missing', () => {
    assert.equal(resolveT99FallbackDiscountFromFactors(null), T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT);
    assert.equal(
      resolveT99FallbackDiscountFromFactors({ recent30DailyAvg: 3 }),
      T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT,
    );
    assert.equal(
      resolveT99FallbackDiscountFromFactors({ t99FloorDiscount: 0 }),
      T99_PUBLISHED_FALLBACK_LEGACY_DISCOUNT,
    );
  });

  it('resolveT99FallbackDiscountFromFactors uses stored t99FloorDiscount when valid', () => {
    assert.equal(resolveT99FallbackDiscountFromFactors({ t99FloorDiscount: 0.8 }), 0.8);
    assert.equal(resolveT99FallbackDiscountFromFactors({ t99FloorDiscount: 0.6 }), 0.6);
  });

  it('resolvePublishedSkuProfileSegment shares monthly first-month AMAZON anchor', () => {
    assert.equal(
      resolvePublishedSkuProfileSegment([
        { forecastYear: 2026, month: 11, platform: 'ALL', profileSegment: null },
        { forecastYear: 2026, month: 11, platform: 'AMAZON', profileSegment: 'T1' },
        { forecastYear: 2026, month: 11, platform: 'SHOPIFY', profileSegment: 'T4A' },
        { forecastYear: 2026, month: 12, platform: 'AMAZON', profileSegment: 'T99' },
      ]),
      'T1',
    );
  });

  it('prefers single formal published version for all skus when present', () => {
    const map = pickPublishedVersionStrategy({
      formalPublishedVersionId: 'formal-dec',
      mosaicBySku: new Map([
        ['s1', 'old-a'],
        ['s2', 'old-b'],
      ]),
    });
    assert.equal(map.get('s1'), 'formal-dec');
    assert.equal(map.get('s2'), 'formal-dec');
  });

  it('falls back to mosaic when no formal published', () => {
    const map = pickPublishedVersionStrategy({
      formalPublishedVersionId: null,
      mosaicBySku: new Map([['s1', 'old-a']]),
    });
    assert.equal(map.get('s1'), 'old-a');
  });

  it('pickPublishedVersionStrategy mosaic fallback for skus missing from formal version', () => {
    const map = pickPublishedVersionStrategy({
      formalPublishedVersionId: 'formal-dec',
      mosaicBySku: new Map([
        ['s1', 'old-a'],
        ['s-new', 'old-mosaic'],
      ]),
      formalVersionSkuIds: new Set(['s1']),
      skuIds: ['s1', 's-new'],
    });
    assert.equal(map.get('s1'), 'formal-dec');
    assert.equal(map.get('s-new'), 'old-mosaic');
  });

  it('findLatestFormalPublishedVersionId picks max non-backtest start_month', () => {
    const now = new Date('2026-12-15T00:00:00.000Z');
    const id = findLatestFormalPublishedVersionId(
      [
        {
          id: 'backtest-oct',
          startMonth: '2026-10',
          publishedAt: new Date('2026-11-01T00:00:00.000Z'),
        },
        {
          id: 'formal-nov',
          startMonth: '2026-11',
          publishedAt: new Date('2026-11-20T00:00:00.000Z'),
        },
        {
          id: 'formal-dec',
          startMonth: '2026-12',
          publishedAt: new Date('2026-12-01T00:00:00.000Z'),
        },
      ],
      now,
    );
    assert.equal(id, 'formal-dec');
  });

  it('findLatestFormalPublishedVersionId tie-breaks by published_at on same start_month', () => {
    const now = new Date('2026-12-15T00:00:00.000Z');
    const id = findLatestFormalPublishedVersionId(
      [
        {
          id: 'formal-dec-a',
          startMonth: '2026-12',
          publishedAt: new Date('2026-12-01T00:00:00.000Z'),
        },
        {
          id: 'formal-dec-b',
          startMonth: '2026-12',
          publishedAt: new Date('2026-12-10T00:00:00.000Z'),
        },
      ],
      now,
    );
    assert.equal(id, 'formal-dec-b');
  });

  it('resolvePublishedSkuProfileSegment prefers non-T99 over ALL empty', () => {
    assert.equal(
      resolvePublishedSkuProfileSegment([
        { forecastYear: 2026, month: 10, platform: 'ALL', profileSegment: '' },
        { forecastYear: 2026, month: 10, platform: 'WALMART', profileSegment: 'T99' },
        { forecastYear: 2026, month: 10, platform: 'AMAZON', profileSegment: 'T2' },
      ]),
      'T2',
    );
  });
});
