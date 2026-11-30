import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTransferRemark,
  resolveTransferShipQty,
  transferDraftToExportRow,
  validateTransferExportRow,
} from './transfer-suggestion.js';

describe('transfer-suggestion', () => {
  it('uses ship qty only when goods need to leave', () => {
    assert.equal(resolveTransferShipQty(12.4), 12);
    assert.equal(resolveTransferShipQty(0), null);
    assert.equal(resolveTransferShipQty(null), null);
  });

  it('builds remark from region and platform', () => {
    assert.equal(
      buildTransferRemark({ fulfillmentRegion: 'US', platform: 'AMAZON' }),
      '区域:US; 平台:AMAZON',
    );
  });

  it('requires qty and distinct warehouses before export', () => {
    const base = {
      skuCode: 'DJ1',
      qty: 0,
      sourceWarehouse: '',
      destWarehouse: '',
      shipMethod: '海运',
    };
    assert.deepEqual(validateTransferExportRow(base)?.fields, ['数量', '出库仓', '目的仓']);
    assert.equal(
      validateTransferExportRow({
        ...base,
        qty: 10,
        sourceWarehouse: '工厂仓',
        destWarehouse: '工厂仓',
      })?.fields.includes('出库仓与目的仓不能相同'),
      true,
    );
    assert.equal(
      validateTransferExportRow({
        ...base,
        qty: 10,
        sourceWarehouse: '美西仓',
        destWarehouse: '美东仓',
      }),
      null,
    );
  });

  it('exports columns in 迅捷 draft order', () => {
    const row = transferDraftToExportRow({
      skuCode: 'DJ1',
      qty: 12,
      sourceWarehouse: '美西仓',
      destWarehouse: '美东仓',
      shipMethod: '海运',
      fulfillmentRegion: 'US',
      platform: 'AMAZON',
    });
    assert.deepEqual(row, ['DJ1', 12, '美西仓', '美东仓', '海运', '区域:US; 平台:AMAZON']);
  });
});
