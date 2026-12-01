import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assembleStockPositionRows,
  authorityRowsFromFollowUp,
  authorityRowsFromQueryPayloads,
  authorityRowsFromTransferInputs,
  factoryStageFromFollowUpStatus,
  resolveStockPositionRunStatus,
  resolveTransferDetailColumns,
  resolveTransferDestLocation,
  stockPositionsToWarehouseBuckets,
} from './stock-position.js';

describe('resolveTransferDetailColumns', () => {
  it('picks the first matching sku and qty alias', () => {
    assert.deepEqual(
      resolveTransferDetailColumns(['单据编号', 'SKU编码', '发货数量', '目的仓', '运输状态']),
      {
        sku: 'SKU编码',
        qty: '发货数量',
        destWarehouse: '目的仓',
        eta: null,
        transportStatus: '运输状态',
        docNo: '单据编号',
      },
    );
  });

  it('resolves 调拨明细单号 / 单据编号 as docNo', () => {
    const cols = resolveTransferDetailColumns([
      '单据编号',
      'SKU编码',
      '发货数量',
      '目的仓',
      '运输状态',
    ]);
    assert.equal(cols.docNo, '单据编号');
  });

  it('prefers 调拨明细单号 over 单据编号', () => {
    const cols = resolveTransferDetailColumns([
      '调拨明细单号',
      '单据编号',
      'SKU',
      '调拨数量',
    ]);
    assert.equal(cols.docNo, '调拨明细单号');
  });

  it('prefers 预计上架日期 as the ETA column', () => {
    const cols = resolveTransferDetailColumns([
      'SKU',
      '调拨数量',
      '预计到仓日',
      '预计上架日期',
      '运输状态',
    ]);
    assert.equal(cols.eta, '预计上架日期');
  });

  it('throws when the qty column is missing and lists the live field names', () => {
    assert.throws(
      () => resolveTransferDetailColumns(['SKU', '备注']),
      /缺少数量列.*SKU、备注/,
    );
  });
});

describe('authorityRowsFromTransferInputs shelved', () => {
  it('skips 已上架 rows from authority transit', () => {
    const { rows } = authorityRowsFromTransferInputs([
      {
        skuCode: 'A1',
        qty: 4,
        destWarehouseCode: 'US-EAST',
        availableAt: '2026-12-01',
        sourceRef: 'open',
        transportStatus: '运输中',
      },
      {
        skuCode: 'A1',
        qty: 9,
        destWarehouseCode: 'US-WEST',
        availableAt: null,
        sourceRef: 'done',
        transportStatus: '已上架',
      },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.sourceRef, 'open');
    assert.equal(rows[0]?.qty, 4);
  });
});

describe('authorityRowsFromQueryPayloads', () => {
  it('maps overseas and platform columns and excludes transit domestic returns', () => {
    const { rows } = authorityRowsFromQueryPayloads([
      {
        skuCode: 'A1',
        payload: {
          海外仓库存_美东: '10',
          海外仓库存_平台仓_美: '4',
          '海外仓库存_SZ-在途仓': '7',
          海外仓库存_东莞仓: '3',
          海外仓库存_合计: '99',
          '海外仓库存_HK-海外部样品仓': '2',
        },
      },
    ]);
    const byStage = (stage: string) =>
      rows.filter((r) => r.stage === stage).reduce((s, r) => s + r.qty, 0);
    assert.equal(byStage('overseas'), 10);
    assert.equal(byStage('platform'), 4);
    assert.equal(byStage('excluded'), 12);
    const meidong = rows.find(
      (r) => r.stage === 'overseas' && r.sourceRef === '海外仓库存_美东',
    );
    assert.equal(meidong?.locationCode, '美东');
  });

  it('keeps separate overseas rows per warehouse label under the same zone', () => {
    const { rows } = authorityRowsFromQueryPayloads([
      {
        skuCode: 'A1',
        payload: {
          海外仓库存_美东: '10',
          '海外仓库存_HK-SLM美东芝加哥仓-转运仓': '3',
        },
      },
    ]);
    const overseas = rows.filter((r) => r.stage === 'overseas');
    assert.equal(overseas.length, 2);
    assert.equal(
      overseas.reduce((s, r) => s + r.qty, 0),
      13,
    );
    const locations = overseas.map((r) => r.locationCode).sort();
    assert.deepEqual(locations, ['HK-SLM美东芝加哥仓-转运仓', '美东'].sort());
  });

  it('keeps the max warehouse column when the same SKU has multiple rows', () => {
    const { rows } = authorityRowsFromQueryPayloads([
      { skuCode: 'A1', payload: { 海外仓库存_美东: '10' } },
      { skuCode: 'A1', payload: { 海外仓库存_美东: '10', 海外仓库存_美西: '5' } },
    ]);
    const overseas = rows.filter((r) => r.stage === 'overseas');
    assert.equal(
      overseas.reduce((s, r) => s + r.qty, 0),
      15,
    );
  });

  it('emits unknown warehouse issues', () => {
    const { rows, issues } = authorityRowsFromQueryPayloads([
      { skuCode: 'A1', payload: { 海外仓库存_美东: '1', 海外仓库存_神秘仓: '6' } },
    ]);
    assert.equal(
      rows.filter((r) => r.stage === 'overseas').reduce((s, r) => s + r.qty, 0),
      1,
    );
    assert.ok(issues.some((i) => i.issueType === 'unknown_warehouse_zone' && i.qty === 6));
  });

  it('maps long-format 仓库 + 可用库存 rows into overseas / excluded stages', () => {
    const { rows, issues } = authorityRowsFromQueryPayloads([
      {
        skuCode: 'A1',
        payload: {
          仓库: 'HK-中远美西洛杉矶LA18仓-001-自发货',
          可用库存: '5',
          实际库存: '9',
        },
      },
      {
        skuCode: 'A1',
        payload: { 仓库: 'HK-海外部样品仓', 可用库存: '2' },
      },
      {
        skuCode: 'A1',
        payload: { 仓库: 'SZ-在途仓-001', 可用库存: '7' },
      },
    ]);
    assert.equal(
      rows.filter((r) => r.stage === 'overseas').reduce((s, r) => s + r.qty, 0),
      5,
    );
    assert.equal(
      rows.filter((r) => r.stage === 'excluded').reduce((s, r) => s + r.qty, 0),
      9,
    );
    assert.equal(issues.filter((i) => i.issueType === 'unknown_warehouse_zone').length, 0);
  });
});

describe('authorityRowsFromTransferInputs', () => {
  it('marks unmapped dest as UNASSIGNED transit', () => {
    const { rows, issues } = authorityRowsFromTransferInputs([
      {
        skuCode: 'A1',
        qty: 4,
        destWarehouseCode: 'US-EAST',
        availableAt: '2026-12-01',
        sourceRef: 't1',
      },
      {
        skuCode: 'A1',
        qty: 1,
        destWarehouseCode: null,
        availableAt: null,
        sourceRef: 't2',
      },
    ]);
    assert.equal(rows.length, 2);
    assert.equal(rows.find((r) => r.sourceRef === 't1')?.locationCode, 'US-EAST');
    assert.equal(rows.find((r) => r.sourceRef === 't2')?.locationCode, 'UNASSIGNED');
    assert.equal(issues.length, 1);
  });
});

describe('authorityRowsFromFollowUp', () => {
  it('whitelists 待入库/部分入库/生产中 and skips other open docs', () => {
    const { rows } = authorityRowsFromFollowUp([
      {
        sourceRef: '1',
        rowData: { SKU: 'A1', 单据状态: '生产中', 未调拨数量: '8', 未入库数量: '20' },
      },
      {
        sourceRef: '2',
        rowData: { SKU: 'A1', 单据状态: '全部入库', 未调拨数量: '8' },
      },
      {
        sourceRef: '3',
        rowData: { SKU: 'A1', 状态: '在途', 未入库数量: '5' },
      },
      {
        sourceRef: '4',
        rowData: { SKU: 'A1', 状态: '货好', 未调拨数量: '3' },
      },
      {
        sourceRef: '5',
        rowData: { SKU: 'A1', 单据状态: '待入库', 未调拨数量: '4', 未入库数量: '9' },
      },
      {
        sourceRef: '6',
        rowData: { SKU: 'A1', 单据状态: '部分入库', 未调拨数量: '2', 未入库数量: '11' },
      },
    ]);
    assert.equal(rows.find((r) => r.sourceRef === '1')?.stage, 'factory_wip');
    assert.equal(rows.find((r) => r.sourceRef === '1')?.qty, 20);
    assert.equal(rows.find((r) => r.sourceRef === '5')?.stage, 'factory_ready');
    assert.equal(rows.find((r) => r.sourceRef === '5')?.qty, 9);
    assert.equal(rows.find((r) => r.sourceRef === '6')?.qty, 11);
    assert.equal(
      rows.filter((r) => ['2', '3', '4'].includes(r.sourceRef)).length,
      0,
    );
  });

  it('writes 需求单号 to sourceRef and 预计货好时间 to availableAt', () => {
    const { rows } = authorityRowsFromFollowUp([
      {
        sourceRef: 'bitable-1',
        rowData: {
          SKU: 'A1',
          单据状态: '待入库',
          未入库数量: '5',
          需求单号: 'REQ-9',
          预计货好时间: '2026-12-15',
        },
      },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.sourceRef, 'REQ-9');
    assert.equal(rows[0]!.availableAt, '2026-12-15');
  });
});

describe('factoryStageFromFollowUpStatus', () => {
  it('maps known statuses', () => {
    assert.equal(factoryStageFromFollowUpStatus('in_production'), 'factory_wip');
    assert.equal(factoryStageFromFollowUpStatus('awaiting_inbound'), 'factory_ready');
    assert.equal(factoryStageFromFollowUpStatus('partial_received'), 'factory_wip');
    assert.equal(factoryStageFromFollowUpStatus('ready_to_ship'), 'factory_ready');
    assert.equal(factoryStageFromFollowUpStatus('in_transit'), null);
  });
});

describe('assemble + run status + buckets', () => {
  it('assembles three authority buckets without letting follow-up create transit', () => {
    const query = authorityRowsFromQueryPayloads([
      { skuCode: 'A1', payload: { 海外仓库存_美东: '10' } },
    ]).rows;
    const transfer = authorityRowsFromTransferInputs([
      {
        skuCode: 'A1',
        qty: 5,
        destWarehouseCode: null,
        availableAt: null,
        sourceRef: 't',
      },
    ]).rows;
    const factory = authorityRowsFromFollowUp([
      {
        sourceRef: 'f',
        rowData: { SKU: 'A1', 单据状态: '生产中', 未入库数量: '8' },
      },
    ]).rows;
    const { rows } = assembleStockPositionRows({
      queryAuthority: query,
      transferAuthority: transfer,
      factoryAuthority: factory,
    });
    assert.equal(
      rows.filter((r) => r.stage === 'overseas').reduce((s, r) => s + r.qty, 0),
      10,
    );
    assert.equal(
      rows.filter((r) => r.stage === 'transit').reduce((s, r) => s + r.qty, 0),
      5,
    );
    assert.equal(
      rows.filter((r) => r.stage === 'factory_wip').reduce((s, r) => s + r.qty, 0),
      8,
    );
  });

  it('marks partial when a required source is missing', () => {
    assert.deepEqual(
      resolveStockPositionRunStatus([
        { name: 'inventory_query', present: true, rowCount: 1 },
        { name: 'purchase_follow_up', present: true, rowCount: 1 },
      ]),
      { status: 'partial', stale: ['transfer_detail'] },
    );
  });

  it('marks partial when inventory_query is present but overseas qty is zero', () => {
    assert.deepEqual(
      resolveStockPositionRunStatus(
        [
          { name: 'inventory_query', present: true, rowCount: 10 },
          { name: 'transfer_detail', present: true, rowCount: 10 },
          { name: 'purchase_follow_up', present: true, rowCount: 10 },
        ],
        { queryOverseasQty: 0 },
      ),
      { status: 'partial', stale: ['inventory_query_overseas_empty'] },
    );
  });

  it('maps authority rows into warehouse buckets for position readers', () => {
    const map = stockPositionsToWarehouseBuckets([
      {
        stage: 'overseas',
        locationCode: 'US-EAST',
        qty: 10,
        role: 'authority',
      },
      {
        stage: 'platform',
        locationCode: 'PLATFORM-US',
        qty: 2,
        role: 'authority',
      },
      {
        stage: 'transit',
        locationCode: 'UNASSIGNED',
        qty: 5,
        role: 'authority',
      },
      {
        stage: 'factory_wip',
        locationCode: 'UNASSIGNED',
        qty: 8,
        role: 'authority',
      },
    ]);
    assert.equal(map.get('US-EAST')?.qtyAvailable, 10);
    assert.equal(map.get('PLATFORM-US')?.qtyAvailable, 2);
    assert.equal(map.get('OVERSEAS')?.qtyInTransit, 5);
    assert.equal(map.get('IN-PRODUCTION')?.qtyInProduction, 8);
  });

  it('rolls physical warehouse locations into zone buckets for planning', () => {
    const map = stockPositionsToWarehouseBuckets([
      {
        stage: 'overseas',
        locationCode: 'HK-西邮美东PA2仓-001-自发货',
        qty: 4,
        role: 'authority',
      },
      {
        stage: 'transit',
        locationCode: 'HK-西邮美东南GA5仓-001-自发货',
        qty: 70,
        role: 'authority',
      },
    ]);
    assert.equal(map.get('US-EAST')?.qtyAvailable, 4);
    assert.equal(map.get('US-SOUTHEAST')?.qtyInTransit, 70);
  });
});

describe('resolveTransferDestLocation', () => {
  it('keeps short aliases as zone codes', () => {
    assert.equal(resolveTransferDestLocation('美东', 'US-EAST'), 'US-EAST');
    assert.equal(resolveTransferDestLocation('US-EAST', 'US-EAST'), 'US-EAST');
  });

  it('keeps physical warehouse full names', () => {
    assert.equal(
      resolveTransferDestLocation('HK-西邮美东PA2仓-001-自发货', 'US-EAST'),
      'HK-西邮美东PA2仓-001-自发货',
    );
    assert.equal(
      resolveTransferDestLocation('HK-西邮美东南GA5仓-001-自发货', 'US-SOUTHEAST'),
      'HK-西邮美东南GA5仓-001-自发货',
    );
  });

  it('returns null when destination cannot be resolved', () => {
    assert.equal(resolveTransferDestLocation('', null), null);
    assert.equal(resolveTransferDestLocation('完全未知仓XYZ', null), null);
  });
});
