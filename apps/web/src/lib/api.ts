import { apiFetch, apiUrl } from './base-path';
import { showDownloadQueuedNotice } from './download-notice';
import type { HorizonBand } from './forecast-horizon-meta';
import { appendProductScopeQuery, type ProductScope } from './product-scope';
import type { SalesAnalyticsCubePayload } from './sales-analytics-types';

// -- 存销分析 Cube DTO（与 server lib/inventory-sales-cube.ts 对齐） -------
export type InventorySalesCubeMeta = {
  warehouses: string[];
  thresholds: {
    overstockThresholdDays: number;
    slowMovingDailyMax: number;
    slowMovingMinCoverageDays: number;
    version: string;
  };
  sourceStats?: Record<string, number | string | null>;
};

export type InventorySalesAnalyticsStatus = {
  running: boolean;
  ready: {
    runId: string | null;
    snapshotDate: string | null;
    sourceTurnoverDate: string | null;
    sourceSalesAsOf: string | null;
    rowCount: number | null;
    meta: InventorySalesCubeMeta | null;
    finishedAt: string | null;
  };
  failed: {
    runId: string | null;
    errorMessage: string | null;
    createdAt: string | null;
  } | null;
  skipped: {
    runId: string | null;
    message: string | null;
    createdAt: string | null;
  } | null;
};

export type InventorySalesAnalyticsRowItem = {
  id: string;
  skuId: string;
  skuCode: string;
  warehouseCode: string;
  productScope: string;
  category: string | null;
  lifecycle: string | null;
  salesCountry: string | null;
  qtyAvailable: number;
  qtyInTransit: number;
  /** 国内未发（已下单供应商未发出）；不计入有效供给 */
  qtyDomesticUnshipped: number;
  effectiveQty: number;
  shareMethod: string;
  shareWeight: number | null;
  sales7d: number | null;
  sales14d: number | null;
  sales30d: number | null;
  avgDaily30d: number | null;
  coverDays: number | null;
  sellThrough30d: number | null;
  primaryRisk: string | null;
  riskTags: string[];
};

export type InventorySalesAnalyticsRowsResponse = {
  items: InventorySalesAnalyticsRowItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    rowCount: number;
    stockoutRisk: number;
    slowMoving: number;
    imbalance: number;
    unallocated: number;
  };
  meta: {
    runId: string | null;
    snapshotDate: string | null;
  };
};

export type InventorySalesAnalyticsSkuDetail = {
  rows: InventorySalesAnalyticsRowItem[];
  queryReconcile: {
    available: boolean;
    note?: string;
    highlights?: Record<string, string>;
  } | null;
};

export type InventorySalesBreakdownBucket = {
  key: string;
  label: string;
  rowCount: number;
  effectiveQtySum: number;
  sales30dSum: number;
};

export type InventorySalesAnalyticsOverview = {
  totals: {
    rowCount: number;
    effectiveQtySum: number;
    sales7dSum: number;
    sales14dSum: number;
    sales30dSum: number;
    avgCoverDays: number | null;
    withVelocityRowCount: number;
    stockoutRisk: number;
    slowMoving: number;
    imbalance: number;
    unallocated: number;
  };
  breakdowns: {
    byRisk: InventorySalesBreakdownBucket[];
    byWarehouse: InventorySalesBreakdownBucket[];
    byCategory: InventorySalesBreakdownBucket[];
    byLifecycle: InventorySalesBreakdownBucket[];
    byCoverBand: InventorySalesBreakdownBucket[];
  };
  meta: {
    runId: string | null;
    snapshotDate: string | null;
    sourceSalesAsOf: string | null;
    coverBandsVersion: string;
  };
};

function appendRepeatedQuery(qs: URLSearchParams, key: string, values?: string[]) {
  for (const value of values ?? []) {
    const trimmed = value.trim();
    if (trimmed) qs.append(key, trimmed);
  }
}

export type MenuNode = {
  id: string;
  name: string;
  code: string;
  icon?: string | null;
  path?: string | null;
  sortOrder: number;
  isLeaf: boolean;
  children?: MenuNode[];
};

export type PaginatedResult<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};

export type AsyncExportQueued = {
  kind: 'queued';
  jobId: string;
  message: string;
  downloadCenterPath: string;
};

export type ExportOutcome = AsyncExportQueued | { kind: 'downloaded' };

export type DownloadJob = {
  id: string;
  jobType: string;
  title: string;
  fileName: string;
  status: 'pending' | 'running' | 'ready' | 'failed' | 'cancelled' | 'expired';
  fileSize: number | null;
  contentType: string | null;
  rowCount: number | null;
  errorMessage: string | null;
  expiresAt: string;
  createdAt: string;
  finishedAt: string | null;
};

export type User = {
  id: string;
  name: string;
  email: string;
  role: { id: string; name: string; code: string };
};

export type Sku = {
  id: string;
  code: string;
  name: string;
  unit: string;
  spuId?: string | null;
  category?: string | null;
  specAttrs?: Record<string, string> | null;
  barcode?: string | null;
  leadTimeDays?: number | null;
  moq?: number | null;
  unitCost?: string | null;
  merchantCode?: string | null;
  merchantName?: string | null;
  replenishLight?: ReplenishLight;
  commercialStatus?: string | null;
  commercialStatusLocked?: boolean;
  isActive: boolean;
};

export type PurchaseDraftStatus =
  | 'draft'
  | 'confirmed'
  | 'in_production'
  | 'ready_to_ship'
  | 'in_transit'
  | 'partial_received'
  | 'received'
  | 'exception'
  | 'cancelled';

export type ProcurementListType = 'bulk_stock_request' | 'purchase_follow_up';

export type CostingProjectStatus =
  | 'draft'
  | 'extracting'
  | 'bom_draft'
  | 'bom_ready'
  | 'costed'
  | 'extract_failed';

export type CostingBomConfidence = 'high' | 'medium' | 'low';

export type CostingProject = {
  id: string;
  projectNo: string;
  name: string;
  category: string | null;
  skuId: string | null;
  status: CostingProjectStatus;
  extractError: string | null;
  confirmedBomAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CostingBomLine = {
  id: string;
  projectId: string;
  lineNo: number;
  category: string;
  materialName: string;
  spec: string | null;
  unit: string;
  qtyNet: string;
  lossRate: string;
  qtyGross: string;
  sourceRef: string | null;
  confidence: CostingBomConfidence;
  notes: string | null;
  isManual: boolean;
};

export type CostingExtractRun = {
  id: string;
  projectId: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  pageFrom: number | null;
  pageTo: number | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
};

export type CostingProjectDetail = CostingProject & {
  attachments: Array<{
    id: string;
    kind: 'source' | 'page_image' | 'page_text';
    pageNo: number | null;
    fileName: string;
    contentType: string;
  }>;
  lines: CostingBomLine[];
  pageCount: number;
  hasSource: boolean;
};

export type ProcurementListConfig = {
  listType: ProcurementListType;
  label: string;
  menuCode: string;
  configured: boolean;
  appTokenConfigured: boolean;
  tableIdConfigured: boolean;
  tableEnvKey: string;
  appTokenEnvKeys: string[];
  tableId?: string;
};

export type ProcurementListMeta = {
  listType: ProcurementListType;
  label: string;
  configured: boolean;
  tableId?: string;
  columnOrder: string[];
  rowCount: number;
  lastSyncAt: string | null;
  lastSyncSource: 'feishu' | 'upload' | 'feishu_push' | 'clear' | null;
  lastSyncByName: string | null;
  updatedAt: string | null;
};

export type ProcurementListRow = {
  id: string;
  rowIndex: number;
  bitableRecordId?: string | null;
  rowData: Record<string, string>;
  createdAt: string;
};

export type CostingProvenanceTag =
  | '设计明示'
  | '规则开料'
  | '模板补全'
  | '库价'
  | '本单补价'
  | '人工修改';

export type CostingExtractSnapshot = {
  materialName: string;
  spec: string | null;
  qtyNet: number;
  origin: string;
  sourceRef: string | null;
};

export type CostingReviewIssue = {
  lineId?: string;
  materialName: string;
  code:
    | 'missing_price'
    | 'missing_qty'
    | 'missing_thickness'
    | 'unmatched'
    | 'template_pending'
    | 'low_confidence'
    | 'inferred_cut'
    | 'front_rail_qty_conflict';
  severity: 'block' | 'warn';
  message: string;
};

export type CostingPriceBookItem = {
  id: string;
  category: string;
  materialName: string;
  spec: string;
  standard: string;
  unit: string;
  unitPrice: string;
  notes: string | null;
  regionId: string | null;
  factoryId: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CostingProjectListItem = {
  id: string;
  projectNo: string;
  name: string;
  category: string | null;
  regionName: string | null;
  factoryName: string | null;
  status: string;
  updatedAt: string;
};

export type CostingMatchScope = 'factory' | 'region' | 'global';

export type CostingBomLineInput = {
  category: string;
  materialName: string;
  spec?: string | null;
  unit: string;
  qtyNet: number;
  lossRate?: number;
  sourceRef?: string | null;
  confidence?: 'high' | 'medium' | 'low';
  notes?: string | null;
  unitPriceOverride?: number | null;
  processOverrides?: Record<string, number | null>;
  substrate?: string | null;
  isManual?: boolean;
};

export type CostingBomLine = {
  id: string;
  lineNo: number;
  category: string;
  materialName: string;
  spec: string | null;
  unit: string;
  qtyNet: string;
  lossRate: string;
  qtyGross: string;
  sourceRef: string | null;
  confidence: 'high' | 'medium' | 'low';
  notes: string | null;
  isManual: boolean;
  origin: string;
  substrate?: string | null;
  priceBookId: string | null;
  unitPriceOverride: string | null;
  processOverrides?: Record<string, number | null>;
  matchStatus: 'exact' | 'name_only' | 'unmatched';
  matchScope?: CostingMatchScope | null;
  effectiveUnitPrice: number | null;
  lineAmount: number;
  provenanceTags?: CostingProvenanceTag[];
  extractSnapshot?: CostingExtractSnapshot | null;
  extractDiff?: string | null;
};

export type CostingFeeItem = {
  name: string;
  rate: number;
  amount: number;
  scope: CostingMatchScope;
};

export type CostingBoardSheetRow = {
  lineId?: string;
  materialName: string;
  substrate: string;
  thicknessMm: number | null;
  lengthMm: number;
  widthMm: number;
  usableWidthMm: number;
  usableLengthMm: number;
  qty: number;
  sheetPrice: number;
  piecesPerSheet: number;
  boardCost: number;
  cutMeters: number;
  cutRate: number;
  cutAmount: number;
  bandMeters: number;
  bandRate: number;
  bandAmount: number;
  drillCount: number;
  drillRate: number;
  drillAmount: number;
  grooveMeters: number;
  grooveRate: number;
  grooveAmount: number;
  paintAreaM2: number;
  paintRate: number;
  paintAmount: number;
  subtotal: number;
  pricingMode: 'sheet' | 'area';
};

export type CostingSummary = {
  materialAmount: number;
  processAmount: number;
  feeAmount: number;
  totalAmount: number;
  byCategory: Array<{ category: string; amount: number; share: number }>;
  feeItems: CostingFeeItem[];
  missingPriceCount: number;
  missingQtyCount: number;
  lines: Array<{ qtyGross: number; effectiveUnitPrice: number | null; lineAmount: number }>;
  boardSheet?: CostingBoardSheetRow[];
};

export type CostingHardwareFact = { name: string; spec: string; qty: number };

export type CostingComputeBlocker = {
  lineId?: string;
  materialName: string;
  reason: 'missing_price' | 'missing_qty' | 'missing_thickness';
};

export type CostingProjectDetail = {
  id: string;
  projectNo: string;
  name: string;
  category: string | null;
  constructionType: string | null;
  drawerCount: number | null;
  defaultSubstrate: string | null;
  carcassThicknessMm: number | null;
  drawerBottomThicknessMm: number | null;
  sideThicknessMm: number | null;
  backThicknessMm: number | null;
  bottomThicknessMm: number | null;
  structureSummary: string | null;
  designPrinciples: string | null;
  hardwareFacts: CostingHardwareFact[];
  otherHardwarePct: number | null;
  regionId: string | null;
  factoryId: string | null;
  status: string;
  extractError: string | null;
  lines: CostingBomLine[];
  summary: CostingSummary;
  costComputedAt: string | null;
  costStale: boolean;
  applyFactsStale?: boolean;
  computeBlockers: CostingComputeBlocker[];
  reviewIssues: CostingReviewIssue[];
  priceAsOf: string;
  hasSourceAttachment: boolean;
  pageCount: number;
  structureBrief: {
    title: string;
    summary: string;
    items: string[];
    slots: string[];
  };
  latestExtractRun: Pick<
    CostingExtractRun,
    'id' | 'status' | 'errorMessage' | 'rawResponse'
  > | null;
};

export type CostingExtractRun = {
  id: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  pageFrom: number | null;
  pageTo: number | null;
  errorMessage: string | null;
  rawResponse: unknown;
  batchCurrent: number;
  batchTotal: number;
  startedAt: string | null;
  finishedAt: string | null;
};

export type CostingRegion = {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
};

export type CostingFactory = {
  id: string;
  code: string;
  name: string;
  regionId: string | null;
  sortOrder: number;
  isActive: boolean;
  packProfile?: {
    cornerAllowanceMm?: number;
    foamThicknessMm?: number;
    foamYuanPerM3?: number;
    cartonYuanPerM2?: number;
    cornerYuanEach?: number;
  } | null;
};

export type CostingPackProfileInput = {
  cornerAllowanceMm?: number;
  foamThicknessMm?: number;
  foamYuanPerM3?: number;
  cartonYuanPerM2?: number;
  cornerYuanEach?: number;
};

export type CostingFeeRate = {
  id: string;
  name: string;
  rate: string;
  regionId: string;
  factoryId: string;
  isActive: boolean;
  sortOrder: number;
};

export type ReplenishLight = 'red' | 'yellow' | 'green';

export type InventoryHealth = 'red' | 'yellow' | 'green' | 'blue' | 'gray';

export type SafetyStockMethod = 'coverage_days' | 'z_demand' | 'z_demand_leadtime';

export type SafetyStockSuggestionView = {
  skuId: string;
  skuCode: string;
  warehouseCode: string;
  configured: {
    safetyStockDays: number | null;
    safetyStockQty: number;
    reorderPoint: number;
    safetyStockMethod: SafetyStockMethod;
  };
  suggested: {
    safetyStockQty: number | null;
    safetyStockDays: number | null;
    reorderPoint: number | null;
    confidence: 'high' | 'medium' | 'low';
    flags: string[];
  };
  deltaDays: number | null;
  deltaQty: number | null;
  deltaPctDays: number | null;
};

export type Spu = {
  id: string;
  code: string;
  name: string;
  category?: string | null;
  brand?: string | null;
  description?: string | null;
  moq?: number | null;
  isActive: boolean;
};

export type Merchant = {
  id: string;
  code: string;
  name: string;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  countryCode?: string | null;
  paymentTerms?: string | null;
  productionLeadDays?: number | null;
  remark?: string | null;
  isActive: boolean;
};

export type TransportMode = 'fcl' | 'lcl' | 'air' | 'express' | 'rail' | 'truck_air' | 'direct';

export type LeadTimeProfile = {
  id: string;
  merchantCode?: string | null;
  originLocation?: string | null;
  destinationWarehouseCode: string;
  transportMode?: TransportMode | null;
  productionDays: number;
  domesticDays: number;
  bookingDays: number;
  transitDays: number;
  customsDays: number;
  inboundDays: number;
  leadTimeStdDev?: number | null;
  isDefault: boolean;
  sourceSystem?: string | null;
  externalId?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LeadTimeProfileInput = Omit<
  LeadTimeProfile,
  'id' | 'createdAt' | 'updatedAt'
> & { id?: string };

export type ShipmentStatus =
  | 'booked'
  | 'loaded'
  | 'departed'
  | 'arrived_port'
  | 'customs'
  | 'received_wh'
  | 'available'
  | 'cancelled';

export type ShipmentMilestone = {
  id: string;
  shipmentId: string;
  milestone: Exclude<ShipmentStatus, 'cancelled'>;
  plannedAt?: string | null;
  actualAt?: string | null;
  remark?: string | null;
  delayDays?: number | null;
  createdAt: string;
};

export type Shipment = {
  id: string;
  shipmentNo: string;
  draftId?: string | null;
  planItemId?: string | null;
  skuId: string;
  qty: number;
  containerNo?: string | null;
  bookingRef?: string | null;
  trackingNo?: string | null;
  transportMode?: string | null;
  destinationWarehouseCode?: string | null;
  status: ShipmentStatus;
  etaAvailable?: string | null;
  sourceSystem?: string | null;
  externalId?: string | null;
  delayDays: number;
  milestones: ShipmentMilestone[];
  createdAt: string;
  updatedAt: string;
};

export type ShipmentMilestoneInput = {
  milestone: ShipmentMilestone['milestone'];
  plannedAt?: string | null;
  actualAt?: string | null;
  remark?: string | null;
};

export type InventoryPositionBreakdown = {
  qtyAvailable: number;
  qtyInProduction: number;
  qtyInTransit: number;
  qtyConfirmedOpen: number;
  qtyReserved: number;
  qtyBackorder: number;
  effectiveQty: number;
  sources: Array<{
    source: 'snapshot' | 'purchase_draft';
    bucket: string;
    qty: number;
    draftId?: string;
    atRisk?: boolean;
  }>;
  dedupeMode: 'snapshot_only' | 'drafts_fill_gap' | 'sum_both';
  unassignedOpenQty: number;
};

export type ResolvedLeadTime = {
  productionDays: number;
  domesticDays: number;
  bookingDays: number;
  transitDays: number;
  customsDays: number;
  inboundDays: number;
  shippingDays: number;
  inboundBufferDays: number;
  totalLeadDays: number;
  profileId?: string | null;
  merchantCode?: string | null;
  warehouseCode: string;
};

export type NetworkSupplyPools = {
  localQty: number;
  inTransitQty: number;
  overseasQty: number;
  dateUnknownQty: number;
  nearestAvailableAt: string | null;
};

export type NetworkWarehouseSummary = {
  warehouseCode: string;
  effectiveQty: number;
  nearestAvailableAt: string | null;
  stockoutDateConfirmed?: string | null;
  coverageDays?: number | null;
  healthStatus?: InventoryHealth | null;
};

export type SkuPlanningView = {
  skuId: string;
  skuCode: string;
  warehouseCode: string;
  scope: 'network' | 'warehouse';
  position: InventoryPositionBreakdown;
  leadTime: ResolvedLeadTime;
  avgDaily: number;
  demandSource: 'forecast' | 'historical';
  coverageDays: number;
  safetyStockDays: number;
  reorderPoint?: number;
  suggestedQty: number;
  suggestedDate: string;
  healthStatus: InventoryHealth;
  /** 覆盖天数影子灯 */
  coverageHealthStatus?: InventoryHealth | string;
  etaAvailableNearest?: string | null;
  stockoutDateEstimate?: string | null;
  timeline?: {
    today: string;
    windowDays: number;
    totalLeadDays: number;
    stockoutDateConfirmed: string | null;
    stockoutDateExpected: string | null;
    safetyBreachDateConfirmed: string | null;
    reorderDate: string | null;
    tooLateForNewPo: boolean;
    uncoverableByNewPo: boolean;
    suggestedQty: number;
    suggestedQtyGross?: number;
    points: Array<{
      horizonDays: number;
      asOf: string;
      confirmedEnding: number;
      expectedEnding: number;
      plannedInbound: number;
      cumulativeDemand: number;
      supplyEvents: Array<{ pool: string; qty: number; availableAt: string; supplyClass: string }>;
    }>;
  };
  allocation?: {
    method: 'sales_share' | 'native_warehouse' | 'unallocated';
    snapshotDate: string | null;
    overseasTotal: number;
    allocatedQty: number;
    undatedTransitQty: number;
    shareSumWarning: boolean;
  };
  unallocatedNetworkQty?: number;
  supplyPools?: NetworkSupplyPools;
  warehouses?: NetworkWarehouseSummary[];
  planningDemandSource?: 'demand_plan' | 'forecast';
  planningDemandFlags?: string[];
  championStockoutDateConfirmed?: string | null;
  championSuggestedQty?: number | null;
  inStockDayRatio?: number | null;
  confirmedCoverageDays?: number | null;
  needsManualConfirm?: boolean;
  demandGateFlags?: string[];
  demandUnconstrainedDaily?: number | null;
  demandStockoutDays?: number | null;
  demandCapped?: boolean;
  suggestedQtyGross?: number | null;
  latePoActions?: Array<{
    kind: 'transfer' | 'fast_ship' | 'accept_stockout';
    label: string;
    detail: string;
    qty?: number;
    days?: number;
  }>;
  isAccessory?: boolean;
};

export type DemandPlanChampionForecastVersion = {
  id: string;
  versionNo: string;
  versionName: string;
};

export type DemandPlanVersionListItem = {
  id: string;
  versionNo: string;
  versionName: string;
  status: string;
  projectGroup: string;
  warehouseCode: string;
  startWeek?: string | null;
  horizonWeeks?: number | null;
  startMonth?: string;
  horizonMonths?: number | null;
  championForecastVersionId?: string | null;
  publishedAt?: string | null;
  createdAt?: string;
  createdByName?: string | null;
};

export type DemandPlanMonthRow = {
  id: string;
  skuId?: string;
  skuCode?: string;
  period: string;
  systemDailyAvg: string;
  manualDailyAvg: string | null;
  championForecastDaily: string | null;
  source: string;
  adjustReason?: string | null;
};

export type DemandPlanWeekRow = DemandPlanMonthRow & {
  skuName?: string | null;
  platform?: string;
  profileSegment?: string | null;
  lifecycle?: string | null;
  platformBreakdown?: Array<{
    platform: string;
    systemDailyAvg: number;
    effectiveDailyAvg: number;
  }>;
};

export type DemandPlanAdoption = {
  id: string;
  projectGroup: string;
  warehouseCode: string;
  source: 'forecast' | 'demand_plan' | string;
  demandPlanVersionId: string | null;
  adoptedAt?: string;
  adoptedBy?: string | null;
};

export type DemandPlanPeriodPage = {
  items: DemandPlanWeekRow[];
  total: number;
  skuTotal: number;
  page: number;
  pageSize: number;
};

export type DemandPlanSkuWeeklyActual = {
  weekKey: string;
  qtySold: number;
  actualDailyAvg: number | null;
  inProgress: boolean;
};

export type DemandPlanSkuWeeklyForecast = {
  weekKey: string;
  anchorMonthLabel: string;
  systemDailyAvg: number;
  manualDailyAvg: number | null;
  effectiveDailyAvg: number;
  hasManual: boolean;
  actualDailyAvg: number | null;
  actualInProgress: boolean;
  qtySold: number | null;
  confidenceLevel: string | null;
  baselineDailyAvg: number | null;
  seasonalityFactor: number | null;
  trendFactor: number | null;
  categoryCombinedFactor: number | null;
  categoryTrendWasClipped: boolean;
  categoryTrendMatched: boolean;
  horizonFactors: {
    nearLevel: number;
    structuralLevel: number;
    yoyMonthLevel: number;
    yoyAnchorLevel: number;
    growthFactor: number;
    wNear: number;
    wYoy: number;
    horizonMonthIndex: number;
  } | null;
  allCatV41Factors: {
    d6: number;
    d3: number;
    trendRatio: number;
    anchorDaily?: number;
    seasonalDaily?: number;
    levelDaily?: number;
    formula: string;
    productCategory?: string | null;
  } | null;
  aiAssistRationale: string | null;
  aiAssistMode: 'auto' | 'human' | null;
  planSystemDailyAvg: string | null;
  planEffectiveDailyAvg: string | null;
  planManualDailyAvg: string | null;
  planAdjustReason: string | null;
  planWeekId: string | null;
  planBlendMeta: DemandPlanWeekBlendMeta | null;
  championForecastDaily: string | null;
  planSource: string | null;
};

export type DemandPlanWeekBlendMeta = {
  weekIndex: number;
  U: number;
  u30: number;
  u90: number;
  wNear: number;
  wYoy: number;
  nearAlpha?: number;
  nearLevel?: number;
  inlineDaily?: number;
  nearShape?: number;
  weekForecastDaily: number;
  useForecastShape: boolean;
  source: string;
};

export type DemandPlanSkuWeeklyPlan = {
  id: string | null;
  weekKey: string;
  systemDailyAvg: string;
  manualDailyAvg: string | null;
  effectiveDailyAvg: string;
  adjustReason: string | null;
  championForecastDaily: string | null;
  source: string;
  blendMeta: DemandPlanWeekBlendMeta | null;
  qtySold: number;
  actualDailyAvg: number | null;
  actualInProgress: boolean;
};

export type DemandPlanSkuDetail = {
  planStartWeek: string | null;
  planHorizonWeeks: number;
  platform?: string;
  station?: string;
  sku: {
    id: string;
    code: string;
    name: string;
    category: string | null;
    productCategory: string | null;
    lifecycle: string | null;
    salesCountry: string | null;
    ownerName: string | null;
    developerName: string | null;
    unit: string | null;
    leadTimeDays: number | null;
    moq: number | null;
  };
  historyWeeks: DemandPlanSkuWeeklyActual[];
  planWeeks: DemandPlanSkuWeeklyPlan[];
  forecastWeeks: DemandPlanSkuWeeklyForecast[];
  forecastVersion: { id: string; versionNo: string; versionName: string } | null;
  forecastHorizon: {
    profileSegment: string | null;
    forecastProfileClass: string | null;
    lifecycle: string | null;
    platform: string;
    station: string;
    months: Array<{
      id: string;
      monthLabel: string;
      forecastDailyAvg: number;
      manualDailyAvg: number | null;
      effectiveDailyAvg: number;
      adjustReason: string | null;
      baselineDailyAvg: number | null;
      confidenceLevel: string | null;
      seasonalityFactor: number;
      trendFactor: number;
      categoryCombinedFactor: number;
      categoryTrendWasClipped: boolean;
      categoryTrendMatched: boolean;
      horizonFactors: DemandPlanSkuWeeklyForecast['horizonFactors'];
      allCatV41Factors: DemandPlanSkuWeeklyForecast['allCatV41Factors'];
      aiAssistRationale?: string | null;
      aiAssistMode?: 'auto' | 'human' | null;
    }>;
  } | null;
  forecastContext: SkuForecastContext | null;
};

export type DemandPlanWideRow = {
  skuId: string;
  skuCode: string;
  skuName?: string | null;
  platform: string;
  profileSegment: string | null;
  lifecycle: string | null;
  cells: Record<string, DemandPlanWeekRow>;
};

export type DemandPlanWidePage = {
  items: DemandPlanWideRow[];
  total: number;
  page: number;
  pageSize: number;
};

export type DemandPlanDetailView = 'wide' | 'long';

export type DemandPlanDetail = {
  version: DemandPlanVersionListItem;
  view: DemandPlanDetailView;
  grain: 'week' | 'month';
  periods: string[];
  stats: { rowTotal: number; skuTotal: number };
  long: DemandPlanPeriodPage;
  wide: DemandPlanWidePage;
  adoption?: DemandPlanAdoption | null;
  championForecastVersion?: DemandPlanChampionForecastVersion | null;
};

export type PlanningDashboard = {
  skuActiveCount: number;
  /** 近 30 天周转表 或 近 90 天有销量 */
  skuOperationalCount: number;
  /** 启用但未满足运营口径 */
  skuDormantCount: number;
  skuPlanningEligibleCount: number;
  skuGrayLifecycleCount: number;
  skuForecastCoveredCount: number;
  skuForecastGapCount: number;
  forecastCoverageRate: number;
  healthRedCount: number;
  healthYellowCount: number;
  healthRedSkuCount: number;
  healthYellowSkuCount: number;
  belowRopCount: number;
  pendingSuggestions: number;
  stockoutRateApprox: number;
  stockoutHorizon7: number;
  stockoutHorizon15: number;
  stockoutHorizon30: number;
  overstockCount: number;
  uncoverableByNewPoCount?: number;
  pendingShipOut: number;
  pendingTransfer: number;
  calculatedAt: string;
  openDataIssueCount?: number;
  openUnallocatedLotCount?: number;
};

export type InventoryRiskCounts = {
  stockout_now: number;
  stockout_imminent: number;
  /** 已断货 + 即将断货（兼容旧汇总） */
  price: number;
  ship_urgent: number;
  ship: number;
  order_tight: number;
  order: number;
  healthy: number;
  mild_overstock: number;
  overstock: number;
  confirmed_slow: number;
};

export type InventoryDataIssueRow = {
  id: string;
  fingerprint: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseCode: string;
  issueType:
    | 'missing_available_at'
    | 'unallocated_warehouse'
    | 'share_sum_mismatch'
    | 'unmapped_warehouse'
    | 'unmapped_station'
    | 'position_source_mismatch'
    | 'position_share_gap';
  impactModule: string;
  example: string;
  qty: number;
  status: 'open' | 'in_progress' | 'resolved' | 'dismissed';
  ownerId: string | null;
  resolutionNote: string | null;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
};

export type SupplyLotRow = {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseCode: string;
  pool: 'overseas' | 'in_transit' | 'local';
  qty: number;
  factoryCode: string | null;
  productionStatus: 'in_production' | 'qc_pending' | 'completed' | null;
  shipReadyAt: string | null;
  latestShipDate: string | null;
  availableAt: string | null;
  source: string;
  sourceId: string | null;
  status: string;
  etaEstimated: boolean;
  dateUnknown: boolean;
  updatedAt: string;
};

export type SupplyLotSummaryRow = {
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseCode: string;
  overseasQty: number;
  inTransitQty: number;
  localQty: number;
  undatedTransitQty: number;
  inTransitBatchCount: number;
  localBatchCount: number;
  overseasBatchCount: number;
  nextTransitAt: string | null;
  nextTransitQty: number;
  nextTransitEstimated: boolean;
  nextLocalAt: string | null;
  nextLocalQty: number;
  batchCount: number;
  updatedAt: string;
};

export type SupplyLotSummaryFilters = {
  q?: string;
  warehouse?: string;
  hasOverseas?: boolean;
  hasInTransit?: boolean;
  hasLocal?: boolean;
  hasUndatedTransit?: boolean;
  multiTransitBatch?: boolean;
  productScope?: ProductScope;
};

export type SupplyLotBatchFilters = {
  pool?: 'overseas' | 'in_transit' | 'local';
  warehouse?: string;
  skuId?: string;
  q?: string;
  dateUnknown?: boolean;
  productScope?: ProductScope;
};

export type UnallocatedSupplyRow = SupplyLotRow & {
  suggestedDestinations: Array<{ warehouseCode: string; qty: number }>;
};

export type SkuOverview = {
  id: string;
  code: string;
  name: string;
  unit: string;
  category?: string | null;
  /** 从品类路径中间段派生的项目组，如 Amazon项目1组-第一曲线-US */
  projectGroup?: string | null;
  /** A 品类 */
  lifecycle?: string | null;
  /** 销量推断生命周期 */
  commercialStatus?: string | null;
  commercialStatusNorm?: string | null;
  commercialStatusLocked?: boolean;
  /** E 销售国家 */
  salesCountry?: string | null;
  /** E 销售国家 */
  productCategory?: string | null;
  /** F 产品分类 */
  ownerName?: string | null;
  /** H 负责人 */
  developerName?: string | null;
  /** I 开发人员 */
  spuId?: string | null;
  spuCode?: string | null;
  spuName?: string | null;
  externalCode?: string | null;
  skuKind?: string | null;
  divisionCode?: string | null;
  divisionName?: string | null;
  encodingValid?: boolean;
  merchantCode?: string | null;
  merchantName?: string | null;
  leadTimeDays?: number | null;
  moq?: number | null;
  unitCost?: string | null;
  /** 库存周转表：包装长宽高cm */
  packDimensionsCm?: string | null;
  /** 库存周转表：体积（m3） */
  volumeM3?: string | null;
  /** 库存周转表：毛重（Kg） */
  grossWeightKg?: string | null;
  /** 与库存总览一致：SKU / 库存 / 周转快照最晚更新时间 */
  updatedAt?: string | null;
  replenishLight?: ReplenishLight;
  isAccessory?: boolean;
  supplierCount: number;
  isActive: boolean;
};

export type InventoryOverview = {
  skuId: string;
  updatedAt?: string | null;
  inventoryRecordedDate?: string | null;
  turnoverSnapshotAt?: string | null;
  dataSource?: string | null;
  category?: string | null;
  code: string;
  lifecycle?: string | null;
  name: string;
  salesCountry?: string | null;
  productCategory?: string | null;
  merchantCode?: string | null;
  ownerName?: string | null;
  developerName?: string | null;
  merchantName?: string | null;
  leadTimeDays?: number | null;
  unitCost?: string | null;
  unit: string;
  qtyInProduction: number;
  qtyPreOrder: number;
  salesQty3d: number;
  salesQty7d: number;
  salesQty14d: number;
  salesQty30d: number;
  replenishLight: ReplenishLight;
  /** SKU 跨仓最差健康灯；无快照时为 null */
  healthStatus?: InventoryHealth | null;
  packDimensionsCm?: string | null;
  volumeM3?: string | null;
  grossWeightKg?: string | null;
  turnoverExtras?: Record<string, string>;
  warehouseStocks?: Array<{
    warehouseCode: string;
    qtyAvailable: number;
    qtyInTransit: number;
  }>;
};

export type ImportType =
  | 'skus'
  | 'inventory'
  | 'sales'
  | 'safety_stock'
  | 'merchants'
  | 'pmc_plans';

export type BitableSyncType =
  | 'skus'
  | 'inventory'
  | 'sales'
  | 'merchants'
  | 'inventory_policy';

export type BitableSyncTargetStatus = {
  configured: boolean;
  tableId?: string;
  appTokenConfigured: boolean;
};

export type TaskRunSummary = {
  id: string;
  taskName: string;
  status: 'running' | 'success' | 'failed';
  startedAt: string;
  finishedAt?: string | null;
  resultSummary?: string | null;
  errorMessage?: string | null;
  triggeredBy?: string | null;
};

export type ImportValidationIssue = {
  row: number;
  field?: string;
  message: string;
};

export type CsReplyScoreDetail = {
  accuracy: number;
  professionalism: number;
  empathy: number;
  resolution: number;
};

export type CsReplyRecordSummary = {
  id: string;
  batchId: string;
  rowNo: number;
  buyerEmail: string | null;
  sentAt: string | null;
  agentName: string | null;
  messageType: string | null;
  orderNo: string | null;
  buyerMessage: string;
  agentReply: string;
  scoreStatus: string;
  overallScore: number | null;
  scoreDetail: CsReplyScoreDetail | null;
  feedback: string | null;
  highlights: string[] | null;
  issues: string[] | null;
  pass: boolean | null;
  errorMessage: string | null;
  scoredAt: string | null;
  createdAt: string;
  batchNo: string | null;
  batchName: string | null;
};

export type CsReplyRecordDetail = CsReplyRecordSummary & {
  passThreshold: number | null;
};

export type ForecastReviewItem = {
  id: string;
  versionId: string;
  skuId: string;
  skuCode: string;
  skuName?: string;
  station: string;
  platform: string;
  issueType: string;
  severity: 'critical' | 'warning' | 'info';
  message: string;
  suggestedDailyAvg: number | null;
  reviewedDailyAvg: number | null;
  status: 'pending' | 'reviewed' | 'ignored';
  createdAt: string;
};

/** 复核清单默认按 SKU×渠道 聚合后的行 */
export type ForecastReviewItemGroup = {
  skuId: string;
  skuCode: string;
  skuName: string;
  station: string;
  platform: string;
  status: 'pending' | 'reviewed' | 'ignored';
  severity: 'critical' | 'warning' | 'info';
  issueTypes: string[];
  messages: string[];
  itemIds: string[];
  suggestedDailyAvg: number | null;
};

export type ForecastVersionSummary = {
  monthCount: number;
  monthLabels: string[];
  description: string;
  startMonth: string | null;
};

export type ForecastQtyTotalsResult = {
  status: 'in_progress' | 'empty_actual' | 'ready';
  forecastQty: number;
  actualQty: number;
  label: string;
};

export type ForecastVersionStats = {
  forecastRowCount: number;
  skuCount: number;
  monthCount: number;
  /** 待复核 SKU×渠道 数 */
  reviewPending: number;
  /** 待复核涉及的去重 SKU 数 */
  reviewPendingSkuCount: number;
  reviewCritical: number;
  accuracyWmape: number | null;
};

export type ForecastPipelineStatus = 'generating' | 'landing' | 'ready' | 'failed';

export type ForecastVersionListItem = {
  id: string;
  versionNo: string;
  versionName: string;
  station?: string | null;
  status: 'draft' | 'published' | 'archived';
  /** generating/landing 时数字可能仍在变化 */
  pipelineStatus?: ForecastPipelineStatus | string | null;
  createdAt: string;
  publishedAt?: string | null;
  /** 预测地平线首月 YYYY-MM；历史版本可能为空 */
  startMonth?: string | null;
  /** 单渠道生成草稿时的渠道码；全平台或未识别时为 null */
  generationPlatform?: string | null;
  createdByName?: string | null;
  stats: ForecastVersionStats;
};

export type ForecastVersionBasic = {
  id: string;
  versionNo: string;
  versionName: string;
  station?: string | null;
  startMonth?: string | null;
  status: string;
  publishedAt?: string | null;
  createdByName?: string | null;
};

export type ForecastCalibrationImportResult = {
  versionId: string;
  format?: 'detail' | 'wide';
  rowCount: number;
  considered: number;
  updated: number;
  skipped: number;
  errors: number;
  skipBreakdown: {
    empty_calibration: number;
    unchanged: number;
    ignored_period: number;
  };
  samples: {
    updated: Array<{
      sku: string;
      platform: string;
      month: string;
      from: number | null;
      to: number;
      adjustReason: string;
    }>;
    skipped: Array<{
      sku: string;
      platform: string;
      month: string;
      reason: string;
    }>;
    errors: Array<{ row: number; message: string }>;
  };
  hasBlockingIssues: boolean;
  applied?: number;
};

export type ForecastCalibrationClearResult = {
  versionId: string;
  rowsWithManual: number;
  cleared?: number;
  samples: Array<{
    sku: string;
    platform: string;
    month: string;
    manualDailyAvg: number;
  }>;
};

export type DemandPlanCalibrationClearResult = {
  versionId: string;
  rowsWithManual: number;
  cleared?: number;
  samples: Array<{
    sku: string;
    weekKey: string;
    manualDailyAvg: number;
  }>;
};

export type SkuMonthlyForecastCell = {
  forecastYear: number;
  month: number;
  monthLabel: string;
  forecastDailyAvg: number;
  baselineDailyAvg: number | null;
  horizonFactors: {
    nearLevel: number;
    structuralLevel: number;
    yoyMonthLevel: number;
    yoyAnchorLevel: number;
    growthFactor: number;
    wNear: number;
    wYoy: number;
    horizonMonthIndex: number;
  } | null;
};

export type ForecastAccuracyMetricSummary = {
  key?: string;
  label?: string;
  rows: number;
  skuCount: number;
  comparableRows: number;
  wmape: number | null;
  weightedBias: number | null;
  ghostRows: number;
  zeroForecastMissRows: number;
  actualDailySum: number;
  forecastDailySum: number;
  forecastQtySum: number;
  actualQtySum: number;
};

export type ForecastAccuracyDiagnostics = {
  scope: {
    versionId?: string;
    versionName?: string;
    versionStatus?: string;
    versionStation?: string | null;
    station?: string;
    platform?: string;
    startMonth?: string;
    endMonth?: string;
    asOf?: string;
    versionSelection?: 'explicit' | 'auto_published' | 'auto_latest';
  };
  dataQuality: {
    monthlyRows: number;
    monthlySkuCount: number;
    monthlyStartMonth?: string;
    monthlyEndMonth?: string;
    unknownChannelRows: number;
    unknownChannelQty: number;
    totalMonthlyQty: number;
    unknownChannelQtyRate: number | null;
    dailyMonthlyComparedRows: number;
    dailyMonthlyComparedMonths: number;
    dailyMonthlyAbsDiffQty: number;
    dailyMonthlyBaseQty: number;
    dailyMonthlyAbsDiffRate: number | null;
  };
  global: ForecastAccuracyMetricSummary;
  byHorizonBand: ForecastAccuracyMetricSummary[];
  byProfileSegment: ForecastAccuracyMetricSummary[];
  byVolumeTier: ForecastAccuracyMetricSummary[];
  byCategory: ForecastAccuracyMetricSummary[];
  topErrorSkus: Array<{
    skuId: string;
    skuCode: string;
    skuName: string;
    category: string | null;
    volumeTier: string;
    profileSegment: string;
    rows: number;
    comparableRows: number;
    wmape: number | null;
    weightedBias: number | null;
    ghostRows: number;
    zeroForecastMissRows: number;
    actualDailySum: number;
    forecastDailySum: number;
    absErrorSum: number;
  }>;
  tierHorizonAttribution: {
    flexWindow: { fromK: number; toK: number };
    flexTotalActual: number;
    flexWeightedBias: number | null;
    precisionWeightedBias: number | null;
    cells: Array<{
      tier: string;
      tierLabel: string;
      horizonIndex: number;
      horizonBand: 'precision' | 'flex' | 'strategic';
      comparableRows: number;
      actualDailySum: number;
      forecastDailySum: number;
      weightedBias: number | null;
      wmape: number | null;
      flexContribution: number | null;
      discountProductMedian: number | null;
      discountProductP25: number | null;
      discountProductP75: number | null;
    }>;
    recommendations: string[];
  };
  recommendations: string[];
};

export type ForecastAccuracyReviewQueueResult = {
  sourceVersion: { id: string; versionName: string; status: string };
  targetVersion: { id: string; versionName: string; status: string };
  candidates: number;
  upserted: number;
  skippedCompleted: number;
  items: Array<{
    skuId: string;
    skuCode: string;
    skuName: string;
    station: string;
    platform: string;
    severity: 'critical' | 'warning';
    wmape: number | null;
    weightedBias: number | null;
    ghostRows: number;
    zeroForecastMissRows: number;
    suggestedDailyAvg: number | null;
  }>;
};
export type SkuForecastContext = {
  lifecycle: string;
  weights: { w90: number; w30: number; wLy: number; wCat: number };
  weightsLabel: string;
  recent30DailyAvg: number;
  recent90DailyAvg: number;
  lastYearSameMonthDailyAvg: number;
  categoryReferenceDailyAvg: number | null;
  storedBaselineDailyAvg: number | null;
  storedLifecycle: string | null;
  forecastProfileClass: string | null;
  profileSegment: string | null;
  v41WalkForwardFactors?: Record<string, unknown> | null;
};

export type RuleParamSpec =
  | { kind: 'int' | 'number'; label: string; unit?: string; default: number; min: number; max: number; help?: string }
  | { kind: 'boolean'; label: string; default: boolean; help?: string }
  | { kind: 'enum'; label: string; default: string; options: Array<{ value: string; label: string }>; help?: string };

export type RuleModuleView = {
  code: string;
  name: string;
  description: string;
  version: number;
  scopes: string[];
  params: Record<string, RuleParamSpec>;
};

export type RuleParamSetStatus = 'draft' | 'pending_approval' | 'active' | 'archived';

export type RuleParamSetView = {
  id: string;
  moduleCode: string;
  scopeType: string;
  scopeValue: string;
  params: Record<string, number | boolean | string>;
  version: number;
  status: RuleParamSetStatus;
  note: string | null;
  reviewNote: string | null;
  simulatedAt: string | null;
  updatedAt: string;
};

export type RuleSimulationRow = {
  skuCode: string;
  warehouseCode: string;
  before: { suggestedQty: number; suggestedDate: string; healthStatus: string } | null;
  after: { suggestedQty: number; suggestedDate: string; healthStatus: string } | null;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const url = apiUrl(path);
  let res: Response;
  try {
    res = await apiFetch(url, init);
  } catch (err) {
    const hint =
      typeof window !== 'undefined' && window.location.hostname === 'localhost'
        ? '（Windows Docker 请改用 http://127.0.0.1:8081 访问，localhost 可能走 IPv6 导致请求失败）'
        : '';
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${msg}${hint}`);
  }
  if (!res.ok) {
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('text/html')) {
      if (res.status === 524 || res.status === 504 || res.status === 502) {
        throw new Error(
          `HTTP ${res.status}: 网关超时（收到 HTML 错误页，${url}）。多为后台处理过久；请稍后重试或改用异步任务接口。`,
        );
      }
      throw new Error(
        `HTTP ${res.status}: 收到 HTML 而非 JSON（${url}）。Hono 可能未挂载，请运行 miaoda-sync 并重新构建。`,
      );
    }
    const text = await res.text();
    let message = res.statusText;
    try {
      const err = JSON.parse(text) as { message?: string };
      message = err.message ?? message;
    } catch {
      if (text) message = text.slice(0, 200);
    }
    if (res.status === 403 && /csrf/i.test(message)) {
      throw new Error(`HTTP 403: ${message}（需 x-suda-csrf-token 请求头）`);
    }
    throw new Error(message ? `HTTP ${res.status}: ${message}` : `HTTP ${res.status}`);
  }
  return res.json();
}

function importRequestError(body: { message?: string; errors?: unknown }, fallback: string): Error {
  const err = new Error(body.message ?? fallback) as Error & { details?: string[] };
  if (Array.isArray(body.errors)) {
    err.details = body.errors.filter((item): item is string => typeof item === 'string');
  }
  return err;
}

export type RegionCodeOption = { code: string; label: string };

export type StationRegionMapItem = {
  id: string;
  station: string;
  salesRegion: string;
  updatedAt?: string;
};

export type WarehouseRegionMapItem = {
  id: string;
  warehouseCode: string;
  fulfillmentRegion: string;
  updatedAt?: string;
};

export type QcReinspectionListItem = {
  id: string;
  sourceRecordId: string;
  supplierShortName: string | null;
  inspectionStatus: string | null;
  purchaseOrderNo: string | null;
  demandNo: string | null;
  sku: string | null;
  productName: string | null;
  cartonCount: string | null;
  pieceCount: string | null;
  destWarehouse: string | null;
  factoryType: string | null;
  expectedShipDate: string | null;
  containerCartonCount: string | null;
  containerPieceCount: string | null;
  transferOrderNo: string | null;
  transferStatus: string | null;
  followUpReadyAt: string | null;
  goodsReadyAt: string | null;
  loadingNote: string | null;
  gapDays: number | null;
  insertedAt: string;
  syncedAt: string;
};

export const api = {
  getAuthConfig: () =>
    request<{
      feishuEnabled: boolean;
      emailAuthEnabled: boolean;
      authBypass: boolean;
    }>('/api/auth/config'),
  register: (data: { email: string; password: string; name?: string }) =>
    request<{ ok: boolean; user: User }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  login: (data: { email: string; password: string }) =>
    request<{ ok: boolean; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getFeishuLoginUrl: () => request<{ url: string }>('/api/auth/feishu/url'),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  getMe: () => request<User>('/api/me'),
  getMyMenus: () => request<MenuNode[]>('/api/me/menus'),
  getMenus: () => request<MenuNode[]>('/api/menus'),
  getUsers: (params?: { page?: number; pageSize?: number; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const query = qs.toString();
    return request<
      PaginatedResult<{
        id: string;
        name: string;
        email: string;
        feishuUserId?: string | null;
        isActive: boolean;
        roleId: string;
        roleName: string;
        roleCode: string;
        hasPassword: boolean;
      }>
    >(`/api/users${query ? `?${query}` : ''}`);
  },
  updateUser: (id: string, data: { roleId?: string; isActive?: boolean; name?: string }) =>
    request(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  resetUserPassword: (id: string, password: string) =>
    request<{ ok: boolean }>(`/api/users/${id}/password`, {
      method: 'PATCH',
      body: JSON.stringify({ password }),
    }),
  searchUserProjectGroups: (q?: string) => {
    const qs = new URLSearchParams();
    if (q?.trim()) qs.set('q', q.trim());
    const query = qs.toString();
    return request<{ items: string[] }>(`/api/users/project-groups${query ? `?${query}` : ''}`);
  },
  getUserDataScopes: (id: string) =>
    request<{
      dimension: string;
      projectGroups: string[];
      mode: 'all' | 'restricted';
    }>(`/api/users/${id}/data-scopes`),
  updateUserDataScopes: (id: string, projectGroups: string[]) =>
    request<{
      dimension: string;
      projectGroups: string[];
      mode: 'all' | 'restricted';
    }>(`/api/users/${id}/data-scopes`, {
      method: 'PUT',
      body: JSON.stringify({ projectGroups }),
    }),
  getAuditLogs: (params?: {
    page?: number;
    pageSize?: number;
    action?: string;
    userId?: string;
    q?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.page) q.set('page', String(params.page));
    if (params?.pageSize) q.set('pageSize', String(params.pageSize));
    if (params?.action) q.set('action', params.action);
    if (params?.userId) q.set('userId', params.userId);
    if (params?.q) q.set('q', params.q);
    const qs = q.toString();
    return request<{
      items: Array<{
        id: string;
        userId?: string | null;
        userName?: string | null;
        userEmail?: string | null;
        action: string;
        resourceType?: string | null;
        resourceId?: string | null;
        detail?: string | null;
        ipAddress?: string | null;
        createdAt: string;
      }>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/audit-logs${qs ? `?${qs}` : ''}`);
  },
  getTaskRuns: (params?: { page?: number; pageSize?: number; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const query = qs.toString();
    return request<PaginatedResult<TaskRunSummary>>(`/api/tasks/runs${query ? `?${query}` : ''}`);
  },
  runScheduledTask: async (path: string) => {
    const url = apiUrl(path);
    let res: Response;
    try {
      res = await apiFetch(url, { method: 'POST' });
    } catch (err) {
      const hint =
        typeof window !== 'undefined' && window.location.hostname === 'localhost'
          ? '（Windows Docker 请改用 http://127.0.0.1:8081 访问，localhost 可能走 IPv6 导致请求失败）'
          : '';
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`${msg}${hint}`);
    }
    const text = await res.text();
    let body: Record<string, unknown> & { skipped?: boolean; message?: string } = {};
    if (text) {
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
        }
        throw new Error(`Invalid JSON from ${url}`);
      }
    }
    // 互斥/未配置跳过：后端 409 + skipped===true，按成功交给页面展示「已跳过」
    if (res.status === 409 && body.skipped === true) {
      return body;
    }
    if (!res.ok) {
      const message =
        typeof body.message === 'string' && body.message
          ? body.message
          : res.statusText || text.slice(0, 200);
      throw new Error(message ? `HTTP ${res.status}: ${message}` : `HTTP ${res.status}`);
    }
    return body;
  },
  getNewsIntelStatus: () =>
    request<{
      enabled: boolean;
      bitableConfigured: boolean;
      bitableAppTokenConfigured: boolean;
      bitableTableId?: string;
      rsshubConfigured?: boolean;
      enrichConfigured?: boolean;
      latestRun?: {
        id: string;
        status: string;
        startedAt: string;
        finishedAt?: string | null;
        resultSummary?: string | null;
        errorMessage?: string | null;
      } | null;
    }>('/api/news-intel/status'),
  getNewsIntelOverview: () =>
    request<{
      todayNew: number;
      pendingReview: number;
      pendingSync: number;
      syncFailed: number;
      highPriorityToday: number;
      sourceTotal: number;
      sourceHealthy: number;
    }>('/api/news-intel/overview'),
  getNewsIntelSources: () =>
    request<{
      items: Array<{
        id: string;
        code: string;
        name: string;
        feedUrl: string;
        sourceType: string;
        categoryDefault: string;
        sourceTier?: string;
        isOfficial?: boolean;
        sourceLanguage?: string;
        enabled: boolean;
        fetchIntervalHours: number;
        lastFetchedAt?: string | null;
        lastError?: string | null;
        consecutiveFailures: number;
        configJson?: {
          channel?: string;
          includeKeywords?: string[];
          excludeKeywords?: string[];
          siteDomain?: string;
          note?: string;
          sourceTier?: string;
          isOfficial?: boolean;
          language?: string;
        } | null;
      }>;
    }>('/api/news-intel/sources'),
  getNewsIntelPolicy: () =>
    request<{
      lookbackDays: number;
      maxItemsPerSource: number;
      channels: Record<string, { enabled: boolean; label: string }>;
      negativeKeywords: string[];
      topics?: Array<{ value: string; keywords: string[] }>;
      brandKeywords?: Array<{ name: string; aliases: string[] }>;
    }>('/api/news-intel/policy'),
  createNewsIntelSource: (data: {
    code: string;
    name: string;
    feedUrl: string;
    sourceType?: string;
    categoryDefault?: string;
    fetchIntervalHours?: number;
    sourceTier?: string;
    isOfficial?: boolean;
    sourceLanguage?: string;
    enabled?: boolean;
    configJson?: {
      channel?: string;
      includeKeywords?: string[];
      excludeKeywords?: string[];
      siteDomain?: string;
      note?: string;
      sourceTier?: string;
      isOfficial?: boolean;
      language?: string;
    };
  }) =>
    request('/api/news-intel/sources', { method: 'POST', body: JSON.stringify(data) }),
  updateNewsIntelSource: (
    id: string,
    data: {
      name?: string;
      feedUrl?: string;
      sourceType?: string;
      categoryDefault?: string;
      fetchIntervalHours?: number;
      sourceTier?: string;
      isOfficial?: boolean;
      sourceLanguage?: string;
      enabled?: boolean;
      configJson?: {
        channel?: string;
        includeKeywords?: string[];
        excludeKeywords?: string[];
        siteDomain?: string;
        note?: string;
        sourceTier?: string;
        isOfficial?: boolean;
        language?: string;
      } | null;
    },
  ) => request(`/api/news-intel/sources/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  disableNewsIntelSource: (id: string) =>
    request(`/api/news-intel/sources/${id}`, { method: 'DELETE' }),
  getNewsIntelArticles: (params?: {
    page?: number;
    pageSize?: number;
    category?: string;
    topicCategory?: string;
    status?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.page) q.set('page', String(params.page));
    if (params?.pageSize) q.set('pageSize', String(params.pageSize));
    if (params?.category) q.set('category', params.category);
    if (params?.topicCategory) q.set('topicCategory', params.topicCategory);
    if (params?.status) q.set('status', params.status);
    const qs = q.toString();
    return request<{
      items: Array<{
        id: string;
        title: string;
        titleZh?: string | null;
        titleOriginal?: string | null;
        summary?: string | null;
        category: string;
        topicCategory?: string | null;
        bitableCategory?: string | null;
        departments?: string[] | null;
        platformTags?: string[] | null;
        countryTags?: string[] | null;
        brandTags?: string[] | null;
        language?: string | null;
        sourceTier?: string | null;
        isOfficialSource?: boolean;
        relevanceScore: number;
        priority: string;
        status: string;
        bitableSyncStatus?: string | null;
        bitableSyncError?: string | null;
        filterHits?: string | null;
        canonicalUrl: string;
        fetchedAt: string;
        sourceName: string;
      }>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/news-intel/articles${qs ? `?${qs}` : ''}`);
  },
  getNewsIntelArticle: (id: string) => request(`/api/news-intel/articles/${id}`),
  updateNewsIntelArticle: (
    id: string,
    data: { businessValidity?: 'valid' | 'invalid' | 'misclassified' },
  ) => request(`/api/news-intel/articles/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  syncNewsIntelArticleBitable: (id: string) =>
    request<{ recordId: string | null }>(`/api/news-intel/articles/${id}/sync-bitable`, {
      method: 'POST',
    }),
  triggerNewsIngest: (data?: { force?: boolean; sourceId?: string }) =>
    request('/api/news-intel/ingest/trigger', {
      method: 'POST',
      body: JSON.stringify(data ?? {}),
    }),
  getNewsIngestLogs: (limit = 30) =>
    request<{
      items: Array<{
        log: {
          id: string;
          fetchedCount: number;
          newCount: number;
          skippedDup: number;
          skippedLowRelevance: number;
          skippedFiltered?: number;
          translatedCount?: number;
          bitableSyncFailedCount?: number;
          errorMessage?: string | null;
          durationMs?: number | null;
          createdAt: string;
        };
        sourceCode: string;
        sourceName: string;
      }>;
    }>(`/api/news-intel/ingest/logs?limit=${limit}`),
  getCsReplyQualityStatus: () =>
    request<{
      difyEnabled: boolean;
      difyBaseUrl: string;
      difyAppName: string | null;
      difyAppMode: string | null;
      workflowReady: boolean;
      difyMessage: string | null;
    }>('/api/cs-reply-quality/status'),
  getCsReplyQualityOverview: () =>
    request<{
      totalRecords: number;
      scoredRecords: number;
      pendingRecords: number;
      failedRecords: number;
      avgScore: number;
      passRate: number;
      topAgents: Array<{
        agentName: string;
        count: number;
        avgScore: number;
        passRate: number;
      }>;
    }>('/api/cs-reply-quality/overview'),
  getCsReplyBatches: () =>
    request<{
      items: Array<{
        id: string;
        batchNo: string;
        name: string | null;
        status: string;
        totalRows: number;
        importedRows: number;
        scoredRows: number;
        failedRows: number;
        passThreshold: number;
        errorSummary: string | null;
        createdAt: string;
        updatedAt: string;
        createdByName: string | null;
      }>;
    }>('/api/cs-reply-quality/batches'),
  getCsReplyAgents: () => request<{ items: string[] }>('/api/cs-reply-quality/agents'),
  getCsReplyRecords: (params?: {
    page?: number;
    pageSize?: number;
    batchId?: string;
    agentName?: string;
    messageType?: string;
    scoreStatus?: string;
    minScore?: number;
    maxScore?: number;
    keyword?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.page) q.set('page', String(params.page));
    if (params?.pageSize) q.set('pageSize', String(params.pageSize));
    if (params?.batchId) q.set('batchId', params.batchId);
    if (params?.agentName) q.set('agentName', params.agentName);
    if (params?.messageType) q.set('messageType', params.messageType);
    if (params?.scoreStatus) q.set('scoreStatus', params.scoreStatus);
    if (params?.minScore !== undefined) q.set('minScore', String(params.minScore));
    if (params?.maxScore !== undefined) q.set('maxScore', String(params.maxScore));
    if (params?.keyword) q.set('keyword', params.keyword);
    const qs = q.toString();
    return request<{
      items: Array<CsReplyRecordSummary>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/cs-reply-quality/records${qs ? `?${qs}` : ''}`);
  },
  getCsReplyRecord: (id: string) => request<CsReplyRecordDetail>(`/api/cs-reply-quality/records/${id}`),
  previewCsReplyImport: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl('/api/cs-reply-quality/import/preview'), { method: 'POST', body: form });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Preview failed');
    }
    return res.json() as Promise<{
      totalRows: number;
      validRows: number;
      issueCount: number;
      issues: Array<{ row: number; field?: string; message: string }>;
      sample: Array<{
        rowNo: number;
        buyerEmail: string;
        sentAt: string | null;
        agentName: string;
        messageType: string;
        orderNo: string;
        buyerMessagePreview: string;
        agentReplyPreview: string;
      }>;
    }>;
  },
  importCsReplyFile: async (params: {
    file: File;
    name?: string;
    passThreshold?: number;
    autoScore?: boolean;
  }) => {
    const form = new FormData();
    form.append('file', params.file);
    if (params.name) form.append('name', params.name);
    if (params.passThreshold !== undefined) form.append('passThreshold', String(params.passThreshold));
    if (params.autoScore === false) form.append('autoScore', 'false');
    const res = await apiFetch(apiUrl('/api/cs-reply-quality/import'), { method: 'POST', body: form });
    const payload = await res.json().catch(() => ({ message: res.statusText }));
    if (!res.ok) throw new Error(payload.message ?? 'Import failed');
    return payload as {
      id: string;
      batchNo: string;
      name: string | null;
      status: string;
      totalRows: number;
      passThreshold: number;
    };
  },
  scoreCsReplyBatch: (batchId: string, rescore = false) =>
    request(`/api/cs-reply-quality/batches/${batchId}/score`, {
      method: 'POST',
      body: JSON.stringify({ rescore }),
    }),
  rescoreCsReplyRecord: (recordId: string) =>
    request(`/api/cs-reply-quality/records/${recordId}/rescore`, { method: 'POST' }),
  clearCsReplyData: (params?: { batchId?: string }) =>
    request<{ ok: boolean; deletedBatches: number; deletedRecords: number }>(
      '/api/cs-reply-quality/clear',
      { method: 'POST', body: JSON.stringify(params ?? {}) },
    ),
  exportCsReplyRecords: async (params?: {
    batchId?: string;
    agentName?: string;
    messageType?: string;
    scoreStatus?: string;
    minScore?: number;
    maxScore?: number;
    keyword?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.batchId) q.set('batchId', params.batchId);
    if (params?.agentName) q.set('agentName', params.agentName);
    if (params?.messageType) q.set('messageType', params.messageType);
    if (params?.scoreStatus) q.set('scoreStatus', params.scoreStatus);
    if (params?.minScore !== undefined) q.set('minScore', String(params.minScore));
    if (params?.maxScore !== undefined) q.set('maxScore', String(params.maxScore));
    if (params?.keyword) q.set('keyword', params.keyword);
    const qs = q.toString();
    const res = await apiFetch(apiUrl(`/api/cs-reply-quality/records/export${qs ? `?${qs}` : ''}`));
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Export failed');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cs-reply-scores-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },
  getRoles: () => request<Array<{ id: string; name: string; code: string; isSystem: boolean }>>('/api/roles'),
  createRole: (data: { name: string; code: string; description?: string }) =>
    request('/api/roles', { method: 'POST', body: JSON.stringify(data) }),
  updateRole: (id: string, data: { name?: string; description?: string }) =>
    request(`/api/roles/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteRole: (id: string) => request(`/api/roles/${id}`, { method: 'DELETE' }),
  getRoleMenus: (roleId: string) => request<Array<{ menuId: string; menuCode: string }>>(`/api/roles/${roleId}/menus`),
  updateRoleMenus: (roleId: string, menuIds: string[]) =>
    request(`/api/roles/${roleId}/menus`, { method: 'PUT', body: JSON.stringify({ menuIds }) }),
  getSkus: () => request<Sku[]>('/api/skus'),
  createSku: (data: Partial<Sku> & { spuCode?: string }) =>
    request<Sku>('/api/skus', { method: 'POST', body: JSON.stringify(data) }),
  updateSku: (id: string, data: Partial<Sku>) =>
    request<Sku>(`/api/skus/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  getSpus: (params?: { q?: string; category?: string; brand?: string; page?: number; pageSize?: number }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.brand) qs.set('brand', params.brand);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return request<{ items: Spu[]; total: number; page: number; pageSize: number }>(
      `/api/spus${query ? `?${query}` : ''}`,
    );
  },
  createSpu: (data: Partial<Spu>) => request<Spu>('/api/spus', { method: 'POST', body: JSON.stringify(data) }),
  updateSpu: (id: string, data: Partial<Spu>) =>
    request<Spu>(`/api/spus/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  getMerchantsMaster: (params?: { q?: string; page?: number; pageSize?: number }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return request<{ items: Merchant[]; total: number; page: number; pageSize: number }>(
      `/api/merchants/master${query ? `?${query}` : ''}`,
    );
  },
  createMerchant: (data: Partial<Merchant>) =>
    request<Merchant>('/api/merchants', { method: 'POST', body: JSON.stringify(data) }),
  updateMerchant: (id: string, data: Partial<Merchant>) =>
    request<Merchant>(`/api/merchants/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  getSkuOverview: (params?: {
    q?: string;
    category?: string;
    projectGroup?: string;
    lifecycle?: string;
    salesCountry?: string;
    merchantCode?: string;
    ownerName?: string;
    developerName?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.projectGroup) qs.set('projectGroup', params.projectGroup);
    if (params?.lifecycle) qs.set('lifecycle', params.lifecycle);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.merchantCode) qs.set('merchantCode', params.merchantCode);
    if (params?.ownerName) qs.set('ownerName', params.ownerName);
    if (params?.developerName) qs.set('developerName', params.developerName);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return request<{ items: SkuOverview[]; total: number; page: number; pageSize: number }>(
      `/api/products/sku-overview${query ? `?${query}` : ''}`,
    );
  },
  getDashboard: () =>
    request<{
      kpis: {
        openAlerts: number;
        pendingReorderSuggestions: number;
        draftPmcPlans: number;
        activePmcPlans: number;
        purchaseTrackingPending: number;
        activeSkus: number;
        salesQtyLast7Days: number;
        openAlertsLast7Days: number;
        latestInventoryDate?: string | null;
        latestSalesDate?: string | null;
      };
      dataFreshness?: {
        latestInventoryDate?: string | null;
        latestSalesDate?: string | null;
      };
      taskRuns?: {
        stockAlert: TaskRunSummary | null;
        replenishmentForecast: TaskRunSummary | null;
      };
      trends: {
        salesLast7Days: Array<{ date: string; qty: number }>;
        salesLast30Days: Array<{ date: string; qty: number }>;
      };
      todos: Array<{
        type: string;
        title: string;
        subtitle?: string;
        href: string;
        priority: 'high' | 'medium' | 'low';
      }>;
      loopFunnel?: {
        pendingReorderSuggestions: number;
        draftPmcPlans: number;
        activePmcPlans: number;
        trackingPendingConfirm: number;
        trackingInFulfillment: number;
        trackingInTransit: number;
        trackingException: number;
        trackingReceived: number;
      };
      forecastContext?: {
        versionId: string;
        versionNo: string;
        publishedAt?: string | null;
        highMapeSkuCount: number;
      } | null;
    }>('/api/dashboard'),
  getSalesHistory: (params?: {
    skuCode?: string;
    from?: string;
    to?: string;
    channel?: string;
    warehouse?: string;
    station?: string;
    category?: string;
    page?: number;
    pageSize?: number;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.skuCode) qs.set('skuCode', params.skuCode);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.channel) qs.set('channel', params.channel);
    if (params?.warehouse) qs.set('warehouse', params.warehouse);
    if (params?.station) qs.set('station', params.station);
    if (params?.category) qs.set('category', params.category);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<{
      items: Array<{
        id: string;
        skuId: string;
        skuCode: string;
        skuName: string;
        category?: string | null;
        saleDate: string;
        qtySold: number;
        channel?: string | null;
        station?: string | null;
        salesRegion?: string | null;
        warehouseCode?: string | null;
        source: string;
      }>;
      summary: { totalQty: number; rowCount: number };
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/sales/history${query ? `?${query}` : ''}`);
  },
  exportSalesHistoryCsv: async (params?: {
    skuCode?: string;
    from?: string;
    to?: string;
    channel?: string;
    warehouse?: string;
    station?: string;
    category?: string;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.skuCode) qs.set('skuCode', params.skuCode);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.channel) qs.set('channel', params.channel);
    if (params?.warehouse) qs.set('warehouse', params.warehouse);
    if (params?.station) qs.set('station', params.station);
    if (params?.category) qs.set('category', params.category);
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    const res = await apiFetch(apiUrl(`/api/sales/history/export${query ? `?${query}` : ''}`));
    if (!res.ok) throw new Error('Export failed');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales-daily-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },
  exportSalesHistoryMonthlyCsv: async (params?: {
    skuCode?: string;
    from?: string;
    to?: string;
    channel?: string;
    category?: string;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.skuCode) qs.set('skuCode', params.skuCode);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.channel) qs.set('channel', params.channel);
    if (params?.category) qs.set('category', params.category);
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    const res = await apiFetch(apiUrl(`/api/sales/history/monthly/export${query ? `?${query}` : ''}`));
    if (!res.ok) throw new Error('Export failed');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales-monthly-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },
  previewImport: (type: ImportType, body: { csv: string }) =>
    request<{
      rowCount: number;
      headers: string[];
      preview: Array<Record<string, string>>;
      validationIssues?: ImportValidationIssue[];
      hasBlockingIssues?: boolean;
    }>(`/api/import/${type}/preview`, { method: 'POST', body: JSON.stringify(body) }),
  previewImportFile: async (type: ImportType, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/import/${type}/preview`), { method: 'POST', body: form });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Preview failed');
    }
    return res.json() as Promise<{
      rowCount: number;
      headers: string[];
      preview: Array<Record<string, string>>;
      validationIssues?: ImportValidationIssue[];
      hasBlockingIssues?: boolean;
      salesDiagnostics?: {
        daily: {
          expandedRowCount: number;
          skuCount: number;
          startDate: string | null;
          endDate: string | null;
        } | null;
      };
    }>;
  },
  previewSalesXiaoshouFiles: async (files: { dailyFile?: File | null }) => {
    if (!files.dailyFile) {
      throw new Error('请选择日销量 CSV（产品销售报表-每日宽表）');
    }
    const form = new FormData();
    form.append('dailyFile', files.dailyFile);
    const res = await apiFetch(apiUrl('/api/import/sales/preview'), { method: 'POST', body: form });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Preview failed');
    }
    return res.json();
  },
  importSalesXiaoshouFiles: async (files: { dailyFile?: File | null }) => {
    if (!files.dailyFile) {
      throw new Error('请选择日销量 CSV（产品销售报表-每日宽表）');
    }
    const form = new FormData();
    form.append('dailyFile', files.dailyFile);
    const res = await apiFetch(apiUrl('/api/import/sales'), { method: 'POST', body: form });
    const payload = await res.json().catch(() => ({ message: res.statusText }));
    if (!res.ok) {
      throw new Error(payload.message ?? 'Import failed');
    }
    return payload as {
      imported: number;
      errors: string[];
      createdSkus?: number;
      enrichedSkus?: number;
      insertedDailyRows?: number;
      updatedDailyRows?: number;
      skippedDailyRows?: number;
      upsertedMonthlyRows?: number;
      batchId?: string;
      batchStatus?: string;
      async?: boolean;
      rowCount?: number;
      estimatedDailyRows?: number;
      message?: string;
      validationIssues?: ImportValidationIssue[];
    };
  },
  getBitableStatus: () =>
    request<Record<BitableSyncType, BitableSyncTargetStatus>>('/api/bitable/status'),
  previewBitableSync: (type: BitableSyncType) =>
    request<{
      rowCount: number;
      headers: string[];
      preview: Array<Record<string, string>>;
      validationIssues?: ImportValidationIssue[];
      hasBlockingIssues?: boolean;
      source: 'feishu-bitable';
    }>(`/api/bitable/sync/${type}/preview`, { method: 'POST' }),
  executeBitableSync: (type: BitableSyncType) =>
    request<{
      imported: number;
      errors: string[];
      batchId?: string;
      batchStatus?: string;
      validationIssues?: ImportValidationIssue[];
      source: 'feishu-bitable';
    }>(`/api/bitable/sync/${type}`, { method: 'POST' }),
  getImportBatches: (type?: ImportType) =>
    request<
      Array<{
        id: string;
        type: string;
        fileName?: string | null;
        rowCount: number;
        successCount: number;
        errorCount: number;
        status: string;
        errorSummary?: string | null;
        createdAt: string;
        dailyRowsWritten?: number;
        progressMeta?: {
          estimatedDailyRows?: number;
          processedSkuWideRows?: number;
          phase?: 'writing' | 'aggregating' | 'pruning';
        } | null;
      }>
    >(`/api/import/batches${type ? `?type=${type}` : ''}`),
  getSkuSuppliers: (skuId: string) =>
    request<
      Array<{
        id: string;
        merchantCode: string;
        merchantName: string;
        unitPrice?: string | null;
        leadTimeDays?: number | null;
        moq?: number | null;
        isDefault: boolean;
      }>
    >(`/api/skus/${skuId}/suppliers`),
  setDefaultSkuSupplier: (supplierId: string) =>
    request(`/api/sku-suppliers/${supplierId}/default`, { method: 'PUT' }),
  getInventoryOverview: (params?: {
    q?: string;
    category?: string;
    lifecycle?: string;
    salesCountry?: string;
    merchantCode?: string;
    ownerName?: string;
    developerName?: string;
    page?: number;
    pageSize?: number;
    view?: string;
    columns?: string[];
    snapshotDate?: string;
    productScope?: 'goods' | 'accessory';
    healthStatuses?: InventoryHealth[];
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.lifecycle) qs.set('lifecycle', params.lifecycle);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.merchantCode) qs.set('merchantCode', params.merchantCode);
    if (params?.ownerName) qs.set('ownerName', params.ownerName);
    if (params?.developerName) qs.set('developerName', params.developerName);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.view) qs.set('view', params.view);
    if (params?.snapshotDate) qs.set('snapshotDate', params.snapshotDate);
    if (params?.productScope === 'accessory') qs.set('productScope', 'accessory');
    if (params?.healthStatuses?.length) {
      qs.set('healthStatuses', params.healthStatuses.join(','));
    }
    if (params?.columns?.length) {
      qs.set('columns', params.columns.map((c) => encodeURIComponent(c)).join(','));
    }
    const query = qs.toString();
    return request<{
      items: InventoryOverview[];
      total: number;
      page: number;
      pageSize: number;
      selectedSnapshotDate: string | null;
      latestSnapshotDate: string | null;
      isLatestSnapshot: boolean;
      isStale: boolean;
      columns?: Array<{
        id: string;
        label: string;
        group: string;
        kind: 'meta' | 'sheet' | 'ops';
        excelCol?: string;
        defaultVisible: boolean;
      }>;
      defaultVisibleColumns?: string[];
    }>(`/api/inventory/overview${query ? `?${query}` : ''}`);
  },
  getInventorySnapshotDates: () =>
    request<{
      items: Array<{ snapshotDate: string; syncedAt: string; rowCount: number }>;
    }>('/api/inventory/overview/dates'),
  getInventoryOverviewDetail: (skuId: string, snapshotDate?: string) => {
    const qs = snapshotDate ? `?snapshotDate=${encodeURIComponent(snapshotDate)}` : '';
    return request<InventoryOverview>(`/api/inventory/overview/${skuId}${qs}`);
  },
  getInventoryQueryDates: () =>
    request<{ items: string[] }>('/api/inventory/query/dates'),
  getInventoryQuery: (params?: {
    q?: string;
    category?: string;
    salesCountry?: string;
    lifecycle?: string;
    page?: number;
    pageSize?: number;
    snapshotDate?: string;
    productScope?: 'goods' | 'accessory';
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.lifecycle) qs.set('lifecycle', params.lifecycle);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.snapshotDate) qs.set('snapshotDate', params.snapshotDate);
    if (params?.productScope === 'accessory') qs.set('productScope', 'accessory');
    const query = qs.toString();
    return request<{
      items: Array<{
        skuId: string | null;
        skuCode: string;
        payload: Record<string, string>;
      }>;
      total: number;
      page: number;
      pageSize: number;
      selectedSnapshotDate: string | null;
      latestSnapshotDate: string | null;
      isLatestSnapshot: boolean;
      isStale: boolean;
      syncedAt: string | null;
      columns: string[];
      defaultVisibleColumns: string[];
    }>(`/api/inventory/query${query ? `?${query}` : ''}`);
  },
  exportInventoryQueryCsv: async (params?: {
    q?: string;
    category?: string;
    salesCountry?: string;
    lifecycle?: string;
    snapshotDate?: string;
    productScope?: 'goods' | 'accessory';
    columns?: string[];
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.lifecycle) qs.set('lifecycle', params.lifecycle);
    if (params?.snapshotDate) qs.set('snapshotDate', params.snapshotDate);
    if (params?.productScope === 'accessory') qs.set('productScope', 'accessory');
    if (params?.columns?.length) {
      qs.set('columns', params.columns.map((c) => encodeURIComponent(c)).join(','));
    }
    const query = qs.toString();
    const res = await apiFetch(apiUrl(`/api/inventory/query/export${query ? `?${query}` : ''}`));
    return handleExportResponse(res, 'inventory-query.csv');
  },
  getProcurementOpsDates: () =>
    request<{
      items: Array<{ snapshotDate: string; syncedAt: string; rowCount: number }>;
    }>('/api/inventory/procurement-ops/dates'),
  getProcurementOps: (params?: {
    q?: string;
    category?: string;
    salesCountry?: string;
    lifecycle?: string;
    page?: number;
    pageSize?: number;
    snapshotDate?: string;
    productScope?: 'goods' | 'accessory';
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.lifecycle) qs.set('lifecycle', params.lifecycle);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.snapshotDate) qs.set('snapshotDate', params.snapshotDate);
    if (params?.productScope === 'accessory') qs.set('productScope', 'accessory');
    const query = qs.toString();
    return request<{
      items: Array<{
        skuId: string | null;
        skuCode: string;
        payload: Record<string, string>;
      }>;
      total: number;
      page: number;
      pageSize: number;
      selectedSnapshotDate: string | null;
      latestSnapshotDate: string | null;
      isLatestSnapshot: boolean;
      isStale: boolean;
      syncedAt: string | null;
      columns: string[];
      defaultVisibleColumns: string[];
    }>(`/api/inventory/procurement-ops${query ? `?${query}` : ''}`);
  },
  exportProcurementOpsCsv: async (params?: {
    q?: string;
    category?: string;
    salesCountry?: string;
    lifecycle?: string;
    snapshotDate?: string;
    productScope?: 'goods' | 'accessory';
    columns?: string[];
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.lifecycle) qs.set('lifecycle', params.lifecycle);
    if (params?.snapshotDate) qs.set('snapshotDate', params.snapshotDate);
    if (params?.productScope === 'accessory') qs.set('productScope', 'accessory');
    if (params?.columns?.length) {
      qs.set('columns', params.columns.map((c) => encodeURIComponent(c)).join(','));
    }
    const query = qs.toString();
    const res = await apiFetch(
      apiUrl(`/api/inventory/procurement-ops/export${query ? `?${query}` : ''}`),
    );
    return handleExportResponse(res, 'procurement-ops.csv');
  },
  getSkuPlanning: (
    skuId: string,
    opts?: { warehouseCode?: string; scope?: 'network' | 'warehouse' },
  ) => {
    const qs = new URLSearchParams();
    if (opts?.scope) qs.set('scope', opts.scope);
    if (opts?.warehouseCode) qs.set('warehouse', opts.warehouseCode);
    const query = qs.toString();
    return request<SkuPlanningView>(
      `/api/inventory/planning/${skuId}${query ? `?${query}` : ''}`,
    );
  },
  getSupplyLotSummaries: (params?: SupplyLotSummaryFilters & { page?: number; pageSize?: number }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q) qs.set('q', params.q);
    if (params?.warehouse) qs.set('warehouse', params.warehouse);
    if (params?.hasOverseas) qs.set('hasOverseas', 'true');
    if (params?.hasInTransit) qs.set('hasInTransit', 'true');
    if (params?.hasLocal) qs.set('hasLocal', 'true');
    if (params?.hasUndatedTransit) qs.set('hasUndatedTransit', 'true');
    if (params?.multiTransitBatch) qs.set('multiTransitBatch', 'true');
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<PaginatedResult<SupplyLotSummaryRow>>(
      `/api/inventory/pools/summary${query ? `?${query}` : ''}`,
    );
  },
  exportSupplyLotSummariesCsv: async (params?: SupplyLotSummaryFilters) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.warehouse) qs.set('warehouse', params.warehouse);
    if (params?.hasOverseas) qs.set('hasOverseas', 'true');
    if (params?.hasInTransit) qs.set('hasInTransit', 'true');
    if (params?.hasLocal) qs.set('hasLocal', 'true');
    if (params?.hasUndatedTransit) qs.set('hasUndatedTransit', 'true');
    if (params?.multiTransitBatch) qs.set('multiTransitBatch', 'true');
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    const res = await apiFetch(
      apiUrl(`/api/inventory/pools/summary/export${query ? `?${query}` : ''}`),
    );
    return handleExportResponse(res, 'inventory-pools-summary.csv');
  },
  getSupplyLotWarehouses: () =>
    request<{ items: string[] }>('/api/inventory/pools/warehouses'),
  getSupplyLots: (params?: SupplyLotBatchFilters & { page?: number; pageSize?: number }) => {
    const qs = new URLSearchParams();
    if (params?.pool) qs.set('pool', params.pool);
    if (params?.warehouse) qs.set('warehouse', params.warehouse);
    if (params?.skuId) qs.set('skuId', params.skuId);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q) qs.set('q', params.q);
    if (params?.dateUnknown) qs.set('dateUnknown', 'true');
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<PaginatedResult<SupplyLotRow> & { dateUnknownCount?: number }>(
      `/api/inventory/pools${query ? `?${query}` : ''}`,
    );
  },
  exportSupplyLotsCsv: async (params?: SupplyLotBatchFilters) => {
    const qs = new URLSearchParams();
    if (params?.pool) qs.set('pool', params.pool);
    if (params?.warehouse) qs.set('warehouse', params.warehouse);
    if (params?.q) qs.set('q', params.q);
    if (params?.dateUnknown) qs.set('dateUnknown', 'true');
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    const res = await apiFetch(apiUrl(`/api/inventory/pools/export${query ? `?${query}` : ''}`));
    return handleExportResponse(res, 'inventory-pools.csv');
  },
  syncSupplyLots: () =>
    request<{ lotCount: number; eligibleCount: number }>('/api/inventory/pools/sync', {
      method: 'POST',
    }),
  getPlanningDashboard: (params?: { productScope?: ProductScope }) => {
    const qs = new URLSearchParams();
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<PlanningDashboard>(`/api/planning/dashboard${query ? `?${query}` : ''}`);
  },
  getPlanningDashboardRisk: (params?: { productScope?: ProductScope }) => {
    const qs = new URLSearchParams();
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<InventoryRiskCounts>(`/api/planning/dashboard/risk${query ? `?${query}` : ''}`);
  },
  getPlanningDemandSource: () =>
    request<{
      publishedForecast: {
        versionCount: number;
        latest: {
          versionNo: string;
          versionName: string;
          station: string | null;
          startMonth: string | null;
          publishedAt: string | null;
        } | null;
      };
      demandPlanAdoptions: Array<{
        projectGroup: string;
        warehouseCode: string;
        versionNo: string | null;
        versionName: string | null;
        adoptedAt: string;
      }>;
      latestHealth: {
        computedAt: string | null;
        forecastRows: number;
        historicalRows: number;
        sellingSkus: number;
        sellingForecastSkus: number;
        sellingHistoricalSkus: number;
      };
      salesHistoryMaxDate: string | null;
    }>('/api/planning/demand-source'),
  getInventoryDataIssues: (params?: {
    status?: string;
    type?: string;
    page?: number;
    pageSize?: number;
    q?: string;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.type) qs.set('type', params.type);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q) qs.set('q', params.q);
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<
      PaginatedResult<InventoryDataIssueRow> & {
        count: number;
        openByType: Record<string, number>;
        accessoryOpenCount?: number;
      }
    >(`/api/inventory/data-issues${query ? `?${query}` : ''}`);
  },
  updateInventoryDataIssue: (
    id: string,
    data: {
      status?: InventoryDataIssueRow['status'];
      ownerId?: string | null;
      resolutionNote?: string;
    },
  ) =>
    request(`/api/inventory/data-issues/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  scanInventoryDataIssues: () =>
    request<{
      scannedLots: number;
      scannedSkus: number;
      detected: number;
      inserted: number;
      refreshed: number;
      autoResolved: number;
    }>('/api/tasks/inventory-data-issue-scan', { method: 'POST' }),
  exportInventoryDataIssues: async (params?: {
    status?: string;
    type?: string;
    q?: string;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.type) qs.set('type', params.type);
    if (params?.q) qs.set('q', params.q);
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    const res = await apiFetch(apiUrl(`/api/inventory/data-issues/export${query ? `?${query}` : ''}`));
    return handleExportResponse(
      res,
      `inventory-data-issues-${new Date().toISOString().slice(0, 10)}.csv`,
    );
  },
  getUnallocatedSupply: (params?: {
    skuId?: string;
    pool?: string;
    page?: number;
    pageSize?: number;
    q?: string;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.skuId) qs.set('skuId', params.skuId);
    if (params?.pool) qs.set('pool', params.pool);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q) qs.set('q', params.q);
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<
      PaginatedResult<UnallocatedSupplyRow> & {
        count: number;
        openCount: number;
        openQty: number;
      }
    >(`/api/inventory/unallocated${query ? `?${query}` : ''}`);
  },
  exportInventoryOverviewCsv: async (params?: {
    q?: string;
    category?: string;
    lifecycle?: string;
    salesCountry?: string;
    merchantCode?: string;
    ownerName?: string;
    developerName?: string;
    view?: string;
    columns?: string[];
    snapshotDate?: string;
    productScope?: 'goods' | 'accessory';
    full?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.lifecycle) qs.set('lifecycle', params.lifecycle);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.merchantCode) qs.set('merchantCode', params.merchantCode);
    if (params?.ownerName) qs.set('ownerName', params.ownerName);
    if (params?.developerName) qs.set('developerName', params.developerName);
    if (params?.view) qs.set('view', params.view);
    if (params?.snapshotDate) qs.set('snapshotDate', params.snapshotDate);
    if (params?.productScope === 'accessory') qs.set('productScope', 'accessory');
    if (params?.full) qs.set('full', 'true');
    if (params?.columns?.length) {
      qs.set('columns', params.columns.map((c) => encodeURIComponent(c)).join(','));
    }
    const query = qs.toString();
    const res = await apiFetch(apiUrl(`/api/inventory/overview/export${query ? `?${query}` : ''}`));
    return handleExportResponse(
      res,
      `inventory-turnover-${new Date().toISOString().slice(0, 10)}.csv`,
    );
  },
  exportInventoryCsv: async () => {
    const res = await apiFetch(apiUrl('/api/inventory/export'));
    return handleExportResponse(res, `inventory-${new Date().toISOString().slice(0, 10)}.csv`);
  },
  getMerchants: () =>
    request<Array<{ merchantCode: string; merchantName?: string | null }>>('/api/merchants'),
  getWarehouses: () =>
    request<
      Array<{
        id: string;
        code: string;
        name: string;
        regionGroup: string;
        countryCode?: string | null;
        allowCrossFulfill: boolean;
      }>
    >('/api/warehouses'),
  getLeadTimeProfiles: (params?: {
    warehouse?: string;
    merchant?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.warehouse) qs.set('warehouse', params.warehouse);
    if (params?.merchant) qs.set('merchant', params.merchant);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return request<PaginatedResult<LeadTimeProfile>>(
      `/api/lead-time-profiles${query ? `?${query}` : ''}`,
    );
  },
  upsertLeadTimeProfile: (data: LeadTimeProfileInput) =>
    request<LeadTimeProfile>('/api/lead-time-profiles', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  deleteLeadTimeProfile: (id: string) =>
    request<{ ok: true }>(`/api/lead-time-profiles/${id}`, { method: 'DELETE' }),
  getShipments: (params?: {
    delayed?: boolean;
    page?: number;
    pageSize?: number;
    q?: string;
    skuId?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.delayed) qs.set('delayed', '1');
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.skuId?.trim()) qs.set('skuId', params.skuId.trim());
    const query = qs.toString();
    return request<PaginatedResult<Shipment>>(`/api/shipments${query ? `?${query}` : ''}`);
  },
  upsertShipmentMilestone: (shipmentId: string, data: ShipmentMilestoneInput) =>
    request<ShipmentMilestone>(`/api/shipments/${encodeURIComponent(shipmentId)}/milestones`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getChannelWarehousePrefs: () =>
    request<
      Array<{
        channel: string;
        primaryWarehouseCode: string;
        overflowWarehouseCodes?: string | null;
        lastMileCostIndex: string;
      }>
    >('/api/channel-warehouse-prefs'),
  getSafetyStock: (params?: {
    page?: number;
    pageSize?: number;
    q?: string;
    warehouse?: string;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.warehouse?.trim()) qs.set('warehouse', params.warehouse.trim());
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<
      PaginatedResult<{
        id: string | null;
        skuId: string;
        skuCode: string;
        skuName: string;
        warehouseCode: string;
        safetyStockQty: number | null;
        reorderPoint: number | null;
        reorderQty: number | null;
        safetyStockDays: number | null;
        safetyStockMethod: SafetyStockMethod;
        serviceLevel: string | null;
        demandStdDev: string | null;
        leadTimeStdDev: string | null;
        calcMethod: string | null;
        lastCalcAt?: string | null;
      }>
    >(`/api/safety-stock${query ? `?${query}` : ''}`);
  },
  getSafetyStockSuggestions: (params?: {
    pairs?: Array<{ skuId: string; warehouseCode: string }>;
    serviceLevel?: number;
    sort?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.pairs?.length) {
      qs.set(
        'pairs',
        params.pairs.map((p) => `${p.skuId}:${p.warehouseCode}`).join(','),
      );
    }
    if (params?.serviceLevel != null) qs.set('serviceLevel', String(params.serviceLevel));
    if (params?.sort) qs.set('sort', params.sort);
    const query = qs.toString();
    return request<{ items: SafetyStockSuggestionView[]; total: number }>(
      `/api/safety-stock/suggestions${query ? `?${query}` : ''}`,
    );
  },
  updateSafetyStock: (
    skuId: string,
    data: {
      safetyStockQty: number;
      reorderPoint: number;
      reorderQty: number;
      safetyStockDays?: number | null;
      safetyStockMethod: SafetyStockMethod;
      serviceLevel: number | null;
    },
    warehouseCode?: string,
  ) => {
    const qs = warehouseCode ? `?warehouse=${encodeURIComponent(warehouseCode)}` : '';
    return request(`/api/safety-stock/${skuId}${qs}`, { method: 'PUT', body: JSON.stringify(data) });
  },
  calculateSafetyStock: (
    skuId: string,
    data: { safetyStockMethod: SafetyStockMethod; serviceLevel: number | null },
    warehouseCode?: string,
  ) => {
    const qs = warehouseCode ? `?warehouse=${encodeURIComponent(warehouseCode)}` : '';
    return request(`/api/safety-stock/${skuId}/calculate${qs}`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getAlerts: (params?: {
    page?: number;
    pageSize?: number;
    q?: string;
    horizonDays?: string;
    alertType?: string;
    resolved?: 'open' | 'done';
    productScope?: ProductScope;
    view?: string;
    grain?: 'sku' | 'warehouse';
    suggestOrder?: 'yes' | 'no';
    suggestShip?: 'yes' | 'no';
    fulfillmentRegion?: string;
    platform?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.horizonDays) qs.set('horizonDays', params.horizonDays);
    if (params?.alertType) qs.set('alertType', params.alertType);
    if (params?.resolved) qs.set('resolved', params.resolved);
    if (params?.view) qs.set('view', params.view);
    if (params?.grain) qs.set('grain', params.grain);
    if (params?.suggestOrder) qs.set('suggestOrder', params.suggestOrder);
    if (params?.suggestShip) qs.set('suggestShip', params.suggestShip);
    if (params?.fulfillmentRegion?.trim()) qs.set('fulfillmentRegion', params.fulfillmentRegion.trim());
    if (params?.platform?.trim()) qs.set('platform', params.platform.trim());
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<{
      items: Array<{
        id: string;
        skuId: string;
        skuCode: string;
        skuName: string;
        warehouseCode?: string | null;
        fulfillmentRegion?: string | null;
        platform?: string | null;
        alertType: string;
        currentQty: number;
        safetyQty: number;
        horizonDays?: number | null;
        projectedQty?: number | null;
        projectedStockoutDate?: string | null;
        localQty: number;
        overseasQty: number;
        inTransitQty: number;
        futureNeedQty: number | null;
        networkLocalQty: number | null;
        networkOverseasQty: number | null;
        networkInTransitQty: number | null;
        networkFutureNeedQty: number | null;
        networkStockoutDate: string | null;
        action?: string | null;
        priceReason?: string | null;
        level?: string | null;
        ownerLabel?: string | null;
        hasShippableLots?: boolean;
        hasUnallocatedLocal?: boolean;
        onHandCoverageDays?: number | null;
        inTransitCoverageDays?: number | null;
        inTransitUndatedQty?: number | null;
        daysToStockout?: number | null;
        coverageDays?: number | null;
        bandDays?: number | null;
        networkAvgDaily?: number | null;
        turnoverSales7d?: number | null;
        turnoverSales14d?: number | null;
        turnoverSales30d?: number | null;
        networkBandDays?: number | null;
        networkOnHandTransitDays?: number | null;
        warehouseOnHandTransitDays?: number | null;
        demand150?: number | null;
        demand120?: number | null;
        demand90?: number | null;
        gap90?: number | null;
        gap120?: number | null;
        gap150?: number | null;
        orderByDate?: string | null;
        orderQty?: number | null;
        orderNow?: boolean;
        orderOverseasReference?: boolean;
        ship60?: number | null;
        urgent45?: number | null;
        shipByDate?: string | null;
        shipQty?: number | null;
        shipNow?: boolean;
        orderWindowCovered?: boolean;
        shipWindowCovered?: boolean;
        isResolved: boolean;
      }>;
      total: number;
      page: number;
      pageSize: number;
      openCount: number;
    }>(`/api/alerts${query ? `?${query}` : ''}`);
  },
  getAlertSummary: (params?: { productScope?: ProductScope }) => {
    const qs = new URLSearchParams();
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<InventoryRiskCounts>(`/api/alerts/summary${query ? `?${query}` : ''}`);
  },
  resolveAlert: (id: string) => request(`/api/alerts/${id}/resolve`, { method: 'PATCH' }),
  getReorderSuggestions: (params?: {
    q?: string;
    sku?: string;
    warehouse?: string;
    fulfillmentRegion?: string;
    platform?: string;
    status?: 'pending' | 'accepted' | 'ignored';
    queue?: 'auto' | 'manual' | 'all';
    page?: number;
    pageSize?: number;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.sku?.trim()) qs.set('sku', params.sku.trim());
    if (params?.warehouse?.trim()) qs.set('warehouse', params.warehouse.trim());
    if (params?.fulfillmentRegion?.trim()) qs.set('fulfillmentRegion', params.fulfillmentRegion.trim());
    if (params?.platform?.trim()) qs.set('platform', params.platform.trim());
    if (params?.status) qs.set('status', params.status);
    if (params?.queue) qs.set('queue', params.queue);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<
      PaginatedResult<{
        id: string;
        skuId: string;
        skuCode: string;
        skuName: string;
        merchantCode?: string | null;
        merchantName?: string | null;
        warehouseCode?: string | null;
        fulfillmentRegion?: string | null;
        platform?: string | null;
        suggestedQty: number;
        suggestedDate: string;
        reason: string;
        healthStatus?: InventoryHealth | null;
        coverageDays?: string | null;
        totalLeadDays?: number | null;
        latestOrderDays?: string | null;
        metrics?: Record<string, unknown> | null;
        status: string;
        planId?: string | null;
      }>
    >(`/api/reorder/suggestions${query ? `?${query}` : ''}`);
  },
  getPurchaseTracking: (params?: {
    status?: PurchaseDraftStatus;
    page?: number;
    pageSize?: number;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const query = qs.toString();
    return request<
      PaginatedResult<{
        id: string;
        draftNo: string;
        skuCode: string;
        skuName: string;
        qty: number;
        receivedQty: number;
        remainingQty: number;
        expectedDate?: string | null;
        etaAvailable?: string | null;
        confirmedDeliveryDate?: string | null;
        plannedProductionDoneDate?: string | null;
        actualProductionDoneDate?: string | null;
        plannedPickupDate?: string | null;
        etd?: string | null;
        etaPort?: string | null;
        customsDoneDate?: string | null;
        etaWarehouse?: string | null;
        transportMode?: string | null;
        actualShipDate?: string | null;
        actualReceivedDate?: string | null;
        source: string;
        planId?: string | null;
        planItemId?: string | null;
        planNo?: string | null;
        merchantCode?: string | null;
        merchantName?: string | null;
        status: PurchaseDraftStatus;
        statusLabel: string;
        exceptionReason?: string | null;
        remark?: string | null;
      }>
    >(`/api/purchase-drafts${query ? `?${query}` : ''}`);
  },
  updatePurchaseTracking: (
    id: string,
    data: {
      status?: PurchaseDraftStatus;
      remark?: string;
      etaAvailable?: string;
      confirmedDeliveryDate?: string;
      plannedProductionDoneDate?: string | null;
      actualProductionDoneDate?: string | null;
      plannedPickupDate?: string | null;
      etd?: string | null;
      etaPort?: string | null;
      customsDoneDate?: string | null;
      etaWarehouse?: string | null;
      transportMode?: string | null;
      actualShipDate?: string;
      exceptionReason?: string;
    },
  ) => request(`/api/purchase-drafts/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  receivePurchaseTracking: (
    id: string,
    data: { qtyReceived: number; receivedDate?: string; idempotencyKey?: string },
  ) =>
    request(`/api/purchase-drafts/${id}/receive`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getProcurementListConfig: () =>
    request<Record<ProcurementListType, ProcurementListConfig>>('/api/procurement/lists/config'),
  getProcurementListMeta: (type: ProcurementListType) =>
    request<ProcurementListMeta>(`/api/procurement/lists/${type}/meta`),
  listProcurementRows: (params: {
    type: ProcurementListType;
    page?: number;
    pageSize?: number;
    keyword?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.page) q.set('page', String(params.page));
    if (params.pageSize) q.set('pageSize', String(params.pageSize));
    if (params.keyword) q.set('keyword', params.keyword);
    const suffix = q.toString() ? `?${q}` : '';
    return request<{
      items: ProcurementListRow[];
      total: number;
      page: number;
      pageSize: number;
      columns: string[];
      meta: ProcurementListMeta;
    }>(`/api/procurement/lists/${params.type}${suffix}`);
  },
  previewProcurementFeishuSync: (type: ProcurementListType) =>
    request<{
      source: 'feishu';
      totalRows: number;
      columnOrder: string[];
      sample: Array<Record<string, string>>;
    }>(`/api/procurement/lists/${type}/sync/preview`, { method: 'POST' }),
  executeProcurementFeishuSync: (type: ProcurementListType) =>
    request<{
      imported: number;
      columnOrder: string[];
      source: 'feishu';
    }>(`/api/procurement/lists/${type}/sync`, { method: 'POST' }),
  previewProcurementFeishuPush: (type: ProcurementListType) =>
    request<{
      direction: 'to_feishu';
      mode: 'full_replace';
      localRowCount: number;
      feishuRowCount: number;
      toWrite: number;
      toDelete: number;
      columnOrder: string[];
      sample: Array<Record<string, string>>;
    }>(`/api/procurement/lists/${type}/push/preview`, { method: 'POST' }),
  executeProcurementFeishuPush: async (type: ProcurementListType) => {
    type SyncResult = {
      async?: false;
      direction: 'to_feishu';
      mode: 'full_replace';
      pushed: number;
      created: number;
      deleted: number;
    };
    type AsyncStart = {
      async: true;
      taskRunId: string;
      status: 'running';
      listType: ProcurementListType;
    };

    const initial = await request<SyncResult | AsyncStart>(
      `/api/procurement/lists/${type}/push`,
      { method: 'POST' },
    );
    if (!initial.async) return initial;

    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let attempt = 0; attempt < 720; attempt++) {
      await sleep(attempt < 5 ? 2000 : 5000);
      const task = await request<{
        taskRunId: string;
        status: 'running' | 'success' | 'failed';
        errorMessage?: string | null;
        result: SyncResult | null;
      }>(`/api/procurement/lists/${type}/push/tasks/${encodeURIComponent(initial.taskRunId)}`);
      if (task.status === 'running') continue;
      if (task.status === 'failed') {
        throw new Error(task.errorMessage ?? '同步到飞书失败');
      }
      if (task.result) return task.result;
      throw new Error('后台任务已完成但未返回结果');
    }
    throw new Error('同步到飞书超时，请稍后刷新列表查看飞书侧是否已更新');
  },
  getProcurementFeishuPushTask: (type: ProcurementListType, taskRunId: string) =>
    request<{
      taskRunId: string;
      listType: ProcurementListType;
      status: 'running' | 'success' | 'failed';
      startedAt: string;
      finishedAt: string | null;
      errorMessage: string | null;
      result: {
        direction: 'to_feishu';
        mode: 'full_replace';
        pushed: number;
        created: number;
        deleted: number;
        fieldsCreated: number;
      } | null;
    }>(`/api/procurement/lists/${type}/push/tasks/${encodeURIComponent(taskRunId)}`),
  previewProcurementUpload: async (type: ProcurementListType, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/procurement/lists/${type}/import/preview`), {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Preview failed');
    }
    return res.json() as Promise<{
      source: 'upload';
      totalRows: number;
      columnOrder: string[];
      sample: Array<Record<string, string>>;
    }>;
  },
  executeProcurementUpload: async (type: ProcurementListType, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/procurement/lists/${type}/import`), {
      method: 'POST',
      body: form,
    });
    const payload = await res.json().catch(() => ({ message: res.statusText }));
    if (!res.ok) {
      throw new Error(payload.message ?? 'Import failed');
    }
    return payload as {
      imported: number;
      columnOrder: string[];
      source: 'upload';
    };
  },
  listCostingPriceBook: (params?: {
    q?: string;
    category?: string;
    regionId?: string;
    factoryId?: string;
    activeOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.regionId) qs.set('regionId', params.regionId);
    if (params?.factoryId) qs.set('factoryId', params.factoryId);
    if (params?.activeOnly) qs.set('activeOnly', 'true');
    const query = qs.toString();
    return request<{ items: CostingPriceBookItem[] }>(
      `/api/procurement/costing/price-book${query ? `?${query}` : ''}`,
    );
  },
  createCostingPriceBookItem: (
    data: Omit<CostingBomLineInput, 'qtyNet' | 'lossRate' | 'sourceRef' | 'confidence' | 'unitPriceOverride' | 'isManual'> & {
      unitPrice: number;
      standard?: string;
      regionId?: string | null;
      factoryId?: string | null;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
    },
  ) =>
    request<CostingPriceBookItem>('/api/procurement/costing/price-book', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateCostingPriceBookItem: (
    id: string,
    data: Partial<{
      category: string;
      materialName: string;
      spec: string;
      standard: string;
      unit: string;
      unitPrice: number;
      notes: string;
      regionId: string | null;
      factoryId: string | null;
      effectiveFrom: string | null;
      effectiveTo: string | null;
    }>,
  ) =>
    request<CostingPriceBookItem>(`/api/procurement/costing/price-book/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  disableCostingPriceBookItem: (id: string) =>
    request<{ ok: boolean }>(`/api/procurement/costing/price-book/${id}/disable`, {
      method: 'POST',
    }),
  importCostingPriceBook: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl('/api/procurement/costing/price-book/import'), {
      method: 'POST',
      body: form,
    });
    const payload = await res.json().catch(() => ({ message: res.statusText }));
    if (!res.ok) throw new Error(payload.message ?? '导入失败');
    return payload as { imported: number; errors: number };
  },
  listCostingProjects: (params?: { page?: number; pageSize?: number; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q) qs.set('q', params.q);
    const query = qs.toString();
    return request<PaginatedResult<CostingProjectListItem>>(
      `/api/procurement/costing/projects${query ? `?${query}` : ''}`,
    );
  },
  createCostingProject: (data: { name?: string } = {}) =>
    request<{ id: string; projectNo: string; name: string; status: string }>(
      '/api/procurement/costing/projects',
      { method: 'POST', body: JSON.stringify(data) },
    ),
  getCostingProject: (id: string) =>
    request<CostingProjectDetail>(`/api/procurement/costing/projects/${id}`),
  downloadCostingProject: async (id: string) => {
    const res = await apiFetch(apiUrl(`/api/procurement/costing/projects/${id}/export`));
    if (!res.ok) {
      const payload = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(payload.message ?? '导出失败');
    }
    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const filename = disposition.match(/filename="([^"]+)"/i)?.[1] ?? `costing-${id}.xlsx`;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  },
  patchCostingProject: (
    id: string,
    data: {
      name?: string;
      category?: string | null;
      constructionType?: string | null;
      drawerCount?: number | null;
      defaultSubstrate?: string | null;
      carcassThicknessMm?: number | null;
      drawerBottomThicknessMm?: number | null;
      sideThicknessMm?: number | null;
      backThicknessMm?: number | null;
      bottomThicknessMm?: number | null;
      structureSummary?: string | null;
      designPrinciples?: string | null;
      hardwareFacts?: CostingHardwareFact[];
      otherHardwarePct?: number | null;
      regionId?: string | null;
      factoryId?: string | null;
      priceAsOf?: string | null;
    },
  ) =>
    request<CostingProjectDetail>(`/api/procurement/costing/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteCostingProject: (id: string) =>
    request<{ ok: boolean }>(`/api/procurement/costing/projects/${id}`, {
      method: 'DELETE',
    }),
  uploadCostingAttachment: async (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/procurement/costing/projects/${id}/attachments`), {
      method: 'POST',
      body: form,
    });
    const payload = await res.json().catch(() => ({ message: res.statusText }));
    if (!res.ok) throw new Error(payload.message ?? '上传失败');
    return payload as { ok: boolean };
  },
  analyzeCostingFacts: (id: string) =>
    request<{ started: true }>(`/api/procurement/costing/projects/${id}/analyze-facts`, {
      method: 'POST',
    }),
  confirmCostingDesignForApply: (id: string) =>
    request<CostingProjectDetail>(`/api/procurement/costing/projects/${id}/confirm-design`, {
      method: 'POST',
    }),
  startCostingExtract: (id: string, range?: { pageFrom?: number; pageTo?: number }) =>
    request<{ runId: string }>(`/api/procurement/costing/projects/${id}/extract`, {
      method: 'POST',
      body: JSON.stringify(range ?? {}),
    }),
  applyCostingFacts: (id: string) =>
    request<CostingProjectDetail>(`/api/procurement/costing/projects/${id}/apply-facts`, {
      method: 'POST',
    }),
  computeCostingProject: (id: string) =>
    request<CostingProjectDetail>(`/api/procurement/costing/projects/${id}/compute`, {
      method: 'POST',
    }),
  getCostingExtractRun: (id: string, runId: string) =>
    request<CostingExtractRun>(
      `/api/procurement/costing/projects/${id}/extract/runs/${runId}`,
    ),
  saveCostingBomLines: (id: string, lines: CostingBomLineInput[]) =>
    request<{ items: CostingBomLine[] }>(`/api/procurement/costing/projects/${id}/bom-lines`, {
      method: 'PUT',
      body: JSON.stringify({ lines }),
    }),
  createCostingBomLine: (id: string, line: CostingBomLineInput) =>
    request<CostingBomLine>(`/api/procurement/costing/projects/${id}/bom-lines`, {
      method: 'POST',
      body: JSON.stringify(line),
    }),
  patchCostingBomLine: (id: string, lineId: string, patch: Partial<CostingBomLineInput>) =>
    request<CostingBomLine>(`/api/procurement/costing/projects/${id}/bom-lines/${lineId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  bindCostingBomLinePriceBook: (id: string, lineId: string, priceBookId: string) =>
    request<CostingBomLine>(
      `/api/procurement/costing/projects/${id}/bom-lines/${lineId}/bind-price-book`,
      {
        method: 'POST',
        body: JSON.stringify({ priceBookId }),
      },
    ),
  deleteCostingBomLine: (id: string, lineId: string) =>
    request<{ ok: boolean }>(`/api/procurement/costing/projects/${id}/bom-lines/${lineId}`, {
      method: 'DELETE',
    }),
  getCostingStatus: () =>
    request<{
      difyEnabled: boolean;
      preprocessMode: string;
      productCategories: string[];
      categoryFamilies: Array<{ category: string; familyId: string }>;
      bomLineCategories?: string[];
    }>('/api/procurement/costing/status'),
  listCostingRegions: (activeOnly = false) =>
    request<{ items: CostingRegion[] }>(
      `/api/procurement/costing/regions${activeOnly ? '?activeOnly=true' : ''}`,
    ),
  createCostingRegion: (data: { name: string; code?: string }) =>
    request<CostingRegion>('/api/procurement/costing/regions', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  listCostingFactories: (activeOnly = false) =>
    request<{ items: CostingFactory[] }>(
      `/api/procurement/costing/factories${activeOnly ? '?activeOnly=true' : ''}`,
    ),
  createCostingFactory: (data: { name: string; code?: string; regionId?: string | null }) =>
    request<CostingFactory>('/api/procurement/costing/factories', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  patchCostingFactoryPackProfile: (id: string, packProfile: CostingPackProfileInput | null) =>
    request<CostingFactory>(`/api/procurement/costing/factories/${id}/pack-profile`, {
      method: 'PATCH',
      body: JSON.stringify({ packProfile }),
    }),
  listCostingFeeRates: (params?: { regionId?: string; factoryId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.regionId) qs.set('regionId', params.regionId);
    if (params?.factoryId) qs.set('factoryId', params.factoryId);
    const query = qs.toString();
    return request<{ items: CostingFeeRate[] }>(
      `/api/procurement/costing/fee-rates${query ? `?${query}` : ''}`,
    );
  },
  upsertCostingFeeRate: (data: {
    name: string;
    regionId: string;
    factoryId: string;
    rate: number;
  }) =>
    request<CostingFeeRate>('/api/procurement/costing/fee-rates', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  disableCostingFeeRate: (id: string) =>
    request<{ ok: boolean }>(`/api/procurement/costing/fee-rates/${id}/disable`, {
      method: 'POST',
    }),
  clearProcurementList: (type: ProcurementListType) =>
    request<{ deleted: number }>(`/api/procurement/lists/${type}/clear`, { method: 'POST' }),
  getPmcPlans: (params?: { page?: number; pageSize?: number; q?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.status) qs.set('status', params.status);
    const query = qs.toString();
    return request<
      PaginatedResult<{
        id: string;
        planNo: string;
        name: string;
        merchantCode: string;
        merchantName?: string | null;
        targetWarehouseCode?: string | null;
        planDate: string;
        deliveryDate: string;
        status: string;
      }>
    >(`/api/pmc/plans${query ? `?${query}` : ''}`);
  },
  getPmcPlan: (id: string) =>
    request<{
      id: string;
      planNo: string;
      name: string;
      merchantCode: string;
      merchantName?: string | null;
      targetWarehouseCode?: string | null;
      planDate: string;
      deliveryDate: string;
      status: string;
      items: Array<{
        id: string;
        skuCode: string;
        skuName: string;
        warehouseCode?: string | null;
        plannedQty: number;
        completedQty: number | null;
        unit: string;
      }>;
      purchaseTracking?: Array<{
        id: string;
        draftNo: string;
        skuCode: string;
        qty: number;
        receivedQty: number;
        status: string;
        planItemId?: string | null;
        confirmedDeliveryDate?: string | null;
        exceptionReason?: string | null;
      }>;
    }>(`/api/pmc/plans/${id}`),
  exportPmcPlan: async (id: string, planNo?: string, format: 'csv' | 'xlsx' = 'csv') => {
    const qs = format === 'xlsx' ? '?format=xlsx' : '';
    const res = await apiFetch(apiUrl(`/api/pmc/plans/${id}/export${qs}`));
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Export failed');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${planNo ?? id}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  },
  exportPmcPlanCsv: async (id: string, planNo?: string) => {
    const res = await apiFetch(apiUrl(`/api/pmc/plans/${id}/export`));
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Export failed');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${planNo ?? id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },
  createPmcPlan: (data: {
    name: string;
    merchantCode: string;
    merchantName?: string;
    targetWarehouseCode: string;
    planDate: string;
    deliveryDate: string;
    remark?: string;
    items: Array<{ skuId: string; plannedQty: number; unit?: string; warehouseCode?: string }>;
  }) => request('/api/pmc/plans', { method: 'POST', body: JSON.stringify(data) }),
  updatePmcPlanStatus: (id: string, status: string) =>
    request(`/api/pmc/plans/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  updatePmcPlanItem: (planId: string, itemId: string, data: { completedQty?: number; plannedQty?: number }) =>
    request(`/api/pmc/plans/${planId}/items/${itemId}`, { method: 'PUT', body: JSON.stringify(data) }),
  receivePmcPlanItem: (
    planId: string,
    itemId: string,
    data: { qtyReceived: number; receivedDate?: string; idempotencyKey?: string },
  ) =>
    request(`/api/pmc/plans/${planId}/items/${itemId}/receive`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  importData: (
    type: ImportType,
    body: { csv: string; planName?: string; planDate?: string; deliveryDate?: string; merchantCode?: string; merchantName?: string },
  ) =>
    request<{
      imported: number;
      errors: string[];
      createdSkus?: number;
      updatedSkus?: number;
      batchId?: string;
      batchStatus?: string;
      validationIssues?: ImportValidationIssue[];
    }>(`/api/import/${type}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  importFile: async (
    type: ImportType,
    file: File,
    meta?: { planName?: string; planDate?: string; deliveryDate?: string; merchantCode?: string; merchantName?: string },
  ) => {
    const form = new FormData();
    form.append('file', file);
    if (meta?.planName) form.append('planName', meta.planName);
    if (meta?.planDate) form.append('planDate', meta.planDate);
    if (meta?.deliveryDate) form.append('deliveryDate', meta.deliveryDate);
    if (meta?.merchantCode) form.append('merchantCode', meta.merchantCode);
    if (meta?.merchantName) form.append('merchantName', meta.merchantName);
    const res = await apiFetch(apiUrl(`/api/import/${type}`), { method: 'POST', body: form });
    const payload = await res.json().catch(() => ({ message: res.statusText }));
    if (!res.ok) {
      throw new Error(payload.message ?? 'Import failed');
    }
    return payload as {
      imported: number;
      errors: string[];
      createdSkus?: number;
      updatedSkus?: number;
      batchId?: string;
      batchStatus?: string;
      async?: boolean;
      rowCount?: number;
      message?: string;
      validationIssues?: ImportValidationIssue[];
    };
  },
  importInventoryCsv: (csv: string) =>
    request<{ imported: number; errors: string[] }>('/api/import/inventory', {
      method: 'POST',
      body: JSON.stringify({ csv }),
    }),
  runStockAlert: () =>
    request<{
      accepted?: boolean;
      taskRunId?: string;
      status?: string;
      message?: string;
      skipped?: boolean;
    }>('/api/tasks/stock-alert', { method: 'POST' }),
  getTaskRun: (id: string) => request<TaskRunSummary>(`/api/tasks/runs/${id}`),
  runReplenishmentForecast: () => request('/api/tasks/replenishment-forecast', { method: 'POST' }),
  getAiConfig: () =>
    request<{
      mode: 'local' | 'dify';
      difyEnabled: boolean;
      replenishmentWorkflow?: boolean;
      alertWorkflow?: boolean;
      salesForecastWorkflow?: boolean;
    }>('/api/ai/config'),
  getAiConversations: () =>
    request<Array<{ id: string; title: string | null; createdAt: string }>>('/api/ai/conversations'),
  getAiMessages: (conversationId: string) =>
    request<{
      conversation: { id: string; title: string | null };
      messages: Array<{
        id: string;
        role: 'user' | 'assistant';
        content: string;
        sources?: Array<{ document_name?: string; content?: string }> | null;
        createdAt: string;
      }>;
    }>(`/api/ai/conversations/${conversationId}/messages`),
  chat: (body: {
    query: string;
    conversationId?: string;
    skuCode?: string;
    skuId?: string;
    warehouseCode?: string;
  }) =>
    request<{
      answer: string;
      conversationId: string;
      sources?: Array<{ document_name?: string; content?: string }>;
      mode?: 'local' | 'dify' | 'local-fallback';
      mock?: boolean;
      fallback?: boolean;
    }>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getFobFeeRules: (params?: {
    sourceBillType?: 'trucking' | 'freight';
    portId?: string;
  }) => {
    const search = new URLSearchParams();
    if (params?.sourceBillType) search.set('sourceBillType', params.sourceBillType);
    if (params?.portId) search.set('portId', params.portId);
    const q = search.toString() ? `?${search.toString()}` : '';
    return request<
      Array<{
        id: string;
        feeType: string | null;
        sourceBillType: string;
        matchPattern: string | null;
        allocationMethod: 'by_volume' | 'by_ticket' | 'fixed' | 'manual';
        defaultStage: string;
        priority: number;
        isActive: boolean;
        remark: string | null;
        portId: string | null;
        createdAt: string;
      }>
    >(`/api/logistics/fob-fee-rules${q}`);
  },
  createFobFeeRule: (data: {
    feeType?: string;
    matchPattern?: string;
    sourceBillType: 'trucking' | 'freight';
    allocationMethod: 'by_volume' | 'by_ticket' | 'fixed' | 'manual';
    defaultStage?: 'trucking' | 'freight' | 'customs' | 'other';
    priority?: number;
    remark?: string;
    isActive?: boolean;
    portId?: string | null;
  }) =>
    request('/api/logistics/fob-fee-rules', { method: 'POST', body: JSON.stringify(data) }),
  resetFobFeeRulePriorities: () =>
    request<{ ok: boolean; updated: number }>('/api/logistics/fob-fee-rules/reset-priorities', {
      method: 'POST',
    }),
  updateFobFeeRule: (
    id: string,
    data: {
      feeType?: string | null;
      matchPattern?: string | null;
      allocationMethod?: 'by_volume' | 'by_ticket' | 'fixed' | 'manual';
      defaultStage?: 'trucking' | 'freight' | 'customs' | 'other';
      priority?: number;
      remark?: string | null;
      isActive?: boolean;
      portId?: string | null;
    },
  ) =>
    request(`/api/logistics/fob-fee-rules/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  getFobPorts: (params?: { activeOnly?: boolean }) => {
    const q = params?.activeOnly ? '?activeOnly=1' : '';
    return request<
      Array<{
        id: string;
        name: string;
        code: string | null;
        isActive: boolean;
        remark: string | null;
        createdAt: string;
        updatedAt: string;
      }>
    >(`/api/logistics/fob-ports${q}`);
  },
  createFobPort: (data: { name: string; code?: string; remark?: string; isActive?: boolean }) =>
    request('/api/logistics/fob-ports', { method: 'POST', body: JSON.stringify(data) }),
  updateFobPort: (
    id: string,
    data: { name?: string; code?: string | null; remark?: string | null; isActive?: boolean },
  ) => request(`/api/logistics/fob-ports/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  copyFobPortRules: (targetPortId: string, sourcePortId: string) =>
    request<{ ok: boolean; copied: number; sourcePortName: string; targetPortName: string }>(
      `/api/logistics/fob-ports/${targetPortId}/copy-rules`,
      { method: 'POST', body: JSON.stringify({ sourcePortId }) },
    ),
  getFobServiceProviders: (params?: { providerType?: 'trucking' | 'freight'; activeOnly?: boolean }) => {
    const search = new URLSearchParams();
    if (params?.providerType) search.set('providerType', params.providerType);
    if (params?.activeOnly) search.set('activeOnly', 'true');
    const q = search.toString() ? `?${search.toString()}` : '';
    return request<
      Array<{
        id: string;
        code: string;
        name: string;
        providerType: 'trucking' | 'freight';
        sortOrder: number;
        isActive: boolean;
        remark: string | null;
        createdAt: string;
        updatedAt: string;
      }>
    >(`/api/logistics/fob-service-providers${q}`);
  },
  createFobServiceProvider: (data: {
    code: string;
    name: string;
    providerType: 'trucking' | 'freight';
    sortOrder?: number;
    remark?: string;
    isActive?: boolean;
  }) =>
    request('/api/logistics/fob-service-providers', { method: 'POST', body: JSON.stringify(data) }),
  updateFobServiceProvider: (
    id: string,
    data: {
      name?: string;
      providerType?: 'trucking' | 'freight';
      sortOrder?: number;
      remark?: string | null;
      isActive?: boolean;
    },
  ) =>
    request(`/api/logistics/fob-service-providers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  toggleFobServiceProvider: (id: string) =>
    request(`/api/logistics/fob-service-providers/${id}/toggle`, { method: 'PATCH' }),
  getFobSettlements: (params?: { page?: number; pageSize?: number; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const query = qs.toString();
    return request<
      PaginatedResult<{
        id: string;
        batchNo: string;
        name: string;
        settlementPeriod: string;
        settlementType: 'trucking' | 'freight';
        serviceProviderId: string;
        usdToCnyRate: string;
        status: string;
        createdBy?: string | null;
        createdByName?: string | null;
        createdAt: string;
        serviceProvider: {
          id: string;
          code: string;
          name: string;
          providerType: 'trucking' | 'freight';
        } | null;
      }>
    >(`/api/logistics/fob-settlements${query ? `?${query}` : ''}`);
  },
  getFobSettlement: (id: string) =>
    request<{
      id: string;
      batchNo: string;
      name: string;
      settlementPeriod: string;
      settlementType: 'trucking' | 'freight';
      serviceProviderId: string;
      usdToCnyRate: string;
      status: string;
      createdBy?: string | null;
      createdByName?: string | null;
      createdAt: string;
      serviceProvider: {
        id: string;
        code: string;
        name: string;
        providerType: 'trucking' | 'freight';
      } | null;
      merchantShipments: Array<Record<string, unknown>>;
      containerStats: Array<{
        id: string;
        containerNo: string;
        merchantCode: string;
        merchantName?: string | null;
        volumeCbm: string;
        ticketCount: number;
        businessNos: string;
        factoryType: string;
        skuCodes: string;
      }>;
      truckingItems: Array<Record<string, unknown>>;
      freightItems: Array<Record<string, unknown>>;
      pendingExceptions: number;
      allocations: Array<{
        id: string;
        containerNo: string;
        merchantCode: string;
        stage: string;
        feeType: string;
        sourceBillItemId?: string | null;
        allocationMethod: string;
        sourceAmountCny?: string;
        volumeRatio: string;
        ticketRatio?: string | null;
        allocatedAmountCny: string;
        isManualOverride?: boolean;
        overrideReason?: string | null;
      }>;
      merchantSummary: Array<{
        merchantCode: string;
        merchantName?: string | null;
        truckingTotal: number;
        freightTotal: number;
        customsTotal: number;
        otherTotal: number;
        grandTotal: number;
        paymentStatus: 'paid' | 'unpaid' | 'not_required';
        paymentRemark: string | null;
      }>;
      nonFobContainers?: string[];
      containerMatch?: {
        volumeCount: number;
        billCount: number;
        matchedCount: number;
        matched: string[];
        volumeOnly: string[];
        billOnly: string[];
        nonFobOnly: string[];
        canAllocate: boolean;
      };
      portReadiness?: {
        ok: boolean;
        blockers: string[];
        unregistered: Array<{ portName: string; containerCount: number }>;
        noRules: Array<{ portName: string; containerCount: number }>;
        missingPortContainers: string[];
        conflictContainers: string[];
      } | null;
    }>(`/api/logistics/fob-settlements/${id}`),
  createFobSettlement: (data: {
    name: string;
    settlementPeriod: string;
    settlementType: 'trucking' | 'freight';
    serviceProviderId: string;
    usdToCnyRate?: number;
    remark?: string;
  }) =>
    request('/api/logistics/fob-settlements', { method: 'POST', body: JSON.stringify(data) }),
  updateFobSettlement: (
    id: string,
    data: { name?: string; usdToCnyRate?: number; status?: string; remark?: string },
  ) =>
    request(`/api/logistics/fob-settlements/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteFobSettlement: (id: string) =>
    request<{ ok: boolean }>(`/api/logistics/fob-settlements/${id}`, { method: 'DELETE' }),
  patchFobMerchantPayments: (
    id: string,
    data: {
      updates: Array<{
        merchantCode: string;
        paymentStatus: 'paid' | 'unpaid' | 'not_required';
        remark?: string;
      }>;
    },
  ) =>
    request<{ ok: boolean; updated: number }>(
      `/api/logistics/fob-settlements/${id}/merchant-payments`,
      { method: 'PATCH', body: JSON.stringify(data) },
    ),
  downloadFobTemplate: async (type: 'volume' | 'trucking' | 'freight') => {
    const res = await apiFetch(apiUrl(`/api/logistics/fob-settlements/templates/${type}`));
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(err.message ?? 'Download failed');
    }
    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = match ? decodeURIComponent(match[1]) : `fob-${type}-template.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },
  importFobTrucking: async (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/logistics/fob-settlements/${id}/import/trucking`), {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw importRequestError(err, 'Import failed');
    }
    return res.json() as Promise<{
      imported: number;
      containers: number;
      skippedRows: number;
      errors: string[];
      warnings?: string[];
    }>;
  },
  importFobFreight: async (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/logistics/fob-settlements/${id}/import/freight`), {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw importRequestError(err, 'Import failed');
    }
    return res.json() as Promise<{
      imported: number;
      containers: number;
      skippedRows: number;
      errors: string[];
      warnings?: string[];
    }>;
  },
  importFobShipments: async (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/logistics/fob-settlements/${id}/import/shipments`), {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      throw importRequestError(err, 'Import failed');
    }
    return res.json() as Promise<{
      imported: number;
      containers: number;
      merchants: number;
      skippedRows: number;
      errors: string[];
      warnings?: string[];
    }>;
  },
  getFobExceptions: (id: string) =>
    request<{
      items: Array<{
        id: string;
        billType: 'trucking' | 'freight';
        containerNo: string;
        feeType: string;
        amountCny: number;
        adjustedAmountCny: number;
        allocationMethod: string | null;
        assignedMerchantCode: string | null;
        exceptionStatus: string | null;
        exceptionReason?: 'unconfigured' | 'remark' | 'amount' | 'fee_name';
        exceptionReasonLabel?: string;
        reviewNote: string | null;
        remark: string | null;
      }>;
      pendingCount: number;
    }>(`/api/logistics/fob-settlements/${id}/exceptions`),
  patchFobException: (
    id: string,
    itemId: string,
    data: {
      billType: 'trucking' | 'freight';
      exceptionStatus?: 'pending' | 'confirmed' | 'rejected';
      assignedMerchantCode?: string;
      adjustedAmountCny?: number;
      allocationMethod?: 'by_volume' | 'by_ticket' | 'fixed' | 'manual';
      reviewNote?: string;
    },
  ) =>
    request(`/api/logistics/fob-settlements/${id}/exceptions/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  getFobReconcile: (id: string) =>
    request<{
      billTotalCny: number;
      allocationTotalCny: number;
      diffCny: number;
      balanced: boolean;
      pendingExceptions: number;
      warnings: string[];
      containerChecks: Array<{
        containerNo: string;
        feeType: string;
        sourceBillType: 'trucking' | 'freight';
        sourceBillItemId: string;
        sourceAmountCny: number;
        allocatedCny: number;
        diffCny: number;
      }>;
    }>(`/api/logistics/fob-settlements/${id}/reconcile`),
  postFobAdjustment: (
    id: string,
    data: {
      allocationId: string;
      adjustType: 'amount' | 'merchant' | 'exclude';
      adjustedValue: string;
      reason?: string;
    },
  ) =>
    request(`/api/logistics/fob-settlements/${id}/adjustments`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  calculateFobSettlement: async (id: string) => {
    const res = await apiFetch(apiUrl(`/api/logistics/fob-settlements/${id}/calculate`), {
      method: 'POST',
    });
    const body = await res.json().catch(() => ({ message: res.statusText }));
    if (!res.ok) {
      const err = new Error(body.message ?? '核算失败') as Error & {
        warnings?: string[];
        containerMatch?: {
          volumeCount: number;
          billCount: number;
          matchedCount: number;
          matched: string[];
          volumeOnly: string[];
          billOnly: string[];
          nonFobOnly: string[];
          canAllocate: boolean;
        };
      };
      err.warnings = body.warnings;
      err.containerMatch = body.containerMatch;
      throw err;
    }
    return body as {
      allocationCount: number;
      warnings: string[];
      reconcile: {
        billTotalCny: number;
        allocationTotalCny: number;
        diffCny: number;
        balanced: boolean;
      };
      merchantSummary: Array<{
        merchantCode: string;
        grandTotal: number;
        paymentStatus?: 'paid' | 'unpaid' | 'not_required';
        paymentRemark?: string | null;
      }>;
    };
  },
  downloadFobReconcileTotal: async (id: string) => {
    const res = await apiFetch(apiUrl(`/api/logistics/fob-settlements/${id}/export/reconcile-total`));
    await downloadAttachment(res, '分摊总账.xlsx');
  },
  downloadFobReconcileByMerchant: async (id: string) => {
    const res = await apiFetch(apiUrl(`/api/logistics/fob-settlements/${id}/export/reconcile-by-merchant`));
    await downloadAttachment(res, '按工厂主体导出.zip');
  },
  getSalesPlatforms: (station?: string) => {
    const qs = station ? `?station=${encodeURIComponent(station)}` : '';
    return request<Array<{ code: string; name: string; station?: string | null }>>(
      `/api/sales-platforms${qs}`,
    );
  },
  getSalesHistoryPlatforms: () =>
    request<Array<{ code: string; name: string }>>('/api/sales/platforms'),
  getSalesHistoryCategories: () => request<string[]>('/api/sales/categories'),
  getSalesImportPolicy: () =>
    request<{
      mode: 'full_init' | 'incremental';
      importMinSaleDate: string | null;
      recommendedIncrementalDate: string;
      dailyRetentionDays: number;
      isProduction: boolean;
    }>('/api/sales/import-policy'),
  searchSalesHistoryCategories: (q?: string, limit = 50) => {
    const qs = new URLSearchParams();
    if (q?.trim()) qs.set('q', q.trim());
    if (limit) qs.set('limit', String(limit));
    const query = qs.toString();
    return request<string[]>(`/api/sales/categories${query ? `?${query}` : ''}`);
  },
  getSalesHistoryMonthly: (params?: {
    skuCode?: string;
    from?: string;
    to?: string;
    channel?: string;
    category?: string;
    page?: number;
    pageSize?: number;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.skuCode) qs.set('skuCode', params.skuCode);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.channel) qs.set('channel', params.channel);
    if (params?.category) qs.set('category', params.category);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<{
      items: Array<{
        id: string;
        skuId: string;
        skuCode: string;
        skuName: string;
        category?: string | null;
        saleYear: number;
        month: number;
        saleMonth: string;
        qtySold: number;
        channel: string;
        source: string;
      }>;
      summary: { totalQty: number; rowCount: number };
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/sales/history/monthly${query ? `?${query}` : ''}`);
  },
  getSalesAnalyticsStatus: () =>
    request<{
      running: boolean;
      generatedAt: string | null;
      meta: SalesAnalyticsCubePayload['meta'] | null;
      errorMessage: string | null;
    }>('/api/sales-analytics/status'),
  getSalesAnalyticsCube: (params?: { productScope?: ProductScope }) => {
    const qs = new URLSearchParams();
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<SalesAnalyticsCubePayload>(
      `/api/sales-analytics/cube${query ? `?${query}` : ''}`,
    );
  },
  rebuildSalesAnalyticsCube: () =>
    request<{ ok: true }>('/api/sales-analytics/rebuild', { method: 'POST' }),
  getSalesForecastStations: () => request<string[]>('/api/sales-forecast/stations'),
  getSalesForecastCategories: (q?: string, limit = 50) => {
    const qs = new URLSearchParams();
    if (q?.trim()) qs.set('q', q.trim());
    if (limit) qs.set('limit', String(limit));
    const query = qs.toString();
    return request<string[]>(`/api/sales-forecast/categories${query ? `?${query}` : ''}`);
  },
  getSalesForecastProjectGroups: (q?: string, limit = 50) => {
    const qs = new URLSearchParams();
    if (q?.trim()) qs.set('q', q.trim());
    if (limit) qs.set('limit', String(limit));
    const query = qs.toString();
    return request<string[]>(`/api/sales-forecast/project-groups${query ? `?${query}` : ''}`);
  },
  generateSalesForecastBaseline: async (body: {
    station?: string;
    platform?: string;
    projectGroup?: string;
    projectGroups?: string[];
    skuCode?: string;
    versionName?: string;
    targetVersionId?: string;
    monthCount?: number;
    startMonth?: string;
    background?: boolean;
    excludeAccessories?: boolean;
  }) => {
    const url = apiUrl('/api/sales-forecasts/generate-baseline');
    const res = await apiFetch(url, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      let message = res.statusText;
      try {
        const err = JSON.parse(text) as { message?: string };
        message = err.message ?? message;
      } catch {
        if (text) message = text.slice(0, 200);
      }
      throw new Error(message ? `HTTP ${res.status}: ${message}` : `HTTP ${res.status}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    return { ...data, async: res.status === 202 } as
      | {
          async: true;
          taskRunId: string;
          status: 'running';
          activeSkuCount: number;
          monthCount: number;
          estimatedForecastRows: number;
          maxForecastRows: number;
          platformCount?: number;
        }
      | {
          async: false;
          version: {
            id: string;
            versionNo: string;
            versionName: string;
            station?: string | null;
            status: string;
          };
          forecastRows: number;
          reviewRows: number;
          platformsGenerated?: string[];
          eligibilityStats?: {
            eligible: number;
            skipped: number;
            byTier: { core: number; mid: number; tail: number };
          };
        };
  },
  getSalesForecastBaselineTask: (taskRunId: string) =>
    request<{
      taskRunId: string;
      status: 'running' | 'success' | 'failed';
      startedAt: string;
      finishedAt: string | null;
      errorMessage: string | null;
      result: {
        version: {
          id: string;
          versionNo: string;
          versionName: string;
          station?: string | null;
          status: string;
        };
        forecastRows: number;
        reviewRows: number;
        platformsGenerated?: string[];
        eligibilityStats?: {
          eligible: number;
          skipped: number;
          byTier: { core: number; mid: number; tail: number };
        };
      } | null;
    }>(`/api/sales-forecasts/generate-baseline/tasks/${encodeURIComponent(taskRunId)}`),
  runDifySingleSkuForecast: (body: {
    skuCode: string;
    station: string;
    platform?: string;
    versionId?: string;
    monthCount?: number;
    assistMode?: 'auto' | 'human';
    exogenousFactors?: {
      factors: Array<{
        monthLabel: string;
        reason: 'price_change' | 'ad' | 'promo' | 'listing_change' | 'other';
        intensity?: number;
        note?: string;
      }>;
      operatorNote?: string;
    };
  }) =>
    request<{
      skuCode: string;
      skuName: string;
      tier: string;
      difyEnabled: boolean;
      rationale: string;
      monthlyForecasts: Array<{
        monthLabel: string;
        forecastYear: number;
        month: number;
        forecastDailyAvg: number;
        confidence?: string;
        rationale?: string;
      }>;
      writtenRows: number;
      missingMonths?: string[];
      versionId: string;
    }>('/api/sales-forecasts/dify/single', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getSalesForecastReviewItems: (params?: {
    versionId?: string;
    status?: 'pending' | 'reviewed' | 'ignored';
    severity?: 'critical' | 'warning' | 'info';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.versionId) qs.set('versionId', params.versionId);
    if (params?.status) qs.set('status', params.status);
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return request<{
      groupBy: 'sku_platform';
      items: ForecastReviewItemGroup[];
      total: number;
      page: number;
      pageSize: number;
      versionSummary: ForecastVersionSummary | null;
      contexts: Record<string, SkuForecastContext>;
      monthlyForecasts: Record<string, SkuMonthlyForecastCell[]>;
    }>(
      `/api/sales-forecasts/review-items${query ? `?${query}` : ''}`,
    );
  },
  batchUpdateSalesForecastReviewItems: (body: {
    ids: string[];
    status: 'pending' | 'reviewed' | 'ignored';
  }) =>
    request<{ updated: number }>('/api/sales-forecasts/review-items/batch-status', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateSalesForecastReviewItem: (
    id: string,
    body: { status?: 'pending' | 'reviewed' | 'ignored' },
  ) =>
    request<ForecastReviewItem>(`/api/sales-forecasts/review-items/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  getSalesForecastReviewStats: (versionId?: string) => {
    const qs = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
    return request<{
      totalRecords: number;
      total: number;
      pending: number;
      pendingSkuCount: number;
      reviewed: number;
      ignored: number;
      pendingBySeverity: { critical: number; warning: number; info: number };
    }>(`/api/sales-forecasts/review-items/stats${qs}`);
  },
  getSalesForecastVersionSummary: (versionId: string) =>
    request<ForecastVersionSummary>(
      `/api/sales-forecasts/version-summary?versionId=${encodeURIComponent(versionId)}`,
    ),
  getSalesForecastSkuDetail: (params: {
    versionId: string;
    skuId?: string;
    skuCode?: string;
    station: string;
    platform: string;
    months?: string[];
  }) => {
    const qs = new URLSearchParams({
      versionId: params.versionId,
      station: params.station,
      platform: params.platform,
    });
    if (params.skuId) qs.set('skuId', params.skuId);
    if (params.skuCode) qs.set('skuCode', params.skuCode);
    if (params.months?.length) qs.set('months', params.months.join(','));
    return request<{
      versionSummary: ForecastVersionSummary;
      context: SkuForecastContext | null;
      reviewItems: ForecastReviewItem[];
      actualByMonth: Array<{
        monthLabel: string;
        actualDailyAvg: number | null;
        inProgress: boolean;
      }>;
      sku: {
        id: string;
        code: string;
        name: string;
        category: string | null;
        productCategory: string | null;
        lifecycle: string | null;
        salesCountry: string | null;
        ownerName: string | null;
        developerName: string | null;
        merchantCode: string | null;
        merchantName: string | null;
        specAttrs: Record<string, string> | null;
        unit: string;
        leadTimeDays: number | null;
        moq: number | null;
      };
    }>(`/api/sales-forecasts/sku-detail?${qs}`);
  },
  clearSalesForecastReviewItems: (body: {
    versionId?: string;
    scope: 'all' | 'version' | 'completed';
    confirmAll?: boolean;
  }) =>
    request<{ deleted: number }>('/api/sales-forecasts/review-items/clear', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  batchSalesForecastReviewItems: (body: {
    versionId: string;
    action: 'accept_suggested' | 'ignore_info' | 'ignore_all_pending';
  }) =>
    request<{ updated: number; skipped: number }>('/api/sales-forecasts/review-items/batch', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getSalesForecastTrends: (params?: {
    dimensionType?: 'category' | 'project_group';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.dimensionType) qs.set('dimensionType', params.dimensionType);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return request<{
      items: Array<{
        id: string;
        dimensionType: 'category' | 'project_group';
        dimensionValue: string;
        month: number;
        seasonalityFactor: number;
        trendFactor: number | null;
        sourceBatchId?: string | null;
        updatedAt: string;
      }>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/sales-forecasts/trends${query ? `?${query}` : ''}`);
  },
  rebuildSalesForecastTrends: () =>
    request<{ factorCount: number; sourceMonthCount: number }>('/api/sales-forecasts/trends/rebuild', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getSalesForecastTrendsHorizon: (params?: {
    dimensionType?: 'category' | 'project_group';
    search?: string;
    page?: number;
    pageSize?: number;
    monthCount?: number;
    historyMonthCount?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.dimensionType) qs.set('dimensionType', params.dimensionType);
    if (params?.search) qs.set('search', params.search);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.monthCount) qs.set('monthCount', String(params.monthCount));
    if (params?.historyMonthCount != null) qs.set('historyMonthCount', String(params.historyMonthCount));
    const query = qs.toString();
    type HorizonCell = {
      forecastYear: number;
      month: number;
      monthLabel: string;
      calendarMonth: number;
      seasonalityFactor: number;
      trendFactor: number;
      combinedFactor: number;
      wasClipped: boolean;
    };
    return request<{
      horizon: Array<{
        forecastYear: number;
        month: number;
        monthLabel: string;
        calendarMonth: number;
      }>;
      historyHorizon: Array<{
        forecastYear: number;
        month: number;
        monthLabel: string;
        calendarMonth: number;
      }>;
      items: Array<{
        dimensionType: 'category' | 'project_group';
        dimensionValue: string;
        months: HorizonCell[];
        historyMonths: HorizonCell[];
      }>;
      total: number;
      page: number;
      pageSize: number;
      sourceBatch: {
        id: string;
        batchNo: string;
        monthlyStartMonth: string | null;
        monthlyEndMonth: string | null;
        skuCount: number | null;
        rowCount: number | null;
        createdAt: string;
      } | null;
    }>(`/api/sales-forecasts/trends/horizon${query ? `?${query}` : ''}`);
  },
  getSalesForecastHorizon: (params?: {
    versionId?: string;
    station?: string;
    platform?: string;
    platforms?: string[];
    channelView?: 'merged' | 'by_channel';
    salesRegion?: string;
    salesRegions?: string[];
    splitByRegion?: boolean;
    skuId?: string;
    skuCode?: string;
    category?: string;
    categories?: string[];
    profileSegment?: string;
    pendingCalibration?: boolean;
    page?: number;
    pageSize?: number;
    monthCount?: number;
    historyMonthCount?: number;
    includeCurrentMonthActual?: boolean;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.versionId) qs.set('versionId', params.versionId);
    if (params?.station) qs.set('station', params.station);
    if (params?.platform != null && params.platform !== '') qs.set('platform', params.platform);
    if (params?.channelView) qs.set('channelView', params.channelView);
    if (params?.salesRegion) qs.set('salesRegion', params.salesRegion);
    appendRepeatedQuery(qs, 'salesRegions', params?.salesRegions);
    if (params?.splitByRegion) qs.set('splitByRegion', '1');
    appendRepeatedQuery(qs, 'platforms', params?.platforms);
    if (params?.skuId) qs.set('skuId', params.skuId);
    if (params?.skuCode) qs.set('skuCode', params.skuCode);
    appendRepeatedQuery(qs, 'categories', params?.categories);
    if (!params?.categories?.length && params?.category) qs.set('category', params.category);
    if (params?.profileSegment) qs.set('profileSegment', params.profileSegment);
    if (params?.pendingCalibration) qs.set('pendingCalibration', 'true');
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.monthCount != null) qs.set('monthCount', String(params.monthCount));
    if (params?.historyMonthCount != null) qs.set('historyMonthCount', String(params.historyMonthCount));
    if (params?.includeCurrentMonthActual) qs.set('includeCurrentMonthActual', '1');
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<{
      horizon: Array<{ forecastYear: number; month: number; monthLabel: string }>;
      historyHorizon: Array<{ forecastYear: number; month: number; monthLabel: string }>;
      items: Array<{
        skuId: string;
        skuCode: string;
        skuName: string;
        category: string | null;
        station: string;
        platform: string;
        salesRegion?: string;
        lifecycle: string | null;
        forecastProfileClass?: string | null;
        profileSegment?: string | null;
        historyMonths: Array<{
          forecastYear: number;
          month: number;
          monthLabel: string;
          qtySold: number;
          actualDailyAvg: number;
        }>;
        currentMonthActualDailyAvg: number | null;
        months: Array<{
          id: string;
          forecastYear: number;
          month: number;
          monthLabel: string;
          forecastDailyAvg: number;
          manualDailyAvg: number | null;
          effectiveDailyAvg: number;
          adjustReason: string | null;
          baselineDailyAvg: number | null;
          lifecycle: string | null;
          confidenceLevel: string | null;
          skuTrendFactor: number | null;
          seasonalityFactor: number;
          trendFactor: number;
          categoryCombinedFactor: number;
          categoryTrendWasClipped: boolean;
          categoryTrendMatched: boolean;
          horizonFactors: {
            nearLevel: number;
            structuralLevel: number;
            yoyMonthLevel: number;
            yoyAnchorLevel: number;
            growthFactor: number;
            wNear: number;
            wYoy: number;
            horizonMonthIndex: number;
          } | null;
        }>;
      }>;
      total: number;
      page: number;
      pageSize: number;
      version: {
        id: string;
        versionName: string;
        status: string;
        station: string | null;
      } | null;
      excludeAccessories?: boolean;
      accessoryEmptyReason?: 'excluded_at_generation' | null;
    }>(`/api/sales-forecasts/horizon${query ? `?${query}` : ''}`);
  },
  exportSalesForecastHorizon: async (params: {
    versionId: string;
    mode: 'wide' | 'detail' | 'calibration';
    station?: string;
    platform?: string;
    platforms?: string[];
    channelView?: 'merged' | 'by_channel';
    salesRegion?: string;
    salesRegions?: string[];
    splitByRegion?: boolean;
    skuCode?: string;
    category?: string;
    categories?: string[];
    profileSegment?: string;
    pendingCalibration?: boolean;
    monthCount?: number;
    historyMonthCount?: number;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    qs.set('versionId', params.versionId);
    qs.set('mode', params.mode);
    if (params.station) qs.set('station', params.station);
    if (params.platform != null && params.platform !== '') qs.set('platform', params.platform);
    if (params.channelView) qs.set('channelView', params.channelView);
    if (params.salesRegion) qs.set('salesRegion', params.salesRegion);
    appendRepeatedQuery(qs, 'salesRegions', params.salesRegions);
    if (params.splitByRegion) qs.set('splitByRegion', '1');
    appendRepeatedQuery(qs, 'platforms', params.platforms);
    if (params.skuCode) qs.set('skuCode', params.skuCode);
    appendRepeatedQuery(qs, 'categories', params.categories);
    if (!params.categories?.length && params.category) qs.set('category', params.category);
    if (params.profileSegment) qs.set('profileSegment', params.profileSegment);
    if (params.pendingCalibration) qs.set('pendingCalibration', 'true');
    if (params.monthCount != null) qs.set('monthCount', String(params.monthCount));
    if (params.historyMonthCount != null) qs.set('historyMonthCount', String(params.historyMonthCount));
    appendProductScopeQuery(qs, params.productScope);
    const res = await apiFetch(apiUrl(`/api/sales-forecasts/horizon/export?${qs}`));
    return handleExportResponse(
      res,
      params.mode === 'detail'
        ? 'forecast-horizon-detail.csv'
        : params.mode === 'calibration'
          ? 'forecast-calibration-import.csv'
          : 'forecast-horizon-wide.csv',
    );
  },
  previewForecastCalibrationImport: async (versionId: string, input: { csv?: string; file?: File }) => {
    let res: Response;
    if (input.file) {
      const form = new FormData();
      form.append('file', input.file);
      res = await apiFetch(apiUrl(`/api/sales-forecast-versions/${versionId}/calibration-import/preview`), {
        method: 'POST',
        body: form,
      });
    } else {
      res = await apiFetch(apiUrl(`/api/sales-forecast-versions/${versionId}/calibration-import/preview`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: input.csv ?? '' }),
      });
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.message ?? '预览失败');
    return payload as ForecastCalibrationImportResult;
  },
  listDownloadJobs: (params?: { page?: number; pageSize?: number; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.status) qs.set('status', params.status);
    const query = qs.toString();
    return request<PaginatedResult<DownloadJob> & { retentionDays?: number }>(
      `/api/downloads${query ? `?${query}` : ''}`,
    );
  },
  getDownloadJob: (id: string) => request<DownloadJob>(`/api/downloads/${id}`),
  downloadJobFile: async (id: string) => {
    const res = await apiFetch(apiUrl(`/api/downloads/${id}/file`));
    await downloadAttachment(res, 'download.bin');
  },
  retryDownloadJob: (id: string) =>
    request<{ jobId: string; message: string; downloadCenterPath: string }>(
      `/api/downloads/${id}/retry`,
      { method: 'POST' },
    ),
  cancelDownloadJob: (id: string) =>
    request<DownloadJob>(`/api/downloads/${id}/cancel`, { method: 'POST' }),
  deleteDownloadJob: (id: string) =>
    request<{ ok: boolean }>(`/api/downloads/${id}`, { method: 'DELETE' }),
  commitForecastCalibrationImport: async (versionId: string, input: { csv?: string; file?: File }) => {
    let res: Response;
    if (input.file) {
      const form = new FormData();
      form.append('file', input.file);
      res = await apiFetch(apiUrl(`/api/sales-forecast-versions/${versionId}/calibration-import/commit`), {
        method: 'POST',
        body: form,
      });
    } else {
      res = await apiFetch(apiUrl(`/api/sales-forecast-versions/${versionId}/calibration-import/commit`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: input.csv ?? '' }),
      });
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.message ?? '导入失败');
    return payload as ForecastCalibrationImportResult & { applied?: number };
  },
  previewForecastCalibrationClear: (versionId: string) =>
    request<ForecastCalibrationClearResult>(
      `/api/sales-forecast-versions/${versionId}/calibration-clear/preview`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  commitForecastCalibrationClear: (versionId: string) =>
    request<ForecastCalibrationClearResult>(
      `/api/sales-forecast-versions/${versionId}/calibration-clear/commit`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  resetAllSalesForecastData: () =>
    request<{
      deleted: {
        forecastMonthly: number;
        forecastAccuracy: number;
        reviewItems: number;
        seasonality: number;
        sourceBatches: number;
        versions: number;
      };
    }>('/api/sales-forecasts/reset-all', {
      method: 'POST',
      body: JSON.stringify({ confirmAll: true }),
    }),
  getSalesForecastVersions: (params?: {
    status?: 'draft' | 'published' | 'archived';
    includeStats?: boolean;
    /** 列表页仅需 SKU/行数/月数，跳过复核与准确率聚合 */
    statsScope?: 'list' | 'full';
    page?: number;
    pageSize?: number;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.includeStats) qs.set('includeStats', '1');
    if (params?.includeStats && params.statsScope) qs.set('statsScope', params.statsScope);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q) qs.set('q', params.q);
    const query = qs.toString();
    if (params?.includeStats) {
      return request<PaginatedResult<ForecastVersionListItem>>(
        `/api/sales-forecast-versions${query ? `?${query}` : ''}`,
      );
    }
    return request<PaginatedResult<ForecastVersionBasic>>(
      `/api/sales-forecast-versions${query ? `?${query}` : ''}`,
    );
  },
  getSalesForecastVersion: (id: string) =>
    request<ForecastVersionListItem>(`/api/sales-forecast-versions/${id}`),
  getSalesForecastVersionQtyTotals: (id: string) =>
    request<ForecastQtyTotalsResult>(`/api/sales-forecast-versions/${id}/qty-totals`),
  deleteSalesForecastVersion: (id: string) =>
    request<{
      id: string;
      versionNo: string;
      deleted: {
        forecastMonthly: number;
        forecastAccuracy: number;
        reviewItems: number;
      };
    }>(`/api/sales-forecast-versions/${id}`, { method: 'DELETE' }),
  createSalesForecastVersion: (body?: { versionName?: string; station?: string }) =>
    request<{
      id: string;
      versionNo: string;
      versionName: string;
      status: string;
    }>('/api/sales-forecast-versions', { method: 'POST', body: JSON.stringify(body ?? {}) }),
  validateSalesForecastVersion: (id: string) =>
    request<{
      issues: Array<{
        level: 'error' | 'warning' | 'info';
        code: string;
        message: string;
        skuCode?: string;
        forecastMonth?: string;
      }>;
      canPublish: boolean;
      rowCount: number;
    }>(`/api/sales-forecast-versions/${id}/validate`),
  publishSalesForecastVersion: async (id: string, body?: { guardOverrideReason?: string }) => {
    const url = apiUrl(`/api/sales-forecast-versions/${id}/publish`);
    let res: Response;
    try {
      res = await apiFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
    } catch (err) {
      const hint =
        typeof window !== 'undefined' && window.location.hostname === 'localhost'
          ? '（Windows Docker 请改用 http://127.0.0.1:8081 访问，localhost 可能走 IPv6 导致请求失败）'
          : '';
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`${msg}${hint}`);
    }
    if (!res.ok) {
      const text = await res.text();
      type PublishError = {
        message?: string;
        issues?: Array<{ level: string; code: string; message: string }>;
      };
      let payload: PublishError = {};
      try {
        payload = JSON.parse(text) as PublishError;
      } catch {
        if (text) throw new Error(text.slice(0, 200));
      }
      const blocking = payload.issues?.filter((issue) => issue.level === 'error') ?? [];
      if (blocking.length > 0) {
        throw new Error(blocking.map((issue) => `${issue.code}: ${issue.message}`).join('\n'));
      }
      const message = payload.message ?? res.statusText;
      throw new Error(message ? `HTTP ${res.status}: ${message}` : `HTTP ${res.status}`);
    }
    return res.json() as Promise<{ version: unknown; issues: unknown[] }>;
  },
  mergeSalesForecastVersionToPublished: (id: string, body?: { guardOverrideReason?: string }) =>
    request<{
      mode: 'merged' | 'published';
      draftVersionId: string;
      targetVersionId: string;
      targetVersion: {
        id: string;
        versionNo: string;
        versionName: string;
        status: string;
        startMonth?: string | null;
      };
      mergedSkuCount: number;
      mergedForecastRows: number;
      mergedReviewItems: number;
    }>(`/api/sales-forecast-versions/${id}/merge-to-published`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  getSalesForecastReviewSummary: (id: string) =>
    request<{ summary: string; issues: unknown[] }>(
      `/api/sales-forecast-versions/${id}/review-summary`,
    ),
  getSalesForecastImpactPreview: (id: string) =>
    request<{
      versionId: string;
      versionName: string;
      station: string | null;
      skuCount: number;
      forecastRowCount: number;
      lowConfidenceCount: number;
      redSkuCount: number;
      yellowSkuCount: number;
      summary: string;
    }>(`/api/sales-forecast-versions/${id}/impact-preview`),
  getSalesForecasts: (params?: {
    skuCode?: string;
    station?: string;
    salesRegion?: string;
    platform?: string;
    versionId?: string;
    forecastMonth?: string;
    year?: number;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.skuCode) qs.set('skuCode', params.skuCode);
    if (params?.station) qs.set('station', params.station);
    if (params?.salesRegion) qs.set('salesRegion', params.salesRegion);
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.versionId) qs.set('versionId', params.versionId);
    if (params?.forecastMonth) qs.set('forecastMonth', params.forecastMonth);
    if (params?.year) qs.set('year', String(params.year));
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return request<{
      items: Array<{
        id: string;
        skuCode: string;
        skuName: string;
        station: string;
        salesRegion?: string;
        platform: string;
        forecastMonth: string;
        forecastYear: number;
        month: number;
        forecastDailyAvg: number;
        baselineDailyAvg?: number | null;
        manualDailyAvg?: number | null;
        adjustReason?: string | null;
        confidenceLevel?: string | null;
        ownerName?: string | null;
        versionId?: string | null;
      }>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/sales-forecasts${query ? `?${query}` : ''}`);
  },
  getSalesForecastRollup: (params: {
    versionId: string;
    rollupView?:
      | 'region_platform'
      | 'region_all_platforms'
      | 'all_regions_platform'
      | 'all_regions_all_platforms';
    skuCode?: string;
  }) => {
    const qs = new URLSearchParams();
    qs.set('versionId', params.versionId);
    if (params.rollupView) qs.set('rollupView', params.rollupView);
    if (params.skuCode) qs.set('skuCode', params.skuCode);
    return request<{
      view: string;
      legacy: boolean;
      items: Array<{
        skuId: string;
        salesRegion: string;
        platform: string;
        forecastYear: number;
        month: number;
        effectiveDailyAvg: number;
      }>;
    }>(`/api/sales-forecasts/rollup?${qs.toString()}`);
  },
  updateSalesForecast: (
    id: string,
    body: {
      forecastDailyAvg?: number;
      baselineDailyAvg?: number;
      manualDailyAvg?: number | null;
      clearManual?: boolean;
      lifecycle?: string;
      ownerName?: string;
      platform?: string;
      adjustReason?: string | null;
      confidenceLevel?: 'high' | 'medium' | 'low';
    },
  ) =>
    request<{
      id: string;
      skuCode: string;
      skuName: string;
      station: string;
      platform: string;
      forecastMonth: string;
      forecastYear: number;
      month: number;
      forecastDailyAvg: number;
      manualDailyAvg?: number | null;
      effectiveDailyAvg: number;
      baselineDailyAvg?: number | null;
      adjustReason?: string | null;
      confidenceLevel?: string | null;
      lifecycle?: string | null;
      ownerName?: string | null;
      versionId?: string | null;
    }>(`/api/sales-forecasts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  getSalesForecastAccuracyDiagnostics: (params?: {
    versionId?: string;
    versionName?: string;
    station?: string;
    platform?: string;
    startMonth?: string;
    endMonth?: string;
    asOf?: string;
    limitTopErrors?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.versionId) qs.set('versionId', params.versionId);
    if (params?.versionName) qs.set('versionName', params.versionName);
    if (params?.station) qs.set('station', params.station);
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.startMonth) qs.set('startMonth', params.startMonth);
    if (params?.endMonth) qs.set('endMonth', params.endMonth);
    if (params?.asOf) qs.set('asOf', params.asOf);
    if (params?.limitTopErrors != null) qs.set('limitTopErrors', String(params.limitTopErrors));
    const query = qs.toString();
    return request<ForecastAccuracyDiagnostics>(
      `/api/sales-forecasts/accuracy/diagnostics${query ? `?${query}` : ''}`,
    );
  },
  createSalesForecastAccuracyReviewQueue: (body: {
    sourceVersionId?: string;
    sourceVersionName?: string;
    targetVersionId: string;
    station?: string;
    platform?: string;
    startMonth?: string;
    endMonth?: string;
    limit?: number;
    minWmape?: number;
  }) =>
    request<ForecastAccuracyReviewQueueResult>('/api/sales-forecasts/accuracy/review-queue', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getSalesForecastAccuracy: (params?: {
    year?: number;
    month?: number;
    station?: string;
    platform?: string;
    versionId?: string;
    page?: number;
    pageSize?: number;
    rowKind?: 'predicted' | 'miss';
  }) => {
    const qs = new URLSearchParams();
    if (params?.year) qs.set('year', String(params.year));
    if (params?.month) qs.set('month', String(params.month));
    if (params?.station) qs.set('station', params.station);
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.versionId) qs.set('versionId', params.versionId);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.rowKind === 'miss') qs.set('rowKind', 'miss');
    const query = qs.toString();
    return request<{
      items: Array<{
        id: string;
        skuCode: string;
        projectGroup: string | null;
        station: string;
        platform: string;
        forecastMonth: string;
        forecastDailyAvg: number;
        actualDailyAvg: number;
        biasRate: number | null;
        biasVsActual: number | null;
        mape: number | null;
        profileSegment: string | null;
        profileSegmentLabel: string | null;
        isZeroForecastMiss?: boolean;
        missReason?: string | null;
      }>;
      summary: string;
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/sales-forecasts/accuracy${query ? `?${query}` : ''}`);
  },
  exportSalesForecastAccuracy: async (params?: {
    versionId?: string;
    year?: number;
    month?: number;
    station?: string;
    platform?: string;
    groupBy?: 'sku' | 'month';
    rowKind?: 'predicted' | 'miss';
  }) => {
    const qs = new URLSearchParams();
    if (params?.versionId) qs.set('versionId', params.versionId);
    if (params?.year) qs.set('year', String(params.year));
    if (params?.month) qs.set('month', String(params.month));
    if (params?.station) qs.set('station', params.station);
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.groupBy === 'sku') qs.set('groupBy', 'sku');
    if (params?.rowKind === 'miss') qs.set('rowKind', 'miss');
    const query = qs.toString();
    const res = await apiFetch(apiUrl(`/api/sales-forecasts/accuracy/export${query ? `?${query}` : ''}`));
    const fallback =
      params?.groupBy === 'sku'
        ? params?.rowKind === 'miss'
          ? 'forecast-accuracy-miss-sku-summary.csv'
          : 'forecast-accuracy-sku-summary.csv'
        : params?.rowKind === 'miss'
          ? 'forecast-accuracy-miss.csv'
          : 'forecast-accuracy.csv';
    return handleExportResponse(res, fallback);
  },
  getSalesForecastAccuracySummary: (params?: {
    versionId?: string;
    year?: number;
    month?: number;
    station?: string;
    platform?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.versionId) qs.set('versionId', params.versionId);
    if (params?.year) qs.set('year', String(params.year));
    if (params?.month) qs.set('month', String(params.month));
    if (params?.station) qs.set('station', params.station);
    if (params?.platform) qs.set('platform', params.platform);
    const query = qs.toString();
    return request<{
      global: {
        tier: string;
        skuCount: number;
        comparableRows: number;
        wmape: number | null;
        weightedBias: number | null;
        highMapePct: number;
      };
      byTier: Array<{
        tier: string;
        skuCount: number;
        comparableRows: number;
        wmape: number | null;
        weightedBias: number | null;
        highMapePct: number;
      }>;
      byCategory: Array<{
        category: string;
        skuCount: number;
        comparableRows: number;
        wmape: number | null;
        weightedBias: number | null;
        highMapePct: number;
      }>;
      byHorizonBand?: Array<{
        band: string;
        label: string;
        skuCount: number;
        comparableRows: number;
        wmape: number | null;
        weightedBias: number | null;
        ghostRowCount: number;
      }>;
      byProfileClass?: Array<{
        profileClass: string;
        skuCount: number;
        comparableRows: number;
        wmape: number | null;
        weightedBias: number | null;
      }>;
      bySegment?: Array<{
        segment: string;
        segmentLabel: string;
        parentClass: string;
        measurable: boolean;
        bands: Record<
          string,
          {
            skuCount: number;
            comparableRows: number;
            wmape: number | null;
            weightedBias: number | null;
            kpiTarget: number | null;
            kpiStatus: string;
            ghostRowCount: number;
          }
        >;
      }>;
      matrix?: {
        cells: Array<{
          segment: string;
          segmentLabel: string;
          band: HorizonBand;
          bandLabel: string;
          skuCount: number;
          comparableRows: number;
          wmape: number | null;
          weightedBias: number | null;
          kpiTarget: number | null;
          kpiTargetLabel: string;
          kpiStatus: 'pass' | 'warn' | 'fail' | 'na' | 'display_only';
          ghostRowCount: number;
          intervalCoverage: number | null;
        }>;
      };
    }>(`/api/sales-forecasts/accuracy/summary${query ? `?${query}` : ''}`);
  },
  aggregateSalesHistoryMonthly: (body?: { lookbackMonths?: number }) =>
    request<{
      aggregate: { upsertedRows: number; lookbackMonths: number; cutoffDate: string };
      coverage: {
        rowCount: number;
        skuCount: number;
        startMonth: string | null;
        endMonth: string | null;
      };
    }>('/api/sales-forecasts/monthly-sales/aggregate', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  backtestSalesForecastAccuracy: async (body?: {
    monthCount?: number;
    versionId?: string;
    createReviewItems?: boolean;
  }) => {
    type BacktestResult = {
      monthCount: number;
      monthResults: Array<{
        year: number;
        month: number;
        upserted: number;
        highMapeCount: number;
        skipped?: boolean;
      }>;
      totalUpserted: number;
      totalHighMapeCount: number;
      summary: string;
    };

    const started = await request<{
      async: true;
      taskRunId: string;
      status: 'running';
    }>('/api/sales-forecasts/accuracy/backtest', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });

    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    for (let attempt = 0; attempt < 600; attempt++) {
      await sleep(attempt < 5 ? 2000 : 5000);
      const task = await request<{
        taskRunId: string;
        status: 'running' | 'success' | 'failed';
        errorMessage: string | null;
        result: BacktestResult | null;
      }>(`/api/sales-forecasts/accuracy/backtest/tasks/${encodeURIComponent(started.taskRunId)}`);

      if (task.status === 'running') continue;
      if (task.status === 'failed') {
        throw new Error(task.errorMessage ?? '准确率回测失败');
      }
      if (task.result) return task.result;
      throw new Error('回测任务已完成但未返回结果');
    }

    throw new Error('准确率回测超时，请稍后在系统任务中查看是否已完成');
  },
  getSalesForecastAccuracyBacktestTask: (taskRunId: string) =>
    request<{
      taskRunId: string;
      status: 'running' | 'success' | 'failed';
      startedAt: string;
      finishedAt: string | null;
      errorMessage: string | null;
      result: {
        monthCount: number;
        monthResults: Array<{
          year: number;
          month: number;
          upserted: number;
          highMapeCount: number;
          skipped?: boolean;
        }>;
        totalUpserted: number;
        totalHighMapeCount: number;
        summary: string;
      } | null;
    }>(`/api/sales-forecasts/accuracy/backtest/tasks/${encodeURIComponent(taskRunId)}`),
  walkForwardSalesForecastAccuracy: (body?: {
    asOf?: string;
    monthCount?: number;
    station?: string;
    platform?: string;
    skuCode?: string;
    versionName?: string;
    createReviewItems?: boolean;
    exportCsvPath?: string;
    tierFilter?: 'core' | 'mid' | 'tail' | 'all';
  }) =>
    request<{
      asOf: string;
      monthCount: number;
      version: { id: string; versionName: string; status: string };
      forecastRows: number;
      reviewRows: number;
      eligibilityStats?: {
        eligible: number;
        skipped: number;
        byTier: { core: number; mid: number; tail: number };
      };
      targetMonthLabels: string[];
      monthResults: Array<{
        year: number;
        month: number;
        monthLabel: string;
        upserted: number;
        highMapeCount: number;
        skipped?: boolean;
        avgMape: number | null;
        avgBiasRate: number | null;
        comparableRows: number;
      }>;
      totalUpserted: number;
      totalHighMapeCount: number;
      csvPath: string;
      csvRows: number;
      tierSummary?: {
        global: {
          tier: string;
          skuCount: number;
          comparableRows: number;
          wmape: number | null;
          weightedBias: number | null;
          highMapePct: number;
        };
        byTier: Array<{
          tier: string;
          skuCount: number;
          comparableRows: number;
          wmape: number | null;
          weightedBias: number | null;
          highMapePct: number;
        }>;
        byCategory: Array<{
          category: string;
          skuCount: number;
          comparableRows: number;
          wmape: number | null;
          weightedBias: number | null;
          highMapePct: number;
        }>;
      };
      segmentSummary?: {
        global: {
          tier: string;
          skuCount: number;
          comparableRows: number;
          wmape: number | null;
          weightedBias: number | null;
          highMapePct: number;
        };
        byTier: Array<{
          tier: string;
          skuCount: number;
          comparableRows: number;
          wmape: number | null;
          weightedBias: number | null;
          highMapePct: number;
        }>;
        matrix?: {
          cells: Array<{
            segment: string;
            segmentLabel: string;
            band: HorizonBand;
            bandLabel: string;
            skuCount: number;
            comparableRows: number;
            wmape: number | null;
            weightedBias: number | null;
            kpiTarget: number | null;
            kpiTargetLabel: string;
            kpiStatus: 'pass' | 'warn' | 'fail' | 'na' | 'display_only';
            ghostRowCount: number;
            intervalCoverage: number | null;
          }>;
        };
      };
      accuracyList?: {
        items: Array<{
          id: string;
          skuCode: string;
          projectGroup: string | null;
          station: string;
          platform: string;
          forecastMonth: string;
          forecastDailyAvg: number;
          actualDailyAvg: number;
          biasRate: number | null;
          biasVsActual: number | null;
          mape: number | null;
          profileSegment: string | null;
          profileSegmentLabel: string | null;
          isZeroForecastMiss?: boolean;
          missReason?: string | null;
        }>;
        total: number;
        page: number;
        pageSize: number;
      };
      monthTierSummary?: Array<{
        forecastYear: number;
        month: number;
        monthLabel: string;
        profileSegment: string;
        profileSegmentLabel: string;
        comparableRows: number;
        mape: number | null;
        wmape: number | null;
      }>;
      summary: string;
    }>('/api/sales-forecasts/accuracy/walkforward', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  listDemandPlanVersions: (params?: {
    page?: number;
    pageSize?: number;
    q?: string;
    status?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.q) qs.set('q', params.q);
    if (params?.status) qs.set('status', params.status);
    const query = qs.toString();
    return request<PaginatedResult<DemandPlanVersionListItem>>(
      `/api/demand-plans${query ? `?${query}` : ''}`,
    );
  },
  listDemandPlanProjectGroups: () =>
    request<{ items: string[]; horizonWeeks: number }>('/api/demand-plans/project-groups'),
  resolveDemandPlanSkuForecastVersion: (skuId: string) =>
    request<{ versionId: string | null }>(
      `/api/demand-plans/forecast-version-for-sku?skuId=${encodeURIComponent(skuId)}`,
    ),
  getDemandPlanSkuDetail: (
    versionId: string,
    skuId: string,
    opts?: { platform?: string; station?: string },
  ) => {
    const qs = new URLSearchParams({ skuId });
    if (opts?.platform?.trim()) qs.set('platform', opts.platform.trim());
    if (opts?.station?.trim()) qs.set('station', opts.station.trim());
    return request<DemandPlanSkuDetail>(`/api/demand-plans/${versionId}/sku-detail?${qs}`);
  },
  getDemandPlan: (
    id: string,
    params?: {
      view?: DemandPlanDetailView;
      page?: number;
      pageSize?: number;
      skuCode?: string;
      channelView?: 'merged' | 'by_channel';
      platforms?: string[];
      profileSegment?: string;
      pendingCalibration?: boolean;
      categories?: string[];
      productScope?: ProductScope;
    },
  ) => {
    const search = new URLSearchParams();
    if (params?.view) search.set('view', params.view);
    if (params?.page != null) search.set('page', String(params.page));
    if (params?.pageSize != null) search.set('pageSize', String(params.pageSize));
    if (params?.skuCode) search.set('skuCode', params.skuCode);
    if (params?.channelView) search.set('channelView', params.channelView);
    appendRepeatedQuery(search, 'platforms', params?.platforms);
    if (params?.profileSegment) search.set('profileSegment', params.profileSegment);
    if (params?.pendingCalibration) search.set('pendingCalibration', 'true');
    appendRepeatedQuery(search, 'categories', params?.categories);
    appendProductScopeQuery(search, params?.productScope);
    const query = search.toString();
    return request<DemandPlanDetail>(`/api/demand-plans/${id}${query ? `?${query}` : ''}`);
  },
  exportDemandPlanHorizon: async (params: {
    versionId: string;
    mode: 'wide' | 'detail' | 'calibration';
    skuCode?: string;
    channelView?: 'merged' | 'by_channel';
    platforms?: string[];
    profileSegment?: string;
    pendingCalibration?: boolean;
    categories?: string[];
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    qs.set('versionId', params.versionId);
    qs.set('mode', params.mode);
    if (params.skuCode) qs.set('skuCode', params.skuCode);
    if (params.channelView) qs.set('channelView', params.channelView);
    appendRepeatedQuery(qs, 'platforms', params.platforms);
    if (params.profileSegment) qs.set('profileSegment', params.profileSegment);
    if (params.pendingCalibration) qs.set('pendingCalibration', 'true');
    appendRepeatedQuery(qs, 'categories', params.categories);
    appendProductScopeQuery(qs, params.productScope);
    const res = await apiFetch(apiUrl(`/api/demand-plans/horizon/export?${qs}`));
    return handleExportResponse(
      res,
      params.mode === 'detail'
        ? 'demand-plan-horizon-detail.csv'
        : params.mode === 'calibration'
          ? 'demand-plan-calibration-import.csv'
          : 'demand-plan-horizon-wide.csv',
    );
  },
  exportDemandPlanAccuracy: async (params: {
    versionId: string;
    skuCode?: string;
    channelView?: 'merged' | 'by_channel';
    platforms?: string[];
    profileSegment?: string;
    pendingCalibration?: boolean;
    categories?: string[];
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params.skuCode) qs.set('skuCode', params.skuCode);
    if (params.channelView) qs.set('channelView', params.channelView);
    appendRepeatedQuery(qs, 'platforms', params.platforms);
    if (params.profileSegment) qs.set('profileSegment', params.profileSegment);
    if (params.pendingCalibration) qs.set('pendingCalibration', 'true');
    appendRepeatedQuery(qs, 'categories', params.categories);
    appendProductScopeQuery(qs, params.productScope);
    const query = qs.toString();
    const res = await apiFetch(
      apiUrl(`/api/demand-plans/${params.versionId}/accuracy/export${query ? `?${query}` : ''}`),
    );
    return handleExportResponse(res, 'demand-plan-accuracy.csv');
  },
  getDemandPlanAccuracySummary: (
    versionId: string,
    params?: {
      page?: number;
      pageSize?: number;
      skuCode?: string;
      profileSegment?: string;
      categories?: string[];
      productScope?: ProductScope;
    },
  ) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.skuCode) qs.set('skuCode', params.skuCode);
    if (params?.profileSegment) qs.set('profileSegment', params.profileSegment);
    appendRepeatedQuery(qs, 'categories', params?.categories);
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<{
      items: Array<{
        skuId: string;
        skuCode: string;
        comparedWeeks: number;
        mae: number | null;
        wmape: number | null;
        absErrorSum: number;
        actualSum: number;
      }>;
      total: number;
      page: number;
      pageSize: number;
      totals: { skuCount: number; comparedWeekCount: number };
    }>(`/api/demand-plans/${versionId}/accuracy/summary${query ? `?${query}` : ''}`);
  },
  getDemandPlanReviewSummary: (versionId: string) =>
    request<{
      skuTotal: number;
      rowTotal: number;
      calibratedCellCount: number;
      pendingT99SkuCount: number;
      skuWithoutChampionCount: number;
      skippedByReason: Record<string, number>;
      championForecastVersionId: string | null;
      startWeek: string | null;
    }>(`/api/demand-plans/${versionId}/review-summary`),
  previewDemandPlanCalibrationImport: async (versionId: string, input: { csv?: string; file?: File }) => {
    let res: Response;
    if (input.file) {
      const form = new FormData();
      form.append('file', input.file);
      res = await apiFetch(apiUrl(`/api/demand-plans/${versionId}/calibration-import/preview`), {
        method: 'POST',
        body: form,
      });
    } else {
      res = await apiFetch(apiUrl(`/api/demand-plans/${versionId}/calibration-import/preview`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: input.csv ?? '' }),
      });
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.message ?? '预览失败');
    return payload as ForecastCalibrationImportResult;
  },
  commitDemandPlanCalibrationImport: async (versionId: string, input: { csv?: string; file?: File }) => {
    let res: Response;
    if (input.file) {
      const form = new FormData();
      form.append('file', input.file);
      res = await apiFetch(apiUrl(`/api/demand-plans/${versionId}/calibration-import/commit`), {
        method: 'POST',
        body: form,
      });
    } else {
      res = await apiFetch(apiUrl(`/api/demand-plans/${versionId}/calibration-import/commit`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: input.csv ?? '' }),
      });
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.message ?? '导入失败');
    return payload as ForecastCalibrationImportResult & { applied?: number };
  },
  previewDemandPlanCalibrationClear: (versionId: string) =>
    request<DemandPlanCalibrationClearResult>(
      `/api/demand-plans/${versionId}/calibration-clear/preview`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  commitDemandPlanCalibrationClear: (versionId: string) =>
    request<DemandPlanCalibrationClearResult>(
      `/api/demand-plans/${versionId}/calibration-clear/commit`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  generateDemandPlan: (body?: {
    projectGroup?: string;
    versionName?: string;
    startWeek?: string;
  }) =>
    request<{
      version: DemandPlanVersionListItem;
      skipped: Array<{ skuId: string; skuCode: string; reason: string }>;
    }>('/api/demand-plans/generate', { method: 'POST', body: JSON.stringify(body) }),
  publishDemandPlan: (id: string, body?: { adopt?: boolean }) =>
    request<{ version: DemandPlanVersionListItem; adoption: DemandPlanAdoption | null }>(
      `/api/demand-plans/${id}/publish`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    ),
  adoptDemandPlan: (id: string) =>
    request<DemandPlanAdoption>(`/api/demand-plans/${id}/adopt`, { method: 'POST' }),
  adoptForecast: (body: { projectGroup: string; warehouseCode?: string }) =>
    request<DemandPlanAdoption>('/api/demand-plans/adopt-forecast', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  archiveDemandPlan: (id: string) =>
    request<DemandPlanVersionListItem>(`/api/demand-plans/${id}/archive`, { method: 'POST' }),
  updateDemandPlanWeek: (
    versionId: string,
    weekId: string,
    body: { manualDailyAvg: number | null; adjustReason: string },
  ) =>
    request(`/api/demand-plans/${versionId}/weeks/${weekId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  updateDemandPlanMonth: (
    versionId: string,
    monthId: string,
    body: { manualDailyAvg: number | null; adjustReason: string },
  ) =>
    request(`/api/demand-plans/${versionId}/months/${monthId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  listQcReinspection: (params?: { page?: number; pageSize?: number; keyword?: string }) => {
    const search = new URLSearchParams();
    if (params?.page) search.set('page', String(params.page));
    if (params?.pageSize) search.set('pageSize', String(params.pageSize));
    if (params?.keyword) search.set('keyword', params.keyword);
    const query = search.toString();
    return request<{
      items: QcReinspectionListItem[];
      total: number;
      page: number;
      pageSize: number;
      lastInsertedAt: string | null;
    }>(`/api/quality/reinspection${query ? `?${query}` : ''}`);
  },
  syncQcReinspection: () =>
    request<{
      sourceCount: number;
      matched: number;
      created: number;
      refreshed: number;
      whitelistSize: number;
    }>('/api/quality/reinspection/sync', { method: 'POST' }),
  getRegionMappingMeta: () =>
    request<{ regions: RegionCodeOption[] }>('/api/region-mapping/meta'),
  getStationRegionMaps: () =>
    request<{ items: StationRegionMapItem[]; unmappedStations: string[] }>(
      '/api/region-mapping/stations',
    ),
  upsertStationRegionMap: (body: { station: string; salesRegion: string }) =>
    request<{ item: StationRegionMapItem }>('/api/region-mapping/stations', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteStationRegionMap: (station: string) =>
    request<{ ok: boolean }>(`/api/region-mapping/stations/${encodeURIComponent(station)}`, {
      method: 'DELETE',
    }),
  importStationRegionMapsCsv: (csvText: string) =>
    request<{ imported: number }>('/api/region-mapping/stations/import', {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
      body: csvText,
    }),
  getWarehouseRegionMaps: () =>
    request<{ items: WarehouseRegionMapItem[]; unmappedWarehouses: string[] }>(
      '/api/region-mapping/warehouses',
    ),
  upsertWarehouseRegionMap: (body: { warehouseCode: string; fulfillmentRegion: string }) =>
    request<{ item: WarehouseRegionMapItem }>('/api/region-mapping/warehouses', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteWarehouseRegionMap: (warehouseCode: string) =>
    request<{ ok: boolean }>(
      `/api/region-mapping/warehouses/${encodeURIComponent(warehouseCode)}`,
      { method: 'DELETE' },
    ),
  importWarehouseRegionMapsCsv: (csvText: string) =>
    request<{ imported: number }>('/api/region-mapping/warehouses/import', {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
      body: csvText,
    }),
  getRuleModules: () => request<{ items: RuleModuleView[] }>('/api/rules'),
  getRuleParamSets: (module: string) =>
    request<{ items: RuleParamSetView[] }>(`/api/rules/${module}/param-sets`),
  createRuleParamSet: (
    module: string,
    data: { scopeType: string; scopeValue?: string; params: Record<string, unknown>; note: string },
  ) =>
    request<RuleParamSetView>(`/api/rules/${module}/param-sets`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateRuleParamSet: (module: string, id: string, data: { params?: Record<string, unknown>; note?: string }) =>
    request<RuleParamSetView>(`/api/rules/${module}/param-sets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  simulateRuleParamSet: (module: string, id: string, data: { skuCodes?: string[]; projectGroup?: string }) =>
    request<{ rows: RuleSimulationRow[]; changed: number; total: number; skuCount: number; maxSkus: number }>(
      `/api/rules/${module}/param-sets/${id}/simulate`,
      { method: 'POST', body: JSON.stringify(data) },
    ),
  ruleParamSetAction: (
    module: string,
    id: string,
    action: 'submit' | 'approve' | 'reject' | 'restore',
    data?: { reviewNote?: string },
  ) =>
    request<RuleParamSetView>(`/api/rules/${module}/param-sets/${id}/${action}`, {
      method: 'POST',
      body: JSON.stringify(data ?? {}),
    }),
  // -- 存销分析 Cube -------------------------------------------------------
  getInventorySalesAnalyticsStatus: () =>
    request<InventorySalesAnalyticsStatus>('/api/inventory-sales-analytics/status'),
  getInventorySalesAnalyticsOverview: (params?: {
    q?: string;
    warehouseCodes?: string[];
    categories?: string[];
    lifecycles?: string[];
    primaryRisk?: string;
    salesCountry?: string;
    coverBand?: string;
    /** true=包含无库存且无近30d销量行；默认不传即隐藏 */
    includeIdle?: boolean;
    productScope?: ProductScope;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    appendRepeatedQuery(qs, 'warehouseCodes', params?.warehouseCodes);
    appendRepeatedQuery(qs, 'categories', params?.categories);
    appendRepeatedQuery(qs, 'lifecycles', params?.lifecycles);
    if (params?.primaryRisk) qs.set('primaryRisk', params.primaryRisk);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.coverBand) qs.set('coverBand', params.coverBand);
    if (params?.includeIdle) qs.set('includeIdle', '1');
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<InventorySalesAnalyticsOverview>(
      `/api/inventory-sales-analytics/overview${query ? `?${query}` : ''}`,
    );
  },
  getInventorySalesAnalyticsRows: (params?: {
    q?: string;
    warehouseCodes?: string[];
    categories?: string[];
    lifecycles?: string[];
    primaryRisk?: string;
    salesCountry?: string;
    coverBand?: string;
    includeIdle?: boolean;
    productScope?: ProductScope;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    appendRepeatedQuery(qs, 'warehouseCodes', params?.warehouseCodes);
    appendRepeatedQuery(qs, 'categories', params?.categories);
    appendRepeatedQuery(qs, 'lifecycles', params?.lifecycles);
    if (params?.primaryRisk) qs.set('primaryRisk', params.primaryRisk);
    if (params?.salesCountry) qs.set('salesCountry', params.salesCountry);
    if (params?.coverBand) qs.set('coverBand', params.coverBand);
    if (params?.includeIdle) qs.set('includeIdle', '1');
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    appendProductScopeQuery(qs, params?.productScope);
    const query = qs.toString();
    return request<InventorySalesAnalyticsRowsResponse>(
      `/api/inventory-sales-analytics/rows${query ? `?${query}` : ''}`,
    );
  },
  getInventorySalesAnalyticsSku: (skuId: string) =>
    request<InventorySalesAnalyticsSkuDetail>(
      `/api/inventory-sales-analytics/sku/${skuId}`,
    ),
  rebuildInventorySalesAnalytics: () =>
    request<{ runId: string; status: string; rowCount?: number; message?: string }>(
      '/api/inventory-sales-analytics/rebuild',
      { method: 'POST' },
    ),
  getStationRegionMappings: () =>
    request<{
      items: Array<{ station: string; salesRegion: string }>;
      unmappedStations: string[];
      regions: string[];
    }>('/api/region-mapping/stations'),
  saveStationRegionMapping: (body: { station: string; salesRegion: string }) =>
    request<{ station: string; salesRegion: string }>('/api/region-mapping/stations', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteStationRegionMapping: (station: string) =>
    request<{ deleted: number }>(
      `/api/region-mapping/stations?station=${encodeURIComponent(station)}`,
      { method: 'DELETE' },
    ),
  importStationRegionMappings: async (file: File) => {
    const body = new FormData();
    body.set('file', file);
    const res = await apiFetch(apiUrl('/api/region-mapping/stations/import'), {
      method: 'POST',
      body,
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(payload.message ?? '站点映射导入失败');
    }
    return res.json() as Promise<{ imported: number }>;
  },
  exportStationRegionMappings: () =>
    apiFetch(apiUrl('/api/region-mapping/stations/export')).then((res) =>
      handleExportResponse(res, 'station-region-maps.csv'),
    ),
  backfillSalesHistoryRegionsFromStations: () =>
    request<{ updated: number; message?: string }>(
      '/api/region-mapping/stations/backfill-sales-history',
      { method: 'POST' },
    ),
  getWarehouseRegionMappings: () =>
    request<{
      items: Array<{ warehouseCode: string; fulfillmentRegion: string }>;
      unmappedWarehouses: string[];
      regions: string[];
    }>('/api/region-mapping/warehouses'),
  saveWarehouseRegionMapping: (body: { warehouseCode: string; fulfillmentRegion: string }) =>
    request<{ warehouseCode: string; fulfillmentRegion: string }>('/api/region-mapping/warehouses', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteWarehouseRegionMapping: (warehouseCode: string) =>
    request<{ deleted: number }>(
      `/api/region-mapping/warehouses?warehouseCode=${encodeURIComponent(warehouseCode)}`,
      { method: 'DELETE' },
    ),
  importWarehouseRegionMappings: async (file: File) => {
    const body = new FormData();
    body.set('file', file);
    const res = await apiFetch(apiUrl('/api/region-mapping/warehouses/import'), {
      method: 'POST',
      body,
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(payload.message ?? '仓库映射导入失败');
    }
    return res.json() as Promise<{ imported: number }>;
  },
  exportWarehouseRegionMappings: () =>
    apiFetch(apiUrl('/api/region-mapping/warehouses/export')).then((res) =>
      handleExportResponse(res, 'warehouse-region-maps.csv'),
    ),
  backfillSalesHistoryRegionsFromWarehouses: () =>
    request<{ updated: number; message?: string }>(
      '/api/region-mapping/warehouses/backfill-sales-history',
      { method: 'POST' },
    ),
  getSkuStationWarehouseRefStats: () =>
    request<{ refCount: number; uniqueCount: number; dominantCount: number }>(
      '/api/region-mapping/sku-warehouse-refs/stats',
    ),
  importSkuStationWarehouseRefs: async (file: File) => {
    const body = new FormData();
    body.set('file', file);
    const res = await apiFetch(apiUrl('/api/region-mapping/sku-warehouse-refs/import'), {
      method: 'POST',
      body,
    });
    const payload = (await res.json().catch(() => ({}))) as {
      message?: string;
      sourceRows?: number;
      upserted?: number;
      upsertedUnique?: number;
      upsertedDominant?: number;
      uniqueWarehouseGroups?: number;
    };
    if (!res.ok) throw new Error(payload.message ?? 'SKU 站点仓参考导入失败');
    return payload;
  },
  backfillSalesHistoryWarehouseFromUniqueRefs: () =>
    request<{ updated: number; refRows: number; message?: string }>(
      '/api/region-mapping/warehouses/backfill-warehouse-from-refs',
      { method: 'POST' },
    ),
  backfillSalesHistoryWarehouseFromDominantRefs: () =>
    request<{ updated: number; refRows: number; message?: string }>(
      '/api/region-mapping/warehouses/backfill-warehouse-dominant',
      { method: 'POST' },
    ),
  backfillSalesHistoryWarehouseFromSalesRegionRefs: () =>
    request<{ updated: number; refRows: number; message?: string }>(
      '/api/region-mapping/warehouses/backfill-warehouse-by-sales-region',
      { method: 'POST' },
    ),
  exportInventorySalesAnalytics: (body: Record<string, unknown>) =>
    request<{ jobId: string; status?: string; downloadCenterPath?: string }>(
      '/api/inventory-sales-analytics/export',
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    ).then((res) => {
      notifyExportOutcome({
        kind: 'queued',
        jobId: res.jobId,
        message: '已加入下载中心，生成完成后可下载',
        downloadCenterPath: res.downloadCenterPath ?? '/downloads',
      });
      return res;
    }),

  getProductCostingStatus: () =>
    request<{ difyEnabled: boolean; preprocessMode: string }>('/api/procurement/costing/status'),
  listProductCosting: (params?: { page?: number; pageSize?: number; status?: string; keyword?: string }) => {
    const q = new URLSearchParams();
    if (params?.page) q.set('page', String(params.page));
    if (params?.pageSize) q.set('pageSize', String(params.pageSize));
    if (params?.status) q.set('status', params.status);
    if (params?.keyword) q.set('keyword', params.keyword);
    const suffix = q.toString() ? `?${q}` : '';
    return request<{
      items: CostingProject[];
      total: number;
      page: number;
      pageSize: number;
    }>(`/api/procurement/costing${suffix}`);
  },
  createProductCosting: (data: { name: string; category?: string; skuId?: string | null }) =>
    request<CostingProject>('/api/procurement/costing', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getProductCosting: (id: string) => request<CostingProjectDetail>(`/api/procurement/costing/${id}`),
  updateProductCosting: (
    id: string,
    data: { name?: string; category?: string | null; skuId?: string | null },
  ) =>
    request<CostingProject>(`/api/procurement/costing/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteProductCosting: (id: string) =>
    request<{ ok: boolean }>(`/api/procurement/costing/${id}`, { method: 'DELETE' }),
  uploadProductCostingAttachment: async (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await apiFetch(apiUrl(`/api/procurement/costing/${id}/attachments`), {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(body.message ?? '上传失败');
    }
    return res.json();
  },
  startProductCostingExtract: (id: string, body?: { pageFrom?: number; pageTo?: number }) =>
    request<{ runId: string }>(`/api/procurement/costing/${id}/extract`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  getProductCostingExtractRun: (id: string, runId: string) =>
    request<CostingExtractRun>(`/api/procurement/costing/${id}/extract/runs/${runId}`),
  listProductCostingExtractRuns: (id: string) =>
    request<{ items: CostingExtractRun[] }>(`/api/procurement/costing/${id}/extract/runs`),
  listProductCostingBomLines: (id: string) =>
    request<{ items: CostingBomLine[] }>(`/api/procurement/costing/${id}/bom-lines`),
  replaceProductCostingBomLines: (
    id: string,
    lines: Array<{
      category: string;
      materialName: string;
      spec?: string | null;
      unit: string;
      qtyNet: number;
      lossRate?: number;
      sourceRef?: string | null;
      confidence?: CostingBomConfidence;
      notes?: string | null;
      isManual?: boolean;
    }>,
  ) =>
    request<{ items: CostingBomLine[] }>(`/api/procurement/costing/${id}/bom-lines`, {
      method: 'PUT',
      body: JSON.stringify({ lines }),
    }),
  createProductCostingBomLine: (
    id: string,
    line: {
      category: string;
      materialName: string;
      spec?: string | null;
      unit: string;
      qtyNet: number;
      lossRate?: number;
      sourceRef?: string | null;
      confidence?: CostingBomConfidence;
      notes?: string | null;
    },
  ) =>
    request<CostingBomLine>(`/api/procurement/costing/${id}/bom-lines`, {
      method: 'POST',
      body: JSON.stringify(line),
    }),
  updateProductCostingBomLine: (id: string, lineId: string, patch: Record<string, unknown>) =>
    request<CostingBomLine>(`/api/procurement/costing/${id}/bom-lines/${lineId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteProductCostingBomLine: (id: string, lineId: string) =>
    request<{ ok: boolean }>(`/api/procurement/costing/${id}/bom-lines/${lineId}`, {
      method: 'DELETE',
    }),
  confirmProductCostingBom: async (id: string, force = false) => {
    const res = await apiFetch(apiUrl(`/api/procurement/costing/${id}/confirm-bom`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      message?: string;
      reasons?: string[];
    };
    if (!res.ok) {
      const reasons = Array.isArray(body.reasons) ? body.reasons.filter(Boolean) : [];
      const detail = reasons.length ? `：${reasons.slice(0, 8).join('；')}` : '';
      throw new Error(
        `${body.message ?? '清单尚未可确认'}${detail}${
          reasons.length > 8 ? '…' : ''
        }。可先改置信度并保存，或使用「强制确认」。`,
      );
    }
    return body as unknown as CostingProject;
  },
  exportProductCostingBom: async (id: string) => {
    const res = await apiFetch(apiUrl(`/api/procurement/costing/${id}/export-bom`));
    await downloadAttachment(res, 'bom.xlsx');
  },
  productCostingPageUrl: (id: string, pageNo: number) =>
    apiUrl(`/api/procurement/costing/${id}/pages/${pageNo}`),
};

export function notifyExportOutcome(result: ExportOutcome) {
  if (result.kind !== 'queued') return;
  showDownloadQueuedNotice(result.message, result.downloadCenterPath);
}

/** 同步附件下载，或 202 异步入队（下载中心） */
async function handleExportResponse(res: Response, fallbackName: string): Promise<ExportOutcome> {
  if (res.status === 202) {
    const body = (await res.json().catch(() => ({}))) as {
      jobId?: string;
      message?: string;
      downloadCenterPath?: string;
    };
    if (!body.jobId) throw new Error(body.message ?? '导出任务创建失败');
    const queued: AsyncExportQueued = {
      kind: 'queued',
      jobId: body.jobId,
      message: body.message ?? '已加入下载中心，生成完成后可下载',
      downloadCenterPath: body.downloadCenterPath ?? '/downloads',
    };
    notifyExportOutcome(queued);
    return queued;
  }
  await downloadAttachment(res, fallbackName);
  return { kind: 'downloaded' };
}

async function downloadAttachment(res: Response, fallbackName: string) {
  if (!res.ok) {
    const body = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error(body.message ?? '下载失败');
  }
  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error('导出文件为空，请重试或检查筛选条件');
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch = disposition.match(/filename="([^"]+)"/i);
  const filename = utf8Match
    ? decodeURIComponent(utf8Match[1])
    : plainMatch
      ? plainMatch[1]
      : fallbackName;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 延迟 revoke，避免部分浏览器在下载开始前打断
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}


