import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXCEPTION_SOURCE_SEARCH_ROW_THRESHOLD,
  buildExceptionSourceSearchFilter,
  shouldSearchExceptionSource,
} from './search-filter.js';

const sizeRule = {
  op: 'and',
  children: [
    { op: 'eq', field: '_processing_status', value: '待处理' },
    { field: '异常原因', op: 'contains', value: '产品尺寸重量异常' },
  ],
};

describe('exception source search filter', () => {
  it('keeps the text condition and leaves derived status local', () => {
    assert.deepEqual(buildExceptionSourceSearchFilter([sizeRule]), {
      conjunction: 'and',
      conditions: [
        {
          field_name: '异常原因',
          operator: 'contains',
          value: ['产品尺寸重量异常'],
        },
      ],
    });
  });

  it('maps exact text match to Feishu is, including a JSON-string ast', () => {
    const ast = JSON.stringify({
      op: 'and',
      children: [
        { op: 'eq', field: '_processing_status', value: '待处理' },
        { field: '异常原因', op: 'eq', value: '产品尺寸重量异常' },
      ],
    });
    const filter = buildExceptionSourceSearchFilter([ast]);
    assert.equal(filter?.conditions?.[0]?.operator, 'is');
    assert.deepEqual(filter?.conditions?.[0]?.value, ['产品尺寸重量异常']);
  });

  it('does not narrow a rule that only uses derived fields', () => {
    assert.equal(
      buildExceptionSourceSearchFilter([
        { op: 'neq', field: '_processing_status', value: '已完成' },
      ]),
      null,
    );
  });

  it('refuses to search when any rule on the source cannot be narrowed', () => {
    assert.equal(
      buildExceptionSourceSearchFilter([
        sizeRule,
        { op: 'and', children: [{ op: 'neq', field: '_processing_status', value: '已完成' }] },
      ]),
      null,
    );
  });

  it('ors pushable conditions from two rules', () => {
    const filter = buildExceptionSourceSearchFilter([
      { field: '异常原因', op: 'contains', value: '尺寸' },
      { field: '包裹状态', op: 'contains', value: '推送失败' },
    ]);
    assert.equal(filter?.conjunction, 'or');
    assert.equal(filter?.conditions?.length, 2);
  });

  it('does not drop rows from an or branch that cannot be pushed', () => {
    assert.equal(
      buildExceptionSourceSearchFilter([
        {
          op: 'or',
          children: [
            { field: '异常原因', op: 'contains', value: '尺寸' },
            { field: '_avail_stock_num', op: 'gt', value: 0 },
          ],
        },
      ]),
      null,
    );
  });

  it('searches only after the view is large enough to time out the gateway', () => {
    const filter = buildExceptionSourceSearchFilter([sizeRule]);
    assert.equal(shouldSearchExceptionSource(7412, filter), true);
    assert.equal(shouldSearchExceptionSource(EXCEPTION_SOURCE_SEARCH_ROW_THRESHOLD, filter), false);
    assert.equal(shouldSearchExceptionSource(8000, null), false);
  });

  it('is wired into the push runner ahead of the full view list', () => {
    const runner = readFileSync(new URL('./runner.ts', import.meta.url), 'utf8');
    assert.match(runner, /shouldSearchExceptionSource\(/);
    assert.match(runner, /searchAllRecords\(/);
    assert.match(runner, /exceptionSourceListOptions\(viewId\)/);
  });
});
