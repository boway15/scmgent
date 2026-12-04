import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBaselineDraftVersionName,
  formatForecastVersionSequenceName,
  nextForecastVersionSequence,
  parseBaselinePlatformFromVersionName,
  parseForecastVersionSequenceName,
  planForecastVersionSequenceRenames,
} from './forecast-version-label.js';

describe('forecast-version-label sequence names', () => {
  it('formats yyyy-mm-NNN names', () => {
    assert.equal(formatForecastVersionSequenceName('2026-12', 1), '2026-12-001');
    assert.equal(formatForecastVersionSequenceName('2026-12', 12), '2026-12-012');
    assert.equal(formatForecastVersionSequenceName('2026-01', 999), '2026-01-999');
  });

  it('parses sequence names and ignores legacy labels', () => {
    assert.deepEqual(parseForecastVersionSequenceName('2026-12-001'), {
      startMonth: '2026-12',
      sequence: 1,
    });
    assert.equal(parseForecastVersionSequenceName('6 个月 · 全平台 · 全量 SKU · 2026-07-06'), null);
    assert.equal(parseForecastVersionSequenceName('2026-12-1'), null);
  });

  it('allocates next sequence within the same start month', () => {
    assert.equal(nextForecastVersionSequence([], '2026-12'), 1);
    assert.equal(
      nextForecastVersionSequence(['2026-12-001', '2026-11-003', 'legacy'], '2026-12'),
      2,
    );
    assert.equal(
      nextForecastVersionSequence(['2026-12-001', '2026-12-007'], '2026-12'),
      8,
    );
  });

  it('plans historical renames by start month and createdAt', () => {
    const plans = planForecastVersionSequenceRenames([
      {
        id: 'b',
        versionName: '6 个月 · 全平台 · 全量 SKU · 2026-11-04',
        startMonth: '2026-11',
        createdAt: '2026-11-04T00:00:00.000Z',
      },
      {
        id: 'a',
        versionName: '旧名 A',
        startMonth: '2026-11',
        createdAt: '2026-11-03T00:00:00.000Z',
      },
      {
        id: 'c',
        versionName: '2026-12-001',
        startMonth: '2026-12',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ]);
    assert.deepEqual(
      plans.map((p) => ({ id: p.id, newName: p.newName, changed: p.changed })),
      [
        { id: 'a', newName: '2026-11-001', changed: true },
        { id: 'b', newName: '2026-11-002', changed: true },
        { id: 'c', newName: '2026-12-001', changed: false },
      ],
    );
  });
});

describe('forecast-version-label legacy helpers', () => {
  it('builds readable draft labels for common generation scopes', () => {
    const now = new Date('2026-07-06T10:00:00.000Z');
    assert.equal(
      buildBaselineDraftVersionName({ monthCount: 6, platform: 'ALL', now }),
      '6 个月 · 全平台 · 全量 SKU · 2026-07-06',
    );
    assert.equal(
      buildBaselineDraftVersionName({ monthCount: 3, platform: 'AMAZON', now }),
      '3 个月 · 亚马逊 · 全量 SKU · 2026-07-06',
    );
    assert.equal(
      buildBaselineDraftVersionName({
        monthCount: 6,
        platform: 'ALL',
        projectGroup: '项目1组',
        now,
      }),
      '6 个月 · 全平台 · 项目组 项目1组 · 2026-07-06',
    );
    assert.equal(
      buildBaselineDraftVersionName({
        monthCount: 6,
        platform: 'AMAZON',
        skuCode: 'abc-123',
        now,
      }),
      '6 个月 · 亚马逊 · 单 SKU ABC-123 · 2026-07-06',
    );
    assert.equal(
      buildBaselineDraftVersionName({
        monthCount: 6,
        platform: 'ALL',
        skuCode: 'abc-1, def-2',
        now,
      }),
      '6 个月 · 全平台 · SKU ABC-1、DEF-2 · 2026-07-06',
    );
    assert.equal(
      buildBaselineDraftVersionName({
        monthCount: 6,
        platform: 'ALL',
        projectGroups: ['项目1组', '项目2组'],
        now,
      }),
      '6 个月 · 全平台 · 项目组 项目1组、项目2组 · 2026-07-06',
    );
    const longName = buildBaselineDraftVersionName({
      monthCount: 6,
      platform: 'ALL',
      projectGroups: [
        'Amazon项目6组-第二曲线-US-客厅-电视柜 TV Stands',
        'Amazon项目7组-第二曲线-US-卧室-床头柜 Nightstands',
      ],
      now,
    });
    assert.match(longName, /等2个/);
    assert.match(longName, /2026-07-06$/);
  });

  it('parses generation platform from auto version names', () => {
    assert.equal(
      parseBaselinePlatformFromVersionName('6 个月 · 亚马逊 · 全量 SKU · 2026-07-06'),
      'AMAZON',
    );
    assert.equal(
      parseBaselinePlatformFromVersionName('6 个月 · Wayfair · 全量 SKU · 2026-07-06'),
      'WAYFAIR',
    );
    assert.equal(
      parseBaselinePlatformFromVersionName('6 个月 · 其他 · 全量 SKU · 2026-07-06'),
      'UNKNOWN',
    );
    assert.equal(
      parseBaselinePlatformFromVersionName('6 个月 · 全平台 · 全量 SKU · 2026-07-06'),
      null,
    );
    assert.equal(parseBaselinePlatformFromVersionName('DRAFT-123'), null);
    assert.equal(parseBaselinePlatformFromVersionName('2026-12-001'), null);
  });

  it('labels new catalog platforms in draft version names', () => {
    const now = new Date('2026-07-06T10:00:00.000Z');
    assert.equal(
      buildBaselineDraftVersionName({ monthCount: 6, platform: 'WAYFAIR', now }),
      '6 个月 · Wayfair · 全量 SKU · 2026-07-06',
    );
    assert.equal(
      buildBaselineDraftVersionName({ monthCount: 6, platform: 'UNKNOWN', now }),
      '6 个月 · 其他 · 全量 SKU · 2026-07-06',
    );
    assert.equal(
      buildBaselineDraftVersionName({ monthCount: 6, platform: 'TIKTOK', now }),
      '6 个月 · TikTok Shop · 全量 SKU · 2026-07-06',
    );
  });
});
