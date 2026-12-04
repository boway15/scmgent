import {
  alertOwnerLabel,
  resolveAlertAction,
  resolveAlertLevel,
  type AlertAction,
  type AlertLevel,
  type PriceReason,
} from './alert-action.js';
import {
  effectiveShipDaysWithOpenTransit,
  resolveUnitAvgDaily,
  resolveUnitSupplyCoverage,
} from './alert-unit-supply-coverage.js';
import { MAX_COVERAGE_DAYS } from './alert-horizon-demand.js';
import { alertActionOverrides, type AlertDecisionPolicy } from '../rules/runtime.js';
import { parseSharesFromSnapshot } from './inventory-share-allocation.js';
import { readTurnoverSnapshot } from './inventory-turnover-snapshot.js';
import { fulfillmentRegionForCubeWarehouse } from './warehouse-zone.js';
import type { ClassifiedAlert } from './alert-action-index.js';
import type { SkuNetworkClassified } from './alert-sku-network-classify.js';
import type { AlertListSupply } from './alert-list-supply.js';

export const SYNTHETIC_REGION_ALERT_PREFIX = 'region:';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function makeSyntheticRegionAlertId(skuId: string, region: string): string {
  return `${SYNTHETIC_REGION_ALERT_PREFIX}${skuId}:${region.trim().toUpperCase()}`;
}

export function isSyntheticAlertId(id: string | null | undefined): boolean {
  if (!id) return true;
  if (id.startsWith(SYNTHETIC_REGION_ALERT_PREFIX) || id.startsWith('sku:')) return true;
  return !UUID_RE.test(id);
}

const REGION_ORDER = ['US', 'EU', 'UK', 'CA', 'OTHER', 'UNMAPPED'] as const;

export function normalizeAlertRegionCode(raw: string | null | undefined): string | null {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (!upper || upper === 'ALL') return null;
  if (upper === 'MX' || upper === 'BR') return 'EU';
  return upper;
}

function regionOrderRank(region: string): number {
  const idx = (REGION_ORDER as readonly string[]).indexOf(region);
  return idx >= 0 ? idx : REGION_ORDER.length;
}

const SALES_COUNTRY_REGION_MAP: Record<string, string> = {
  美国: 'US',
  US: 'US',
  USA: 'US',
  英国: 'UK',
  UK: 'UK',
  GB: 'UK',
  加拿大: 'CA',
  CA: 'CA',
  CAN: 'CA',
  德国: 'EU',
  法国: 'EU',
  意大利: 'EU',
  西班牙: 'EU',
  欧洲: 'EU',
  荷兰: 'EU',
  波兰: 'EU',
  捷克: 'EU',
  比利时: 'EU',
  瑞典: 'EU',
  墨西哥: 'EU',
  巴西: 'EU',
  日本: 'EU',
  澳洲: 'EU',
  澳大利亚: 'EU',
  DE: 'EU',
  FR: 'EU',
  IT: 'EU',
  ES: 'EU',
  EU: 'EU',
  NL: 'EU',
  PL: 'EU',
  MX: 'EU',
  BR: 'EU',
  JP: 'EU',
  AU: 'EU',
};

/** 从商品主数据受控 sales_country 词表解析履约区域（支持逗号/顿号/分号分隔）。 */
export function parseRegionsFromSalesCountry(raw: string | null | undefined): string[] {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  const out = new Set<string>();
  for (const token of text.split(/[,，、;；/|]+/)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const mapped =
      SALES_COUNTRY_REGION_MAP[trimmed] ?? SALES_COUNTRY_REGION_MAP[trimmed.toUpperCase()];
    if (mapped) out.add(mapped);
  }
  return [...out].sort(
    (a, b) => regionOrderRank(a) - regionOrderRank(b) || a.localeCompare(b),
  );
}

/** 从周转快照销售占比仓区推导履约区域（排除 OTHER）。 */
export function parseRegionsFromTurnoverShare(encodingMeta: unknown): string[] {
  const parsed = parseSharesFromSnapshot(readTurnoverSnapshot(encodingMeta));
  if (parsed.method !== 'sales_share' || !parsed.weights.length) return [];
  const out = new Set<string>();
  for (const weight of parsed.weights) {
    const region = fulfillmentRegionForCubeWarehouse(weight.warehouse);
    if (region && region !== 'OTHER') out.add(region);
  }
  return [...out].sort(
    (a, b) => regionOrderRank(a) - regionOrderRank(b) || a.localeCompare(b),
  );
}

/**
 * 确定单 SKU 在「SKU × 区域」视图下应展开的履约区域集合：
 * 1. 事实区域并集（开放预警 ∪ 已发布区域预测 ∪ 近90天区域日销 ∪ 开放物理仓批次）
 * 2. 若 1 为空：周转销售占比仓区归区
 * 3. 若 1、2 均空：商品主数据 sales_country 受控词表归区
 * 4. 仍为空：回退 UNMAPPED，确保与「SKU 全网」去重 SKU 100% 对齐
 */
export function resolveRegionsForSku(input: {
  factRegions?: Iterable<string>;
  encodingMeta?: unknown;
  salesCountry?: string | null;
}): string[] {
  const facts = new Set<string>();
  if (input.factRegions) {
    for (const raw of input.factRegions) {
      const code = normalizeAlertRegionCode(raw);
      if (code) facts.add(code);
    }
  }
  if (facts.size > 0) {
    // 若已有明确区域（US/EU/UK/CA/OTHER），不额外叠加纯兜底的 UNMAPPED，除非 UNMAPPED 本身是唯一区域
    if (facts.size > 1 && facts.has('UNMAPPED')) {
      facts.delete('UNMAPPED');
    }
    return [...facts].sort(
      (a, b) => regionOrderRank(a) - regionOrderRank(b) || a.localeCompare(b),
    );
  }

  const fromShare = parseRegionsFromTurnoverShare(input.encodingMeta);
  if (fromShare.length > 0) return fromShare;

  const fromCountry = parseRegionsFromSalesCountry(input.salesCountry);
  if (fromCountry.length > 0) return fromCountry;

  return ['UNMAPPED'];
}

export type SupplementRegionRowInput = {
  sku: SkuNetworkClassified;
  region: string;
  regionCountForSku: number;
  existingAlertId?: string | null;
  supply?: AlertListSupply | null;
  sales30d?: number | null;
  shippingLeadDays: number;
  today: string;
  policy?: AlertDecisionPolicy;
};

/**
 * 为尚未具备有效非-none 预警行的 (SKU, 履约区域) 计算分类结果：
 * - 优先按该区域真实三池与区域日均分档
 * - 单区域 SKU 无区域独立日均时继承全网分档（覆盖新品周转日均/纯库存滞销等）
 * - 多区域 SKU 无日均但该区有库存时按覆盖 9999 天归入 confirmed_slow
 */
export function classifySupplementRegionRow(input: SupplementRegionRowInput): ClassifiedAlert {
  const { sku, region, supply, today, policy } = input;
  const id = input.existingAlertId || makeSyntheticRegionAlertId(sku.skuId, region);
  const localQty = supply?.localQty ?? 0;
  const overseasQty = supply?.overseasQty ?? 0;
  const inTransitQty = supply?.inTransitQty ?? 0;
  const regionTotalQty = localQty + overseasQty + inTransitQty;

  const unitAvgDaily = resolveUnitAvgDaily({
    unitForecastAvgDaily: supply?.unitForecastAvgDaily,
    sales30d: input.sales30d,
    warehouseAvgDaily: supply?.warehouseAvgDaily,
  });

  let action: AlertAction;
  let priceReason: PriceReason | null;
  let level: AlertLevel | null;
  let onHandCoverageDays: number | null;
  let daysToStockout: number | null;
  let coverageDays: number | null;
  let bandDays: number | null;
  let onHandAlreadyOut = false;

  if (unitAvgDaily != null && unitAvgDaily > 0) {
    const cov = resolveUnitSupplyCoverage({
      localQty,
      overseasQty,
      inTransitQty,
      avgDaily: unitAvgDaily,
      today,
    });
    const rawOnHandDays = cov.onHandDays;
    const confirmedShipDays = rawOnHandDays != null ? Math.floor(rawOnHandDays) : null;
    const open = effectiveShipDaysWithOpenTransit({
      confirmedShipDays,
      overseasQty,
      inTransitQty,
      avgDaily: unitAvgDaily,
    });
    onHandAlreadyOut = open.onHandAlreadyOut;
    const shipDays =
      open.shipDays ??
      (cov.onHandTransitDays != null ? Math.floor(cov.onHandTransitDays) : null);
    const fullDays = cov.bandDays;
    const resolved = resolveAlertAction({
      shipDays,
      fullDays,
      shippingLeadDays: input.shippingLeadDays,
      hasShippableLots: sku.hasShippableLots,
      noise: false,
      totalLeadDays: supply?.totalLeadDays ?? sku.supply?.totalLeadDays ?? null,
      ...(policy ? alertActionOverrides(policy) : {}),
    });
    action = resolved.action === 'none' ? sku.networkAction : resolved.action;
    priceReason = resolved.action === 'none' ? sku.networkPriceReason : resolved.priceReason;
    level = resolveAlertLevel({
      action,
      shipDays,
      profileClass: supply?.forecastProfileClass ?? sku.supply?.forecastProfileClass ?? null,
      fullDays,
      totalLeadDays: supply?.totalLeadDays ?? sku.supply?.totalLeadDays ?? null,
      urgentSlackDays: policy?.shipSlackUrgentDays,
    });
    const usesShipDays = action === 'price' || action === 'ship_urgent' || action === 'ship';
    onHandCoverageDays = rawOnHandDays;
    daysToStockout = confirmedShipDays;
    coverageDays = fullDays;
    bandDays = usesShipDays ? shipDays : fullDays;
  } else if (input.regionCountForSku <= 1) {
    // 单区域 SKU 无区域独立日均（如新品仅有周转日均、仅工厂未发或全网清零）：直接对齐全网分档
    action = sku.networkAction;
    priceReason = sku.networkPriceReason;
    level = sku.level;
    onHandCoverageDays = sku.networkOnHandTransitDays ?? null;
    daysToStockout =
      sku.networkOnHandTransitDays != null && Number.isFinite(sku.networkOnHandTransitDays)
        ? Math.floor(sku.networkOnHandTransitDays)
        : null;
    coverageDays = sku.networkCoverageDays ?? null;
    bandDays =
      action === 'price' || action === 'ship_urgent' || action === 'ship'
        ? (sku.networkOnHandTransitDays ?? sku.networkCoverageDays ?? null)
        : (sku.networkCoverageDays ?? null);
  } else if (regionTotalQty > 0) {
    // 多区域 SKU：该区域有库存但无预测/近30日销量，同全网口径覆盖封顶 9999 天进确定性滞销
    action = 'confirmed_slow';
    priceReason = null;
    level = resolveAlertLevel({
      action,
      shipDays: null,
      profileClass: supply?.forecastProfileClass ?? sku.supply?.forecastProfileClass ?? null,
      fullDays: MAX_COVERAGE_DAYS,
      totalLeadDays: supply?.totalLeadDays ?? sku.supply?.totalLeadDays ?? null,
      urgentSlackDays: policy?.shipSlackUrgentDays,
    });
    onHandCoverageDays = overseasQty > 0 ? MAX_COVERAGE_DAYS : 0;
    daysToStockout = null;
    coverageDays = MAX_COVERAGE_DAYS;
    bandDays = MAX_COVERAGE_DAYS;
  } else {
    // 兜底：无库存也无日均，继承全网分档，确保不丢行
    action = sku.networkAction;
    priceReason = sku.networkPriceReason;
    level = sku.level;
    onHandCoverageDays = 0;
    daysToStockout = 0;
    coverageDays = sku.networkCoverageDays ?? 0;
    bandDays = sku.networkOnHandTransitDays ?? 0;
  }

  return {
    id,
    skuId: sku.skuId,
    skuCode: sku.skuCode,
    skuName: sku.skuName ?? '',
    warehouseCode: null,
    fulfillmentRegion: region,
    platform: null,
    projectGroup: sku.projectGroup ?? null,
    action,
    priceReason,
    level,
    ownerLabel: alertOwnerLabel(action, level),
    hasShippableLots: sku.hasShippableLots,
    hasUnallocatedLocal: false,
    onHandCoverageDays,
    daysToStockout,
    coverageDays,
    bandDays,
    onHandAlreadyOut,
  };
}
