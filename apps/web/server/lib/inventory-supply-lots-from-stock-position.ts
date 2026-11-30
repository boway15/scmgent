import type { BuiltSupplyLot, ProductionStatus, SupplyLotPool } from './inventory-supply-lots.js';
import type { StockStage } from './stock-position.js';
import { classifyWarehouseZone, warehouseZoneByCode } from './warehouse-zone.js';

export type StockPositionLotInput = {
  skuId: string;
  skuCode: string;
  stage: string;
  locationCode: string;
  qty: number;
  availableAt: string | null;
  dateBasis: string;
  sourceRef: string;
};

function poolForStage(stage: string): SupplyLotPool | null {
  if (stage === 'overseas' || stage === 'platform') return 'overseas';
  if (stage === 'transit') return 'in_transit';
  if (stage === 'factory_wip' || stage === 'factory_ready' || stage === 'factory_pending') {
    return 'local';
  }
  return null;
}

function productionStatusForStage(stage: string): ProductionStatus | null {
  if (stage === 'factory_ready') return 'completed';
  if (stage === 'factory_wip' || stage === 'factory_pending') return 'in_production';
  return null;
}

function warehouseForStage(stage: string, locationCode: string): string {
  if (stage === 'factory_wip' || stage === 'factory_ready' || stage === 'factory_pending') {
    return 'IN-PRODUCTION';
  }
  if (locationCode === 'UNASSIGNED') return 'OVERSEAS';
  return locationCode.slice(0, 100);
}

const UUID_LIKE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function sourceDocNoFromRef(sourceRef: string): string | null {
  if (!sourceRef) return null;
  if (/^row:\d+$/.test(sourceRef)) return null;
  if (/^rec[A-Za-z0-9]+$/.test(sourceRef)) return null;
  if (UUID_LIKE.test(sourceRef)) return null;
  return sourceRef;
}

function zoneAndDocFields(
  stage: string,
  pool: SupplyLotPool,
  locationCode: string,
  sourceRef: string,
  availableAt: string | null,
): Pick<BuiltSupplyLot, 'zoneCode' | 'sourceDocNo' | 'shipReadyAt'> {
  if (pool === 'overseas') {
    let zoneCode = classifyWarehouseZone(locationCode)?.zoneCode ?? null;
    if (!zoneCode) {
      zoneCode = warehouseZoneByCode(locationCode)?.code ?? null;
    }
    return {
      zoneCode,
      sourceDocNo: null,
      shipReadyAt: null,
    };
  }
  if (pool === 'in_transit') {
    // 调拨「目的仓」常被解析为仓区码（US-EAST / DE）；能从仓名归区时也写入 zoneCode，供抽屉拆「仓区 | 仓库」
    let zoneCode = classifyWarehouseZone(locationCode)?.zoneCode ?? null;
    if (!zoneCode) {
      zoneCode = warehouseZoneByCode(locationCode)?.code ?? null;
    }
    return {
      zoneCode,
      sourceDocNo: sourceDocNoFromRef(sourceRef),
      shipReadyAt: null,
    };
  }
  if (pool === 'local') {
    return {
      zoneCode: null,
      sourceDocNo: sourceDocNoFromRef(sourceRef),
      shipReadyAt: availableAt,
    };
  }
  return { zoneCode: null, sourceDocNo: null, shipReadyAt: null };
}

/** Phase 2：事实表权威行 → 三池批次（不做残差） */
export function buildLotsFromStockPositions(params: {
  rows: StockPositionLotInput[];
  today: string;
}): { lots: BuiltSupplyLot[]; eligibleLots: BuiltSupplyLot[] } {
  const lots: BuiltSupplyLot[] = [];

  for (const row of params.rows) {
    if (row.qty <= 0 || !row.skuId) continue;
    const pool = poolForStage(row.stage);
    if (!pool) continue;

    const dateUnknown = row.dateBasis === 'unknown' || !row.availableAt;
    const etaEstimated = row.dateBasis === 'estimated' || row.dateBasis === 'unknown';
    const availableAt =
      row.availableAt ??
      (pool === 'overseas' ? params.today : null);

    const extra = zoneAndDocFields(row.stage, pool, row.locationCode, row.sourceRef, row.availableAt);

    lots.push({
      skuId: row.skuId,
      warehouseCode: warehouseForStage(row.stage, row.locationCode),
      pool,
      qty: row.qty,
      productionStatus: productionStatusForStage(row.stage),
      availableAt: pool === 'overseas' ? availableAt ?? params.today : availableAt,
      source: 'stock_position',
      // 唯一键含 source+sourceId+pool+warehouse；同仓多 SKU / 同 SKU 多在途行都需区分
      sourceId: `${row.skuId}:${row.stage}:${row.locationCode}:${row.sourceRef}`.slice(0, 100),
      status: 'open',
      etaEstimated: pool === 'overseas' ? false : etaEstimated,
      dateUnknown: pool === 'overseas' ? false : dateUnknown,
      shipReadiness: pool === 'in_transit' ? 'shipped' : undefined,
      ...extra,
    });
  }

  const eligibleLots = lots.filter((lot) => {
    if (!lot.availableAt) return false;
    if (lot.pool === 'local') {
      if (lot.productionStatus === 'in_production' || lot.productionStatus === 'qc_pending') {
        return false;
      }
    }
    return true;
  });

  return { lots, eligibleLots };
}

export type { StockStage };
