import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeTransferDetailPayload,
  transferDetailRowMatchesQuery,
} from './transfer-detail-snapshot.js';

describe('transferDetailRowMatchesQuery', () => {
  const row = {
    skuCode: 'DJ505785_1_WM',
    payload: {
      SKU: 'DJ505785_1_WM',
      调拨数量: '10',
      调拨明细单号: 'DB2611130000041',
      目的仓: '',
    },
  };
  const columns = ['SKU', '调拨数量', '调拨明细单号', '目的仓'];

  it('matches sku', () => {
    assert.equal(transferDetailRowMatchesQuery(row, 'dj505785', columns), true);
  });

  it('matches doc no', () => {
    assert.equal(transferDetailRowMatchesQuery(row, 'DB2611130000041', columns), true);
    assert.equal(transferDetailRowMatchesQuery(row, '261113', columns), true);
  });

  it('matches 调拨单号 on double-encoded jsonb string payload', () => {
    const encoded = {
      skuCode: 'DJ505117_3',
      payload: JSON.stringify({
        SKU: 'DJ505117_3',
        数量: '70',
        调拨单号: 'DB2609290000272',
        目的仓: 'HK-西邮美东南GA5仓-001-自发货',
      }) as unknown as Record<string, string>,
    };
    const cols = ['SKU', '数量', '调拨单号', '目的仓'];
    assert.equal(transferDetailRowMatchesQuery(encoded, 'DB2609290000272', cols), true);
    assert.equal(transferDetailRowMatchesQuery(encoded, '260929', cols), true);
  });

  it('rejects unrelated query', () => {
    assert.equal(transferDetailRowMatchesQuery(row, 'NOPE', columns), false);
  });

  it('empty q matches all', () => {
    assert.equal(transferDetailRowMatchesQuery(row, '  ', columns), true);
  });
});

describe('normalizeTransferDetailPayload', () => {
  it('parses double-encoded jsonb string', () => {
    const payload = normalizeTransferDetailPayload(
      JSON.stringify({ 调拨单号: 'DB1', 目的仓: '美东' }),
    );
    assert.equal(payload['调拨单号'], 'DB1');
    assert.equal(payload['目的仓'], '美东');
  });
});
