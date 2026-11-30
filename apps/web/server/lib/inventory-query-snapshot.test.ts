import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getShanghaiBusinessDate } from './inventory-daily-snapshot.js';
import {
  assertQuerySnapshotPublishable,
  keepInventoryQuerySnapshotItems,
  normalizeInventoryQueryPayload,
} from './inventory-query-snapshot.js';

describe('inventory-query-snapshot', () => {
  it('reuses Asia/Shanghai business date helper', () => {
    assert.equal(getShanghaiBusinessDate(new Date('2026-07-23T15:59:59.000Z')), '2026-07-23');
    assert.equal(getShanghaiBusinessDate(new Date('2026-07-23T16:00:00.000Z')), '2026-07-24');
  });

  it('keeps every Feishu row even when sku_code repeats (SKU × 销售国家)', () => {
    const result = keepInventoryQuerySnapshotItems([
      { skuCode: 'A', skuId: null, payload: { SKU: 'A', 销售国家: 'US', 海外仓库存_合计: '1' } },
      { skuCode: 'B', skuId: 'id-b', payload: { SKU: 'B', 销售国家: 'DE', 海外仓库存_合计: '2' } },
      { skuCode: 'A', skuId: 'id-a', payload: { SKU: 'A', 销售国家: 'DE', 海外仓库存_合计: '9' } },
      { skuCode: '  ', skuId: null, payload: { 品类: 'X' } },
    ]);

    assert.equal(result.length, 3);
    assert.deepEqual(
      result.filter((item) => item.skuCode === 'A').map((item) => item.payload.销售国家),
      ['US', 'DE'],
    );
  });

  it('rejects empty publishes but allows warnings', () => {
    assert.throws(
      () => assertQuerySnapshotPublishable({ imported: 0, itemCount: 0 }),
      /没有可归档/,
    );
    assert.doesNotThrow(() =>
      assertQuerySnapshotPublishable({ imported: 10, itemCount: 10, warningCount: 3 }),
    );
  });

  it('parses double-encoded jsonb string payloads into field maps', () => {
    const raw = JSON.stringify({
      仓库: 'HK-中远美西洛杉矶LA18仓-001-自发货',
      SKU: 'A1',
      可用库存: '5',
    });
    const payload = normalizeInventoryQueryPayload(raw);
    assert.equal(payload['仓库'], 'HK-中远美西洛杉矶LA18仓-001-自发货');
    assert.equal(payload['可用库存'], '5');
    assert.deepEqual(
      normalizeInventoryQueryPayload({ SKU: 'B', 可用库存: 3 }),
      { SKU: 'B', 可用库存: '3' },
    );
  });
});
