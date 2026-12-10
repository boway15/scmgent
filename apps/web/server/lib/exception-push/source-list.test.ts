import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getMaxRows } from '../upload-guard.js';
import { exceptionSourceListOptions } from './sources.js';

describe('exception source list row cap', () => {
  it('uses the snapshot ceiling instead of the empty-import 5000 default', () => {
    assert.equal(getMaxRows(undefined), 5000);
    const options = exceptionSourceListOptions('vew7Z5PLJz');
    assert.equal(options.displayFormulaRef, true);
    assert.equal(options.viewId, 'vew7Z5PLJz');
    assert.equal(options.maxRows, 20_000);
    assert.ok(options.maxRows > getMaxRows(undefined));
    assert.equal(exceptionSourceListOptions(null).viewId, undefined);
    assert.equal(exceptionSourceListOptions('  ').viewId, undefined);
  });

  it('is the list options used by both snapshot sync and push fetch', () => {
    const snapshot = readFileSync(new URL('./snapshot.ts', import.meta.url), 'utf8');
    const runner = readFileSync(new URL('./runner.ts', import.meta.url), 'utf8');
    assert.match(snapshot, /exceptionSourceListOptions\(meta\.viewId\)/);
    assert.match(runner, /exceptionSourceListOptions\(viewId\)/);
    assert.doesNotMatch(
      runner,
      /fetchTableCached[\s\S]*listAllRecords\(appToken, tableId, undefined, \{\s*displayFormulaRef: true,\s*viewId: viewId \?\? undefined,\s*\}\)/,
    );
  });
});
