import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  resolveUnallocatedTransferDocNo,
  transferDetailHref,
} from './unallocated-transfer-link.ts';

describe('resolveUnallocatedTransferDocNo', () => {
  it('prefers sourceDocNo', () => {
    assert.equal(
      resolveUnallocatedTransferDocNo({
        sourceDocNo: 'DB2611130000041',
        sourceId: 'uuid:transit:UNASSIGNED:other',
      }),
      'DB2611130000041',
    );
  });

  it('parses sourceId trailing doc no', () => {
    assert.equal(
      resolveUnallocatedTransferDocNo({
        sourceDocNo: null,
        sourceId: 'b3b6898f-ed2c-4e15-9aed-2baf7eba1275:transit:UNASSIGNED:DB2611130000041',
      }),
      'DB2611130000041',
    );
  });

  it('skips uuid / row: refs', () => {
    assert.equal(
      resolveUnallocatedTransferDocNo({
        sourceDocNo: '',
        sourceId: 'b3b6898f-ed2c-4e15-9aed-2baf7eba1275:transit:UNASSIGNED:row:12',
      }),
      null,
    );
    assert.equal(
      resolveUnallocatedTransferDocNo({
        sourceDocNo: null,
        sourceId:
          'b3b6898f-ed2c-4e15-9aed-2baf7eba1275:transit:UNASSIGNED:b3b6898f-ed2c-4e15-9aed-2baf7eba1275',
      }),
      null,
    );
  });
});

describe('transferDetailHref', () => {
  it('encodes q', () => {
    assert.equal(
      transferDetailHref('DB26 001'),
      '/inventory/overview?tab=transfer-detail&q=DB26%20001',
    );
  });
});
