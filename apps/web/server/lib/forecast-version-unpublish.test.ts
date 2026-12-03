import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildUnpublishPatch, assertCanUnpublish } from './forecast-version.js';

describe('unpublish helpers', () => {
  it('clears publish metadata', () => {
    const patch = buildUnpublishPatch(new Date('2026-12-03T00:00:00.000Z'));
    assert.equal(patch.status, 'draft');
    assert.equal(patch.publishedAt, null);
    assert.equal(patch.publishedBy, null);
  });

  it('rejects backtest versions', () => {
    assert.throws(
      () =>
        assertCanUnpublish({
          status: 'published',
          startMonth: '2026-11',
          now: new Date('2026-12-03T00:00:00.000Z'),
        }),
      /正式/,
    );
  });

  it('rejects non-published', () => {
    assert.throws(
      () =>
        assertCanUnpublish({
          status: 'draft',
          startMonth: '2026-12',
          now: new Date('2026-12-03T00:00:00.000Z'),
        }),
      /已发布/,
    );
  });
});