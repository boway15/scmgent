import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ForecastVersionListItem, ForecastVersionStats } from './api.js';
import {
  formatForecastVersionListCounts,
  formatForecastVersionListMonthCount,
  isTransientGatewayError,
  mergeForecastVersionListWithStats,
  shouldLoadForecastListSecondaryQueries,
} from './forecast-version-utils.js';

describe('isTransientGatewayError', () => {
  it('treats Cloudflare HTML 502 on the baseline poll as retryable', () => {
    const error = new Error('HTTP 502: 网关超时，请稍后重试');
    assert.equal(isTransientGatewayError(error), true);
  });

  it('treats 504 and 524 HTML gateway pages as retryable', () => {
    assert.equal(isTransientGatewayError(new Error('HTTP 504: 网关超时，请稍后重试')), true);
    assert.equal(isTransientGatewayError(new Error('HTTP 524: 网关超时，请稍后重试')), true);
  });

  it('treats a dropped browser connection as retryable', () => {
    assert.equal(isTransientGatewayError(new TypeError('Failed to fetch')), true);
    assert.equal(isTransientGatewayError(new Error('网络连接失败，请稍后重试')), true);
  });

  it('does not retry an application JSON error', () => {
    assert.equal(isTransientGatewayError(new Error('HTTP 400: SKU 最多填写 20 个')), false);
    assert.equal(isTransientGatewayError(new Error('HTTP 502: 上游业务失败')), false);
    assert.equal(isTransientGatewayError(new Error('后台生成失败')), false);
  });
});

const emptyStats = (): ForecastVersionStats => ({
  forecastRowCount: 0,
  skuCount: 0,
  monthCount: 0,
  reviewPending: 0,
  reviewPendingSkuCount: 0,
  reviewCritical: 0,
  accuracyWmape: null,
});

function versionItem(
  overrides: Partial<ForecastVersionListItem> & Pick<ForecastVersionListItem, 'id'>,
): ForecastVersionListItem {
  return {
    versionNo: overrides.versionNo ?? 'V-1',
    versionName: overrides.versionName ?? 'V-1',
    status: overrides.status ?? 'draft',
    createdAt: overrides.createdAt ?? '2026-12-01T00:00:00.000Z',
    stats: overrides.stats ?? emptyStats(),
    ...overrides,
  };
}

describe('mergeForecastVersionListWithStats', () => {
  it('keeps meta rows immediately and marks stats pending until the stats page arrives', () => {
    const meta = [versionItem({ id: 'a', versionNo: 'A' }), versionItem({ id: 'b', versionNo: 'B' })];
    const merged = mergeForecastVersionListWithStats(meta, undefined);
    assert.equal(merged.length, 2);
    assert.equal(merged[0]?.statsPending, true);
    assert.equal(merged[1]?.statsPending, true);
    assert.equal(merged[0]?.versionNo, 'A');
  });

  it('overlays stats by version id without reordering the meta page', () => {
    const meta = [versionItem({ id: 'a' }), versionItem({ id: 'b' })];
    const statsPage = [
      versionItem({
        id: 'b',
        stats: { ...emptyStats(), skuCount: 20, forecastRowCount: 200, monthCount: 6 },
      }),
      versionItem({
        id: 'a',
        stats: { ...emptyStats(), skuCount: 10, forecastRowCount: 100, monthCount: 6 },
      }),
    ];
    const merged = mergeForecastVersionListWithStats(meta, statsPage);
    assert.deepEqual(
      merged.map((row) => ({
        id: row.id,
        pending: row.statsPending,
        sku: row.stats.skuCount,
        rows: row.stats.forecastRowCount,
      })),
      [
        { id: 'a', pending: false, sku: 10, rows: 100 },
        { id: 'b', pending: false, sku: 20, rows: 200 },
      ],
    );
  });
});

describe('forecast list secondary query gating', () => {
  it('waits until the meta list succeeds before enabling probe / latest-published', () => {
    assert.equal(shouldLoadForecastListSecondaryQueries(false), false);
    assert.equal(shouldLoadForecastListSecondaryQueries(true), true);
  });
});

describe('forecast list stats placeholders', () => {
  it('renders placeholders while stats are pending', () => {
    assert.equal(formatForecastVersionListCounts({ statsPending: true, stats: emptyStats() }), '…');
    assert.equal(
      formatForecastVersionListMonthCount({ statsPending: true, stats: emptyStats() }),
      '…',
    );
  });

  it('formats ready stats for the list cells', () => {
    assert.equal(
      formatForecastVersionListCounts({
        statsPending: false,
        stats: { ...emptyStats(), skuCount: 1234, forecastRowCount: 5678 },
      }),
      '1,234 / 5,678',
    );
    assert.equal(
      formatForecastVersionListMonthCount({
        statsPending: false,
        stats: { ...emptyStats(), monthCount: 6 },
      }),
      '6',
    );
    assert.equal(
      formatForecastVersionListMonthCount({
        statsPending: false,
        stats: { ...emptyStats(), monthCount: 0 },
      }),
      '-',
    );
  });
});
