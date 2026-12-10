import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateFilter,
  matchRulesFirstMatch,
  matchRulesIndependent,
  type FilterNode,
} from './filter.js';

describe('exception-push filter', () => {
  it('evaluates and/or with contains and neq', () => {
    const ast: FilterNode = {
      op: 'and',
      children: [
        { field: '_processing_status', op: 'neq', value: '已完成' },
        {
          op: 'or',
          children: [
            { field: '异常原因', op: 'contains', value: '偏远地址（不可发）' },
            { field: '平台', op: 'eq', value: 'TEMU' },
          ],
        },
      ],
    };
    assert.equal(
      evaluateFilter({ _processing_status: '待处理', 异常原因: '偏远地址（不可发）' }, ast),
      true,
    );
    assert.equal(
      evaluateFilter({ _processing_status: '已完成', 异常原因: '偏远地址（不可发）' }, ast),
      false,
    );
  });

  it('compares fields with gte_field', () => {
    assert.equal(
      evaluateFilter(
        { _avail_stock_num: 5, _qty_num: 3 },
        { field: '_avail_stock_num', op: 'gte_field', value: '_qty_num' },
      ),
      true,
    );
    assert.equal(
      evaluateFilter(
        { _avail_stock_num: 2, _qty_num: 3 },
        { field: '_avail_stock_num', op: 'gte_field', value: '_qty_num' },
      ),
      false,
    );
  });

  it('first_match stops at higher priority', () => {
    const rules = [
      {
        code: 'temu',
        priority: 10,
        filterAst: { field: '平台', op: 'eq', value: 'TEMU' },
      },
      {
        code: 'default',
        priority: 100,
        filterAst: { field: '_processing_status', op: 'neq', value: '已完成' },
      },
    ];
    const hit = matchRulesFirstMatch({ 平台: 'TEMU', _processing_status: '待处理' }, rules);
    assert.equal(hit?.code, 'temu');
  });

  it('parses a JSON-string filter stored in jsonb', () => {
    const ast = JSON.stringify({
      op: 'and',
      children: [
        { op: 'eq', field: '_processing_status', value: '待处理' },
        { field: '异常原因', op: 'contains', value: '产品尺寸重量异常' },
      ],
    });
    assert.equal(
      evaluateFilter({ _processing_status: '待处理', 异常原因: '产品尺寸重量异常' }, ast),
      true,
    );
    assert.equal(
      evaluateFilter({ _processing_status: '已完成', 异常原因: '产品尺寸重量异常' }, ast),
      false,
    );
  });

  it('independent returns all hits', () => {
    const rules = [
      { filterAst: { field: '平台', op: 'eq', value: 'TEMU' } },
      { filterAst: { field: '仓库', op: 'contains', value: '东莞' } },
    ];
    const hits = matchRulesIndependent({ 平台: 'TEMU', 仓库: 'HK-东莞仓' }, rules);
    assert.equal(hits.length, 2);
  });
});
