import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getTransferDetailBitableConfig } from './transfer-detail-feishu-pull.js';

describe('getTransferDetailBitableConfig', () => {
  it('defaults to the transfer detail table and the open view', () => {
    const prevTable = process.env.FEISHU_BITABLE_TABLE_TRANSFER_DETAIL;
    const prevView = process.env.FEISHU_BITABLE_VIEW_TRANSFER_DETAIL;
    const prevToken = process.env.FEISHU_BITABLE_PROCUREMENT_APP_TOKEN;
    const prevApp = process.env.FEISHU_BITABLE_APP_TOKEN;
    delete process.env.FEISHU_BITABLE_TABLE_TRANSFER_DETAIL;
    delete process.env.FEISHU_BITABLE_VIEW_TRANSFER_DETAIL;
    process.env.FEISHU_BITABLE_PROCUREMENT_APP_TOKEN = 'app-token';
    delete process.env.FEISHU_BITABLE_APP_TOKEN;
    try {
      assert.deepEqual(getTransferDetailBitableConfig(), {
        configured: true,
        appToken: 'app-token',
        tableId: 'tblGAdexKRQdDIzA',
        viewId: 'vewnE7iSY4',
      });
    } finally {
      if (prevTable == null) delete process.env.FEISHU_BITABLE_TABLE_TRANSFER_DETAIL;
      else process.env.FEISHU_BITABLE_TABLE_TRANSFER_DETAIL = prevTable;
      if (prevView == null) delete process.env.FEISHU_BITABLE_VIEW_TRANSFER_DETAIL;
      else process.env.FEISHU_BITABLE_VIEW_TRANSFER_DETAIL = prevView;
      if (prevToken == null) delete process.env.FEISHU_BITABLE_PROCUREMENT_APP_TOKEN;
      else process.env.FEISHU_BITABLE_PROCUREMENT_APP_TOKEN = prevToken;
      if (prevApp == null) delete process.env.FEISHU_BITABLE_APP_TOKEN;
      else process.env.FEISHU_BITABLE_APP_TOKEN = prevApp;
    }
  });
});
