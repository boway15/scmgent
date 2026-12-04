import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inferFieldSchema } from './snapshot.js';

describe('exception-push snapshot schema inference', () => {
  it('infers field kinds, top sample values, and excludes sensitive/internal fields', () => {
    const schema = inferFieldSchema([
      {
        _record_id: 'rec1',
        订单号: 'A1',
        平台: 'TEMU',
        电话: '13800000000',
        毛利: '-12.5',
        是否锁定: '是',
      },
      {
        _record_id: 'rec2',
        订单号: 'A2',
        平台: 'Amazon',
        电话: '13900000000',
        毛利: '-20',
        是否锁定: '否',
      },
      {
        _record_id: 'rec3',
        订单号: 'A3',
        平台: 'TEMU',
        毛利: '-5',
        是否锁定: '是',
      },
    ]);

    const names = schema.map((f) => f.name);
    assert.equal(names.includes('_record_id'), false);
    assert.equal(names.includes('电话'), false);

    const platform = schema.find((f) => f.name === '平台');
    assert.equal(platform?.kind, 'text');
    assert.equal(platform?.sampleValues[0], 'TEMU');

    const margin = schema.find((f) => f.name === '毛利');
    assert.equal(margin?.kind, 'number');

    const locked = schema.find((f) => f.name === '是否锁定');
    assert.equal(locked?.kind, 'bool');
  });

  it('keeps empty bitable fields like 异常原因 in selectable schema', () => {
    const schema = inferFieldSchema(
      [{ 订单号: 'A1', 平台: 'TEMU' }],
      ['订单号', '平台', '异常原因', '电话', '_internal'],
    );
    const names = schema.map((f) => f.name);
    assert.equal(names.includes('异常原因'), true);
    assert.equal(names.includes('电话'), false);
    assert.equal(names.includes('_internal'), false);
    assert.ok(names.indexOf('订单号') < names.indexOf('平台'));
  });

  it('preserves Feishu bitable field order for board columns', () => {
    const schema = inferFieldSchema(
      [
        {
          数量: '1',
          订单号: 'A1',
          平台: 'TEMU',
          区域可用库存之和: '3',
          区域总库存之和: '5',
          自清可用库存之和: '1',
          自清总库存: '2',
        },
      ],
      [
        '平台',
        '订单号',
        '数量',
        '区域可用库存之和',
        '区域总库存之和',
        '自清可用库存之和',
        '自清总库存',
        '异常原因',
      ],
    );
    assert.deepEqual(
      schema.map((f) => f.name),
      [
        '平台',
        '订单号',
        '数量',
        '区域可用库存之和',
        '区域总库存之和',
        '自清可用库存之和',
        '自清总库存',
        '异常原因',
      ],
    );
  });
});
