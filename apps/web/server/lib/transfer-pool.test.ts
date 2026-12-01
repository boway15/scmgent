import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allocateTransferPool,
  assignTransferQty,
  capRequestedTransferQty,
  sumDomesticUntransferredBySku,
} from './transfer-pool.js';

describe('domestic untransferred pool', () => {
  it('sums 未调拨数量 on domestic unshipped follow-up lines', () => {
    const totals = sumDomesticUntransferredBySku([
      { SKU: 'A1', 单据状态: '待入库', 未调拨数量: '40', 未入库数量: '50' },
      { SKU: 'a1', 单据状态: '部分入库', 未调拨数量: '10', 未入库数量: '30' },
      { SKU: 'A1', 单据状态: '生产中', 未调拨数量: '5' },
      { SKU: 'A1', 单据状态: '全部入库', 未调拨数量: '99' },
      { SKU: 'A1', 状态: '在途', 未调拨数量: '7', 未入库数量: '7' },
      { SKU: 'B2', 单据状态: '待入库', 未调拨数量: '' },
    ]);
    assert.equal(totals.get('A1'), 55);
    assert.equal(totals.get('B2'), 0);
  });

  it('caps each row at its gap and keeps the shared total within the pool', () => {
    assert.deepEqual(allocateTransferPool([100, 50], 90), [60, 30]);
    assert.deepEqual(allocateTransferPool([100, 50], 0), [0, 0]);
    assert.deepEqual(allocateTransferPool([20, 30], 80), [20, 30]);
    assert.deepEqual(allocateTransferPool([0, 40], 15), [0, 15]);
  });

  it('does not let a MOQ-lifted gap exceed the untransferred pool', () => {
    assert.deepEqual(allocateTransferPool([400], 80), [80]);
  });

  it('shares one SKU pool across rows and leaves a covered ship window at zero', () => {
    const rows = assignTransferQty(
      [
        { skuCode: 'A1', shipQty: 100, shipWindowCovered: false },
        { skuCode: 'A1', shipQty: 50, shipWindowCovered: false },
        { skuCode: 'A1', shipQty: 80, shipWindowCovered: true },
        { skuCode: 'B2', shipQty: 10, shipWindowCovered: false },
      ],
      new Map([
        ['A1', 90],
        ['B2', 0],
      ]),
    );
    assert.deepEqual(
      rows.map((row) => row.transferQty),
      [60, 30, null, null],
    );
    assert.equal(rows[0]?.domesticUntransferredQty, 90);
  });

  it('leaves room for a new draft after other pending transfers of the same SKU', () => {
    assert.equal(capRequestedTransferQty(100, 80, 30), 50);
    assert.equal(capRequestedTransferQty(100, 80, 80), 0);
  });
});
