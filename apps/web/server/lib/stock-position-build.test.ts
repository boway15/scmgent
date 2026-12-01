import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { authorityRowsFromFollowUp } from './stock-position.js';
import {
  buildStockPositionFromSources,
  normalizeProcurementRowData,
} from './stock-position-build.js';

describe('normalizeProcurementRowData', () => {
  it('parses double-encoded jsonb string and feeds follow-up authority', () => {
    const encoded = JSON.stringify({
      SKU: 'A1',
      单据状态: '待入库',
      未入库数量: '5',
      需求单号: 'REQ-9',
      预计货好时间: '2026-12-15',
    });
    const rowData = normalizeProcurementRowData(encoded);
    assert.equal(rowData['需求单号'], 'REQ-9');
    const { rows } = authorityRowsFromFollowUp([
      { sourceRef: 'recuABC123', rowData },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.sourceRef, 'REQ-9');
    assert.equal(rows[0]!.availableAt, '2026-12-15');
  });
});

describe('buildStockPositionFromSources', () => {
  const resolveWarehouse = (label: string | undefined) =>
    label?.includes('美东') ? 'US-EAST' : null;

  it('refuses to mark published when transfer rows are missing', () => {
    const result = buildStockPositionFromSources({
      snapshotDate: '2026-11-24',
      queryRows: [{ skuCode: 'A1', payload: { 海外仓库存_美东: '1' } }],
      transfer: null,
      followUpRows: [
        { sourceRef: '1', rowData: { SKU: 'A1', 单据状态: '生产中', 未调拨数量: '2' } },
      ],
      resolveWarehouse,
    });
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.stale, ['transfer_detail']);
    assert.equal(result.rows.filter((r) => r.stage === 'transit' && r.role === 'authority').length, 0);
  });

  it('keeps transit authority when transfer falls back to a prior snapshot date', () => {
    const result = buildStockPositionFromSources({
      snapshotDate: '2026-11-26',
      queryRows: [{ skuCode: 'A1', payload: { 海外仓库存_美东: '1' } }],
      transfer: {
        asOfDate: '2026-11-25',
        columns: ['SKU', '调拨数量', '目的仓'],
        rows: [{ skuCode: 'A1', payload: { SKU: 'A1', 调拨数量: '7', 目的仓: '美东' } }],
      },
      followUpRows: [
        { sourceRef: '1', rowData: { SKU: 'A1', 单据状态: '生产中', 未调拨数量: '2' } },
      ],
      resolveWarehouse,
    });
    assert.equal(result.status, 'partial');
    assert.ok(result.stale.includes('transfer_detail'));
    assert.equal(
      result.rows.filter((r) => r.stage === 'transit' && r.role === 'authority').reduce((s, r) => s + r.qty, 0),
      7,
    );
    assert.equal(
      result.sources.find((s) => s.name === 'transfer_detail')?.snapshotDate,
      '2026-11-25',
    );
  });

  it('keeps overseas authority when inventory query falls back to a prior snapshot date', () => {
    const result = buildStockPositionFromSources({
      snapshotDate: '2026-11-27',
      queryRows: [{ skuCode: 'A1', payload: { 海外仓库存_美东: '12' } }],
      queryAsOfDate: '2026-11-26',
      transfer: {
        asOfDate: '2026-11-25',
        columns: ['SKU', '调拨数量', '目的仓'],
        rows: [{ skuCode: 'A1', payload: { SKU: 'A1', 调拨数量: '3', 目的仓: '美东' } }],
      },
      followUpRows: [
        { sourceRef: '1', rowData: { SKU: 'A1', 单据状态: '生产中', 未调拨数量: '2' } },
      ],
      resolveWarehouse,
    });
    assert.equal(result.status, 'partial');
    assert.ok(result.stale.includes('inventory_query'));
    assert.ok(result.stale.includes('transfer_detail'));
    assert.equal(
      result.rows.filter((r) => r.stage === 'overseas' && r.role === 'authority').reduce((s, r) => s + r.qty, 0),
      12,
    );
    assert.equal(
      result.sources.find((s) => s.name === 'inventory_query')?.snapshotDate,
      '2026-11-26',
    );
  });

  it('keeps physical transfer dest warehouse name on transit authority rows', () => {
    const result = buildStockPositionFromSources({
      snapshotDate: '2026-11-25',
      queryRows: [{ skuCode: 'A1', payload: { 海外仓库存_美东: '1' } }],
      transfer: {
        columns: ['SKU', '数量', '调拨单号', '目的仓'],
        rows: [
          {
            skuCode: 'A1',
            payload: {
              SKU: 'A1',
              数量: '70',
              调拨单号: 'DB2609290000272',
              目的仓: 'HK-西邮美东南GA5仓-001-自发货',
            },
          },
        ],
      },
      followUpRows: [],
      resolveWarehouse: (label) => (label?.includes('美东') || label?.includes('美东南') ? 'US-EAST' : null),
    });
    const transit = result.rows.filter((r) => r.stage === 'transit' && r.role === 'authority');
    assert.equal(transit.length, 1);
    assert.equal(transit[0]!.locationCode, 'HK-西邮美东南GA5仓-001-自发货');
    assert.equal(transit[0]!.sourceRef, 'DB2609290000272');
  });

  it('sums factory qty onto the SKU from the follow-up mirror', () => {
    const result = buildStockPositionFromSources({
      snapshotDate: '2026-11-24',
      queryRows: [{ skuCode: 'A1', payload: { 海外仓库存_美东: '10' } }],
      transfer: {
        columns: ['SKU', '调拨数量', '目的仓'],
        rows: [{ skuCode: 'A1', payload: { SKU: 'A1', 调拨数量: '3', 目的仓: '美东' } }],
      },
      followUpRows: [
        { sourceRef: '1', rowData: { SKU: 'A1', 单据状态: '生产中', 未入库数量: '4' } },
        { sourceRef: '2', rowData: { SKU: 'A1', 单据状态: '已退货', 未调拨数量: '9' } },
      ],
      resolveWarehouse,
    });
    assert.equal(result.status, 'published');
    assert.equal(
      result.rows.filter((r) => r.stage === 'overseas').reduce((s, r) => s + r.qty, 0),
      10,
    );
    assert.equal(
      result.rows.filter((r) => r.stage === 'transit').reduce((s, r) => s + r.qty, 0),
      3,
    );
    assert.equal(
      result.rows.filter((r) => r.stage === 'factory_wip').reduce((s, r) => s + r.qty, 0),
      4,
    );
  });
});
