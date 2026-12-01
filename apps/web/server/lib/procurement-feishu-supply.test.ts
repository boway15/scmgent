import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDestWarehouseByRequestNo,
  createWarehouseLabelResolver,
  feishuFollowUpRowsToDraftInputs,
  isDomesticUnshippedDocStatus,
  mapFeishuFollowUpStatus,
  followUpDisplayQtyKey,
  indexFollowUpDisplayQtys,
  resolveDomesticUnshippedQty,
  resolveFollowUpDocStatusRaw,
} from './procurement-feishu-supply.js';
import { buildLotsFromInputs } from './inventory-supply-lots.js';

describe('procurement-feishu-supply', () => {
  const resolveWarehouse = createWarehouseLabelResolver({
    warehouseCodes: ['US-EAST', 'US-WEST', 'US-SOUTHEAST'],
    warehouseNames: { 'US-EAST': '美东仓' },
  });

  it('maps 美东南 before 美东 so southeast labels are not collapsed to US-EAST', () => {
    assert.equal(resolveWarehouse('HK-西邮美东南GA5仓-001-自发货'), 'US-SOUTHEAST');
    assert.equal(resolveWarehouse('HK-西邮美东PA2仓-001-自发货'), 'US-EAST');
  });

  it('maps feishu status strings to internal pool statuses', () => {
    assert.equal(mapFeishuFollowUpStatus('生产中'), 'in_production');
    assert.equal(mapFeishuFollowUpStatus('待入库'), 'awaiting_inbound');
    assert.equal(mapFeishuFollowUpStatus('在途'), 'in_transit');
    assert.equal(mapFeishuFollowUpStatus('已收货'), 'received');
    assert.equal(mapFeishuFollowUpStatus('全部入库'), 'received');
    assert.equal(mapFeishuFollowUpStatus('已退货'), 'cancelled');
    assert.equal(mapFeishuFollowUpStatus('部分入库'), 'partial_received');
  });

  it('whitelists only 待入库 / 部分入库 / 生产中 for domestic unshipped', () => {
    assert.equal(isDomesticUnshippedDocStatus('待入库'), true);
    assert.equal(isDomesticUnshippedDocStatus('部分入库'), true);
    assert.equal(isDomesticUnshippedDocStatus('生产中'), true);
    assert.equal(isDomesticUnshippedDocStatus('全部入库'), false);
    assert.equal(isDomesticUnshippedDocStatus('已退货'), false);
    assert.equal(isDomesticUnshippedDocStatus('待发货'), false);
    assert.equal(isDomesticUnshippedDocStatus('在途'), false);
    assert.equal(isDomesticUnshippedDocStatus('货好'), false);
  });

  it('resolves domestic factory qty from 未入库数量 only', () => {
    assert.equal(
      resolveDomesticUnshippedQty({ 单据状态: '部分入库', 未调拨数量: '5', 未入库数量: '20' }),
      20,
    );
    assert.equal(
      resolveDomesticUnshippedQty({ 单据状态: '待入库', 未调拨数量: '8', 未入库数量: '20' }),
      20,
    );
    assert.equal(
      resolveDomesticUnshippedQty({ 单据状态: '生产中', 未调拨数量: '12', 未入库数量: '' }),
      0,
    );
    assert.equal(
      resolveDomesticUnshippedQty({ 单据状态: '待入库', 采购数量: '100' }),
      0,
    );
    assert.equal(
      resolveFollowUpDocStatusRaw({ 状态: '生产中', 单据状态: '待入库' }),
      '待入库',
    );
  });

  function draftsFrom(rowData: Record<string, string>) {
    return feishuFollowUpRowsToDraftInputs({
      rows: [{ rowIndex: 1, rowData: { SKU: 'SKU-A', ...rowData } }],
      skuCodeToId: new Map([['SKU-A', 'sku-a-id']]),
      destByRequestNo: new Map(),
      resolveWarehouse,
    });
  }

  it('drops documents closed in either status column', () => {
    assert.equal(draftsFrom({ 状态: '', 单据状态: '全部入库', 采购数量: '100' }).length, 0);
    assert.equal(draftsFrom({ 状态: '生产中', 单据状态: '已退货', 未入库数量: '5' }).length, 0);
  });

  it('does not count purchase or untransferred qty as domestic stock', () => {
    assert.equal(draftsFrom({ 单据状态: '待入库', 未入库数量: '0', 采购数量: '100' }).length, 0);
    assert.equal(draftsFrom({ 单据状态: '待入库', 采购数量: '100' }).length, 0);
    assert.equal(draftsFrom({ 单据状态: '部分入库', 未调拨数量: '20', 采购数量: '100' }).length, 0);
  });

  it('counts unreceived qty at the factory', () => {
    const local = draftsFrom({ 单据状态: '生产中', 未调拨数量: '8', 未入库数量: '20' });
    assert.equal(local[0]?.openQty, 20);
    assert.equal(draftsFrom({ 单据状态: '生产中', 未调拨数量: '0', 未入库数量: '20' })[0]?.openQty, 20);
    assert.equal(draftsFrom({ 单据状态: '生产中', 未调拨数量: '20', 未入库数量: '' }).length, 0);
  });

  it('indexes untransferred and unreceived qty by request no and sku', () => {
    const index = indexFollowUpDisplayQtys([
      { rowData: { SKU: 'SKU-A', 需求单号: 'R-1', 未调拨数量: '40', 未入库数量: '120' } },
      { rowData: { SKU: 'SKU-B', 需求单号: 'R-1', 未调拨数量: '10' } },
    ]);
    assert.deepEqual(index.get(followUpDisplayQtyKey('R-1', 'SKU-A')), {
      untransferredQty: 40,
      unreceivedQty: 120,
    });
    assert.deepEqual(index.get(followUpDisplayQtyKey('R-1', 'sku-b')), {
      untransferredQty: 10,
      unreceivedQty: null,
    });
  });

  it('counts transferred but unreceived qty for in-transit documents', () => {
    const transit = draftsFrom({ 状态: '在途', 未调拨数量: '5', 未入库数量: '20' });
    assert.equal(transit[0]?.status, 'in_transit');
    assert.equal(transit[0]?.openQty, 15);
  });

  it('resolves 目的仓 from bulk index by 需求单号', () => {
    const destByRequestNo = buildDestWarehouseByRequestNo(
      [{ rowData: { 需求单号: 'R-1', 目的仓: '美东仓' } }],
      resolveWarehouse,
    );
    assert.equal(destByRequestNo.get('R-1'), 'US-EAST');

    const drafts = feishuFollowUpRowsToDraftInputs({
      rows: [
        {
          rowIndex: 1,
          rowData: {
            需求单号: 'R-1',
            SKU: 'SKU-A',
            状态: '生产中',
            未入库数量: '100',
            确认交期: '2026-11-01',
          },
        },
      ],
      skuCodeToId: new Map([['SKU-A', 'sku-a-id']]),
      destByRequestNo,
      resolveWarehouse,
    });

    assert.equal(drafts.length, 1);
    // 国内未发不指定物理仓（即使大件备货有目的仓）
    assert.equal(drafts[0]?.warehouseCode, null);
    assert.equal(drafts[0]?.openQty, 100);
    assert.equal(drafts[0]?.etaAvailable, '2026-11-01');
  });

  it('keeps OVERSEAS when bulk has no 目的仓', () => {
    const destByRequestNo = buildDestWarehouseByRequestNo(
      [{ rowData: { 需求单号: 'R-2', 目的仓: '' } }],
      resolveWarehouse,
    );
    const drafts = feishuFollowUpRowsToDraftInputs({
      rows: [
        {
          rowIndex: 2,
          rowData: {
            需求单号: 'R-2',
            SKU: 'SKU-B',
            状态: '在途',
            采购数量: '50',
            确认交期: '2026-10-15',
          },
        },
      ],
      skuCodeToId: new Map([['SKU-B', 'sku-b-id']]),
      destByRequestNo,
      resolveWarehouse,
    });

    assert.equal(drafts[0]?.warehouseCode, null);

    const { lots } = buildLotsFromInputs({
      snapshots: [],
      drafts,
      shipments: [],
      today: '2026-09-17',
      defaultTransitLeadDaysByWarehouse: { OVERSEAS: 60 },
    });
    const transit = lots.find((l) => l.skuId === 'sku-b-id');
    assert.ok(transit);
    assert.equal(transit.warehouseCode, 'OVERSEAS');
    assert.equal(transit.pool, 'in_transit');
  });
});
