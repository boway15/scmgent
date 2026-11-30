import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aggregateDraftBucketsForWarehouse,
  buildInventoryPositionMetrics,
  effectiveQtyWithProductionFallback,
  getInventoryPositionSourceMode,
  mapDraftStatusToBucket,
  mergeInventoryPosition,
  normalizeSnapshotForWarehouse,
  openDraftQty,
  resolveInventoryPositionFromSnapshot,
  resolvePlanningInventoryPositionFromSnapshots,
} from './inventory-position.js';
import { IN_PRODUCTION_WAREHOUSE } from './inventory-constants.js';
import { parseSharesFromSnapshot } from './inventory-share-allocation.js';

describe('inventory-position pure', () => {
  it('maps draft statuses to buckets', () => {
    assert.equal(mapDraftStatusToBucket('draft'), 'confirmedOpen');
    assert.equal(mapDraftStatusToBucket('confirmed'), 'confirmedOpen');
    assert.equal(mapDraftStatusToBucket('in_production'), 'inProduction');
    assert.equal(mapDraftStatusToBucket('ready_to_ship'), 'inProduction');
    assert.equal(mapDraftStatusToBucket('in_transit'), 'inTransit');
    assert.equal(mapDraftStatusToBucket('partial_received'), 'inProduction');
    assert.equal(mapDraftStatusToBucket('awaiting_inbound'), 'inProduction');
    assert.equal(mapDraftStatusToBucket('exception'), 'confirmedOpen');
    assert.equal(mapDraftStatusToBucket('received'), null);
    assert.equal(mapDraftStatusToBucket('cancelled'), null);
  });

  it('computes open qty', () => {
    assert.equal(openDraftQty(100, 30), 70);
    assert.equal(openDraftQty(10, 15), 0);
  });

  it('zeros in-production snapshot quantity for a physical warehouse', () => {
    const snapshot = normalizeSnapshotForWarehouse(
      {
        qtyAvailable: 100,
        qtyInTransit: 20,
        qtyInProduction: 75,
        qtyReserved: 10,
      },
      'US-WEST',
    );

    assert.deepEqual(snapshot, {
      qtyAvailable: 100,
      qtyInTransit: 20,
      qtyInProduction: 0,
      qtyReserved: 10,
    });
  });

  it('aggregates draft lines for one warehouse and tracks unassigned', () => {
    const { draftBuckets, sources, unassignedOpenQty } = aggregateDraftBucketsForWarehouse(
      [
        { draftId: 'a', status: 'submitted', openQty: 100, warehouseCode: 'US-WEST' },
        { draftId: 'b', status: 'in_transit', openQty: 50, warehouseCode: 'US-WEST' },
        { draftId: 'c', status: 'in_production', openQty: 20, warehouseCode: null },
        { draftId: 'd', status: 'exception', openQty: 5, warehouseCode: 'US-WEST' },
        { draftId: 'e', status: 'confirmed', openQty: 30, warehouseCode: 'US-EAST' },
      ],
      'US-WEST',
    );

    assert.deepEqual(draftBuckets, {
      confirmedOpen: 105,
      inTransit: 50,
      inProduction: 0,
    });
    assert.equal(unassignedOpenQty, 20);
    assert.equal(sources.length, 3);
    assert.ok(sources.some((source) => source.draftId === 'd' && source.atRisk === true));
  });

  it('drafts_fill_gap only fills zero snapshot buckets', () => {
    const result = mergeInventoryPosition({
      dedupeMode: 'drafts_fill_gap',
      snapshot: {
        qtyAvailable: 2400,
        qtyInTransit: 1000,
        qtyInProduction: 0,
        qtyReserved: 100,
      },
      draftBuckets: {
        inProduction: 500,
        inTransit: 2000,
        confirmedOpen: 300,
      },
      sources: [
        { source: 'snapshot', bucket: 'inTransit', qty: 1000 },
        {
          source: 'purchase_draft',
          bucket: 'inProduction',
          qty: 500,
          draftId: 'production-draft',
        },
        {
          source: 'purchase_draft',
          bucket: 'inTransit',
          qty: 2000,
          draftId: 'transit-draft',
        },
        {
          source: 'purchase_draft',
          bucket: 'confirmedOpen',
          qty: 300,
          draftId: 'confirmed-draft',
        },
      ],
    });
    assert.equal(result.qtyAvailable, 2400);
    assert.equal(result.qtyInTransit, 1000); // snapshot wins
    assert.equal(result.qtyInProduction, 500); // fill gap
    assert.equal(result.qtyConfirmedOpen, 300);
    assert.equal(result.qtyReserved, 100);
    assert.equal(result.effectiveQty, 2400 + 1000 + 500 + 300 - 100);
    assert.equal(result.dedupeMode, 'drafts_fill_gap');
    assert.deepEqual(
      result.sources.map(({ bucket, qty, draftId }) => ({ bucket, qty, draftId })),
      [
        { bucket: 'inTransit', qty: 1000, draftId: undefined },
        { bucket: 'inProduction', qty: 500, draftId: 'production-draft' },
        { bucket: 'confirmedOpen', qty: 300, draftId: 'confirmed-draft' },
      ],
    );
    assert.deepEqual(buildInventoryPositionMetrics(result).inventoryPosition.sources, result.sources);
  });

  it('does not imply a snapshot-winning draft in-transit quantity was counted', () => {
    const result = mergeInventoryPosition({
      dedupeMode: 'drafts_fill_gap',
      snapshot: {
        qtyAvailable: 0,
        qtyInTransit: 100,
        qtyInProduction: 0,
        qtyReserved: 0,
      },
      draftBuckets: {
        inProduction: 0,
        inTransit: 2000,
        confirmedOpen: 0,
      },
      sources: [
        { source: 'snapshot', bucket: 'inTransit', qty: 100 },
        {
          source: 'purchase_draft',
          bucket: 'inTransit',
          qty: 2000,
          draftId: 'draft-in-transit',
        },
      ],
    });

    assert.equal(result.qtyInTransit, 100);
    assert.equal(result.effectiveQty, 100);
    assert.deepEqual(result.sources, [{ source: 'snapshot', bucket: 'inTransit', qty: 100 }]);
  });

  it('snapshot_only ignores drafts', () => {
    const result = mergeInventoryPosition({
      dedupeMode: 'snapshot_only',
      snapshot: {
        qtyAvailable: 100,
        qtyInTransit: 0,
        qtyInProduction: 0,
        qtyReserved: 0,
      },
      draftBuckets: { inProduction: 50, inTransit: 20, confirmedOpen: 10 },
    });
    assert.equal(result.effectiveQty, 100);
    assert.equal(result.qtyConfirmedOpen, 0);
  });

  it('resolveInventoryPositionFromSnapshot matches normalize + merge snapshot_only', () => {
    const fromHelper = resolveInventoryPositionFromSnapshot({
      warehouseCode: 'US-WEST',
      qtyAvailable: 100,
      qtyInTransit: 20,
      qtyInProduction: 75,
      qtyReserved: 10,
      dedupeMode: 'snapshot_only',
    });
    const snapshot = normalizeSnapshotForWarehouse(
      {
        qtyAvailable: 100,
        qtyInTransit: 20,
        qtyInProduction: 75,
        qtyReserved: 10,
      },
      'US-WEST',
    );
    const merged = mergeInventoryPosition({
      dedupeMode: 'snapshot_only',
      snapshot,
      draftBuckets: { inProduction: 0, inTransit: 0, confirmedOpen: 0 },
      sources: [
        { source: 'snapshot', bucket: 'available', qty: 100 },
        { source: 'snapshot', bucket: 'inTransit', qty: 20 },
        { source: 'snapshot', bucket: 'reserved', qty: 10 },
      ],
    });

    assert.equal(fromHelper.qtyAvailable, merged.qtyAvailable);
    assert.equal(fromHelper.qtyInProduction, 0);
    assert.equal(fromHelper.qtyInTransit, merged.qtyInTransit);
    assert.equal(fromHelper.effectiveQty, 100 + 20 - 10);
    assert.equal(fromHelper.dedupeMode, 'snapshot_only');
    assert.deepEqual(fromHelper.sources, merged.sources);
  });

  it('resolveInventoryPositionFromSnapshot keeps production qty only on IN-PRODUCTION warehouse', () => {
    const pos = resolveInventoryPositionFromSnapshot({
      warehouseCode: IN_PRODUCTION_WAREHOUSE,
      qtyAvailable: 5,
      qtyInTransit: 3,
      qtyInProduction: 40,
      qtyReserved: 0,
      dedupeMode: 'snapshot_only',
    });
    assert.equal(pos.qtyAvailable, 0);
    assert.equal(pos.qtyInTransit, 0);
    assert.equal(pos.qtyInProduction, 40);
    assert.equal(pos.effectiveQty, 40);
  });

  it('sum_both adds drafts on top of snapshot', () => {
    const result = mergeInventoryPosition({
      dedupeMode: 'sum_both',
      snapshot: {
        qtyAvailable: 100,
        qtyInTransit: 10,
        qtyInProduction: 5,
        qtyReserved: 0,
      },
      draftBuckets: { inProduction: 50, inTransit: 20, confirmedOpen: 10 },
    });
    assert.equal(result.qtyInProduction, 55);
    assert.equal(result.qtyInTransit, 30);
    assert.equal(result.qtyConfirmedOpen, 10);
    assert.equal(result.effectiveQty, 100 + 55 + 30 + 10);
  });

  it('allocates OVERSEAS stock to physical warehouses by sales share', () => {
    const share = parseSharesFromSnapshot({ 美东: '0.6', 美西: '0.4' });
    const east = resolvePlanningInventoryPositionFromSnapshots({
      warehouseCode: 'US-EAST',
      nativeSnapshot: null,
      overseasSnapshot: { qtyAvailable: 100, qtyInTransit: 0, qtyInProduction: 0, qtyReserved: 0 },
      share,
      dedupeMode: 'snapshot_only',
      positionSource: 'turnover_share',
    });
    const west = resolvePlanningInventoryPositionFromSnapshots({
      warehouseCode: 'US-WEST',
      nativeSnapshot: null,
      overseasSnapshot: { qtyAvailable: 100, qtyInTransit: 0, qtyInProduction: 0, qtyReserved: 0 },
      share,
      dedupeMode: 'snapshot_only',
      positionSource: 'turnover_share',
    });

    assert.equal(east.qtyAvailable, 60);
    assert.equal(west.qtyAvailable, 40);
    assert.equal(east.effectiveQty, 60);
  });

  it('prefers native warehouse snapshot over OVERSEAS allocation', () => {
    const share = parseSharesFromSnapshot({ 美东: '1' });
    const pos = resolvePlanningInventoryPositionFromSnapshots({
      warehouseCode: 'US-EAST',
      nativeSnapshot: { qtyAvailable: 25, qtyInTransit: 0, qtyInProduction: 0, qtyReserved: 0 },
      overseasSnapshot: { qtyAvailable: 100, qtyInTransit: 0, qtyInProduction: 0, qtyReserved: 0 },
      share,
      dedupeMode: 'snapshot_only',
      positionSource: 'turnover_share',
    });
    assert.equal(pos.qtyAvailable, 25);
    assert.equal(pos.effectiveQty, 25);
  });

  it('warehouse_facts uses fact on_hand and transit without share fallback', () => {
    const share = parseSharesFromSnapshot({ 美东: '1' });
    const withFacts = resolvePlanningInventoryPositionFromSnapshots({
      warehouseCode: 'US-EAST',
      nativeSnapshot: { qtyAvailable: 0, qtyInTransit: 0, qtyInProduction: 15, qtyReserved: 0 },
      overseasSnapshot: { qtyAvailable: 100, qtyInTransit: 40, qtyInProduction: 0, qtyReserved: 0 },
      share,
      positionSource: 'warehouse_facts',
      factSnapshot: { qtyAvailable: 33, qtyInTransit: 7 },
      dedupeMode: 'snapshot_only',
    });
    assert.equal(withFacts.qtyAvailable, 33);
    assert.equal(withFacts.qtyInTransit, 7);
    assert.equal(withFacts.qtyInProduction, 0);
    assert.equal(withFacts.effectiveQty, 40);

    const missingFacts = resolvePlanningInventoryPositionFromSnapshots({
      warehouseCode: 'US-EAST',
      nativeSnapshot: null,
      overseasSnapshot: { qtyAvailable: 100, qtyInTransit: 0, qtyInProduction: 0, qtyReserved: 0 },
      share,
      positionSource: 'warehouse_facts',
      factSnapshot: null,
      dedupeMode: 'snapshot_only',
    });
    assert.equal(missingFacts.qtyAvailable, 0);
    assert.equal(missingFacts.qtyInTransit, 0);
    assert.equal(missingFacts.effectiveQty, 0);
  });

  it('reads INVENTORY_POSITION_SOURCE env', () => {
    assert.equal(getInventoryPositionSourceMode({}), 'stock_position');
    assert.equal(
      getInventoryPositionSourceMode({ INVENTORY_POSITION_SOURCE: 'warehouse_facts' }),
      'warehouse_facts',
    );
    assert.equal(
      getInventoryPositionSourceMode({ INVENTORY_POSITION_SOURCE: 'turnover_share' }),
      'turnover_share',
    );
    assert.equal(
      getInventoryPositionSourceMode({ INVENTORY_POSITION_SOURCE: 'stock_position' }),
      'stock_position',
    );
  });

  it('fills region production once only when warehouse positions contain none', () => {
    assert.equal(
      effectiveQtyWithProductionFallback(
        [
          { effectiveQty: 100, qtyInProduction: 0 },
          { effectiveQty: 50, qtyInProduction: 0 },
        ],
        25,
      ),
      175,
    );
    assert.equal(
      effectiveQtyWithProductionFallback(
        [
          { effectiveQty: 120, qtyInProduction: 20 },
          { effectiveQty: 50, qtyInProduction: 0 },
        ],
        25,
      ),
      170,
    );
  });
});
