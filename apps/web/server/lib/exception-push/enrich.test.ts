import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { enrichExceptionRow } from './enrich.js';

describe('exception-push enrich', () => {
  it('defaults processing status and parses lock/stock numbers', () => {
    const row = enrichExceptionRow(
      'rec1',
      {
        订单号: 'O1',
        是否锁定: 'false',
        数量: '2',
        区域可用库存之和: 10,
        处理状态: '',
      },
      {
        appToken: 'app',
        tableId: 'tbl',
        selfClearAccounts: ['xingmsm'],
      },
    );
    assert.equal(row._processing_status, '待处理');
    assert.equal(row._is_locked, false);
    assert.equal(row._qty_num, 2);
    assert.equal(row._avail_stock_num, 10);
    assert.equal(row._stock_enough, true);
    assert.equal(row._stock_short, false);
    assert.match(String(row._row_url), /record=rec1/);
  });

  it('maps lookup 处理状态 option ids to option names', () => {
    const row = enrichExceptionRow(
      'rec-status',
      {
        订单号: 'O-status',
        处理状态: {
          type: 'single_option',
          value: ['optLeqwTnC'],
          value_extra: { options: [{ id: 'optLeqwTnC', name: '处理中' }] },
        },
      },
      { appToken: 'app', tableId: 'tbl', selfClearAccounts: [] },
    );
    assert.equal(row['处理状态'], '处理中');
    assert.equal(row._processing_status, '处理中');
  });

  it('flags other warehouse stock when regional avail is short', () => {
    const row = enrichExceptionRow(
      'rec2',
      {
        订单号: 'O2',
        SKU: 'S1',
        数量: 5,
        区域可用库存之和: 2,
        自清可用库存之和: 0,
        站点区域: 'US',
        仓库: '仓A',
      },
      {
        appToken: 'app',
        tableId: 'tbl',
        selfClearAccounts: [],
        stockBySkuRegion: new Map([
          [
            'S1',
            new Map([['US', new Map([['仓B', 10]])]]),
          ],
        ]),
      },
    );
    assert.equal(row._avail_stock_num, 2);
    assert.equal(row._qty_num, 5);
    assert.equal(row._self_clear_stock_num, 0);
    assert.equal(row._stock_short, true);
    assert.equal(row._other_warehouse_has_stock, true);
    assert.equal(row._stock_short_but_other_wh, true);
  });

  it('reads 区域可用/总 and 自清可用/总 aliases used across the six order tables', () => {
    const row = enrichExceptionRow(
      'rec4',
      {
        订单号: 'O4',
        数量: 2,
        区域可用库存: '4',
        区域总库存之和: '9',
        自清可用库存: '1',
        自清总库存: '8',
      },
      { appToken: 'app', tableId: 'tbl', selfClearAccounts: [] },
    );
    assert.equal(row._avail_stock_num, 4);
    assert.equal(row._region_total_stock_num, 9);
    assert.equal(row._self_clear_stock_num, 1);
    assert.equal(row._self_clear_total_stock_num, 8);
    assert.equal(row._stock_enough, true);
    assert.equal(row._self_clear_enough, false);
  });

  it('treats 在途海外仓=0 as no in-transit, positive qty as yes', () => {
    const none = enrichExceptionRow(
      'rec6',
      { 订单号: 'O6', 数量: 1, 在途海外仓: '0', 仓库: '美西仓' },
      { appToken: 'app', tableId: 'tbl', selfClearAccounts: [] },
    );
    assert.equal(none._has_in_transit, false);

    const yes = enrichExceptionRow(
      'rec7',
      { 订单号: 'O7', 数量: 1, 在途海外仓: '3' },
      { appToken: 'app', tableId: 'tbl', selfClearAccounts: [] },
    );
    assert.equal(yes._has_in_transit, true);

    const byWh = enrichExceptionRow(
      'rec8',
      { 订单号: 'O8', 数量: 1, 仓库: '在途-海外仓' },
      { appToken: 'app', tableId: 'tbl', selfClearAccounts: [] },
    );
    assert.equal(byWh._has_in_transit, true);
  });

  it('prefers 之和/值 over plain 区域可用库存 when both exist', () => {
    const row = enrichExceptionRow(
      'rec5',
      {
        订单号: 'O5',
        数量: 3,
        区域可用库存: '99',
        区域可用库存值: '2',
        自清可用库存: '99',
        自清可用库存之和: '5',
      },
      { appToken: 'app', tableId: 'tbl', selfClearAccounts: [] },
    );
    assert.equal(row._avail_stock_num, 2);
    assert.equal(row._self_clear_stock_num, 5);
    assert.equal(row._qty_num, 3);
    assert.equal(row._stock_short, true);
    assert.equal(row._self_clear_enough, true);
  });
});
