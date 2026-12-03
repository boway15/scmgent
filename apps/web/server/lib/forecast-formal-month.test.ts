import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isFormalForecastStartMonth,
  decideFormalGenerateAction,
  assertFormalFullScopeAllowed,
  shouldRejectFormalPartialBaselineGenerate,
  formalMonthMergeToPublishedBlockMessage,
} from './forecast-formal-month.js';

describe('isFormalForecastStartMonth', () => {
  it('treats current and future start months as formal', () => {
    const now = new Date('2026-12-03T04:00:00.000Z');
    assert.equal(isFormalForecastStartMonth('2026-12', now), true);
    assert.equal(isFormalForecastStartMonth('2026-11', now), false);
  });
});

describe('decideFormalGenerateAction', () => {
  it('creates when none exists', () => {
    assert.deepEqual(
      decideFormalGenerateAction({ startMonth: '2026-12', existing: null }),
      { action: 'create' },
    );
  });

  it('opens existing draft', () => {
    assert.deepEqual(
      decideFormalGenerateAction({
        startMonth: '2026-12',
        existing: { id: 'v1', status: 'draft', startMonth: '2026-12' },
      }),
      { action: 'open_draft', versionId: 'v1' },
    );
  });

  it('requires unpublish when published exists', () => {
    const result = decideFormalGenerateAction({
      startMonth: '2026-12',
      existing: { id: 'v1', status: 'published', startMonth: '2026-12' },
    });
    assert.equal(result.action, 'require_unpublish');
    assert.equal(result.versionId, 'v1');
  });

  it('throws on unexpected version status', () => {
    assert.throws(
      () =>
        decideFormalGenerateAction({
          startMonth: '2026-12',
          existing: { id: 'v1', status: 'landing', startMonth: '2026-12' },
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /状态异常/);
        assert.match(err.message, /landing/);
        return true;
      },
    );
  });
});

it('formal month rejects partial sku scope at policy layer', () => {
  assert.equal(
    assertFormalFullScopeAllowed({ startMonth: '2026-12', skuCode: 'DJ1', now: new Date('2026-12-03T00:00:00Z') }),
    false,
  );
  assert.equal(
    assertFormalFullScopeAllowed({ startMonth: '2026-12', projectGroups: ['G1'], now: new Date('2026-12-03T00:00:00Z') }),
    false,
  );
  assert.equal(
    assertFormalFullScopeAllowed({ startMonth: '2026-12', now: new Date('2026-12-03T00:00:00Z') }),
    true,
  );
});

describe('shouldRejectFormalPartialBaselineGenerate', () => {
  const now = new Date('2026-12-03T00:00:00Z');

  it('rejects partial SKU when creating new formal baseline', () => {
    assert.equal(
      shouldRejectFormalPartialBaselineGenerate({
        startMonth: '2026-12',
        skuCode: 'DJ1',
        now,
      }),
      true,
    );
  });

  it('allows partial SKU rewrite into existing formal draft', () => {
    assert.equal(
      shouldRejectFormalPartialBaselineGenerate({
        targetVersionId: 'draft-1',
        startMonth: '2026-12',
        skuCode: 'DJ1',
        now,
      }),
      false,
    );
  });
});

describe('formalMonthMergeToPublishedBlockMessage', () => {
  const now = new Date('2026-12-03T00:00:00Z');

  it('blocks formal start months', () => {
    assert.ok(formalMonthMergeToPublishedBlockMessage('2026-12', now));
  });

  it('allows backtest start months', () => {
    assert.equal(formalMonthMergeToPublishedBlockMessage('2026-11', now), null);
  });
});