import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildLotsFromStockPositions } from './inventory-supply-lots-from-stock-position.js';

describe('buildLotsFromStockPositions', () => {
  it('keeps sourceId unique across SKUs that share warehouse labels', () => {
    const { lots } = buildLotsFromStockPositions({
      today: '2026-11-25',
      rows: [
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'overseas',
          locationCode: '美西',
          qty: 5,
          availableAt: null,
          dateBasis: 'actual',
          sourceRef: '仓库:HK-中远美西洛杉矶LA18仓-001-自发货',
        },
        {
          skuId: 'sku-b',
          skuCode: 'B1',
          stage: 'overseas',
          locationCode: '美西',
          qty: 3,
          availableAt: null,
          dateBasis: 'actual',
          sourceRef: '仓库:HK-中远美西洛杉矶LA18仓-001-自发货',
        },
      ],
    });
    assert.equal(lots.length, 2);
    assert.notEqual(lots[0]!.sourceId, lots[1]!.sourceId);
    assert.ok(lots.every((lot) => lot.sourceId.includes(lot.skuId)));
  });

  it('keeps distinct sourceId for multiple transit rows of the same SKU/warehouse', () => {
    const { lots } = buildLotsFromStockPositions({
      today: '2026-11-25',
      rows: [
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'transit',
          locationCode: 'US-EAST',
          qty: 2,
          availableAt: '2026-12-01',
          dateBasis: 'actual',
          sourceRef: 'row:1',
        },
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'transit',
          locationCode: 'US-EAST',
          qty: 4,
          availableAt: '2026-12-10',
          dateBasis: 'actual',
          sourceRef: 'row:2',
        },
      ],
    });
    assert.equal(lots.length, 2);
    assert.notEqual(lots[0]!.sourceId, lots[1]!.sourceId);
  });

  it('sets zoneCode when locationCode is already a zone code', () => {
    const { lots } = buildLotsFromStockPositions({
      today: '2026-11-25',
      rows: [
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'overseas',
          locationCode: 'US-EAST',
          qty: 7,
          availableAt: null,
          dateBasis: 'actual',
          sourceRef: '海外仓库存_美东',
        },
      ],
    });
    assert.equal(lots[0]!.zoneCode, 'US-EAST');
  });

  it('maps overseas warehouse + zoneCode from location label', () => {
    const { lots } = buildLotsFromStockPositions({
      today: '2026-11-25',
      rows: [
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'overseas',
          locationCode: '美东',
          qty: 10,
          availableAt: null,
          dateBasis: 'actual',
          sourceRef: '海外仓库存_美东',
        },
      ],
    });
    assert.equal(lots[0]!.warehouseCode, '美东');
    assert.equal(lots[0]!.zoneCode, 'US-EAST');
    assert.equal(lots[0]!.sourceDocNo ?? null, null);
  });

  it('maps transit sourceDocNo and local shipReadyAt', () => {
    const { lots } = buildLotsFromStockPositions({
      today: '2026-11-25',
      rows: [
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'transit',
          locationCode: 'WH1',
          qty: 2,
          availableAt: '2026-12-01',
          dateBasis: 'confirmed',
          sourceRef: 'TD-001',
        },
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'factory_ready',
          locationCode: 'UNASSIGNED',
          qty: 5,
          availableAt: '2026-12-15',
          dateBasis: 'estimated',
          sourceRef: 'REQ-9',
        },
      ],
    });
    const transit = lots.find((l) => l.pool === 'in_transit')!;
    const local = lots.find((l) => l.pool === 'local')!;
    assert.equal(transit.sourceDocNo, 'TD-001');
    assert.equal(local.sourceDocNo, 'REQ-9');
    assert.equal(local.shipReadyAt, '2026-12-15');
  });

  it('sets transit zoneCode when dest is a zone code or classifiable warehouse name', () => {
    const { lots } = buildLotsFromStockPositions({
      today: '2026-11-25',
      rows: [
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'transit',
          locationCode: 'US-EAST',
          qty: 3,
          availableAt: '2026-12-01',
          dateBasis: 'confirmed',
          sourceRef: 'TD-Z',
        },
        {
          skuId: 'sku-b',
          skuCode: 'B1',
          stage: 'transit',
          locationCode: 'HK-西邮美东新泽西NJ1仓-001-自发货',
          qty: 4,
          availableAt: '2026-12-02',
          dateBasis: 'confirmed',
          sourceRef: 'TD-W',
        },
      ],
    });
    const byZone = lots.find((l) => l.sourceDocNo === 'TD-Z')!;
    const byName = lots.find((l) => l.sourceDocNo === 'TD-W')!;
    assert.equal(byZone.zoneCode, 'US-EAST');
    assert.equal(byZone.warehouseCode, 'US-EAST');
    assert.equal(byName.zoneCode, 'US-EAST');
    assert.equal(byName.warehouseCode, 'HK-西邮美东新泽西NJ1仓-001-自发货');
  });

  it('nulls sourceDocNo for row:, rec…, and UUID-like sourceRef', () => {
    const { lots } = buildLotsFromStockPositions({
      today: '2026-11-25',
      rows: [
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'transit',
          locationCode: 'WH1',
          qty: 1,
          availableAt: '2026-12-01',
          dateBasis: 'actual',
          sourceRef: 'row:1',
        },
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'transit',
          locationCode: 'WH1',
          qty: 1,
          availableAt: '2026-12-01',
          dateBasis: 'actual',
          sourceRef: 'recAb12Cd',
        },
        {
          skuId: 'sku-a',
          skuCode: 'A1',
          stage: 'factory_ready',
          locationCode: 'UNASSIGNED',
          qty: 1,
          availableAt: '2026-12-01',
          dateBasis: 'actual',
          sourceRef: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        },
        {
          skuId: 'sku-b',
          skuCode: 'B1',
          stage: 'transit',
          locationCode: 'WH1',
          qty: 2,
          availableAt: '2026-12-01',
          dateBasis: 'actual',
          sourceRef: 'DB26110000001',
        },
        {
          skuId: 'sku-b',
          skuCode: 'B1',
          stage: 'factory_ready',
          locationCode: 'UNASSIGNED',
          qty: 3,
          availableAt: '2026-12-15',
          dateBasis: 'estimated',
          sourceRef: 'SPO20261016000821',
        },
      ],
    });
    const doc = (ref: string) =>
      lots.find((l) => l.sourceId.endsWith(`:${ref}`) || l.sourceId.endsWith(ref))?.sourceDocNo ??
      null;
    assert.equal(doc('row:1'), null);
    assert.equal(doc('recAb12Cd'), null);
    assert.equal(doc('a1b2c3d4-e5f6-7890-abcd-ef1234567890'), null);
    assert.equal(doc('DB26110000001'), 'DB26110000001');
    assert.equal(doc('SPO20261016000821'), 'SPO20261016000821');
  });
});
