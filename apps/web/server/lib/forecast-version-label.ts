import { normalizeSalesPlatform } from './forecast-demand.js';
import { splitForecastSkuCodes } from './forecast-sku-query.js';

const BASELINE_PLATFORM_LABEL: Record<string, string> = {
  ALL: '全平台',
  AMAZON: '亚马逊',
  WALMART: '沃尔玛',
  WAYFAIR: 'Wayfair',
  TIKTOK: 'TikTok Shop',
  TEMU: 'Temu',
  SHOPIFY: 'Shopify',
  EBAY: 'eBay',
  ETSY: 'Etsy',
  MANOMANO: 'ManoMano',
  REAL: 'Real',
  OTTO: 'OTTO',
  B2B: 'B2B小包',
  UNKNOWN: '其他',
};

const BASELINE_PLATFORM_LABEL_REVERSE = new Map(
  Object.entries(BASELINE_PLATFORM_LABEL).map(([code, label]) => [label, code]),
);

/** 从自动生成的 version_name 解析生成渠道；全平台或无法识别时返回 null */
export function parseBaselinePlatformFromVersionName(versionName?: string | null): string | null {
  const parts = versionName?.trim().split(' · ');
  if (!parts || parts.length < 2) return null;
  const platformLabel = parts[1]?.trim();
  if (!platformLabel) return null;

  const code = BASELINE_PLATFORM_LABEL_REVERSE.get(platformLabel);
  if (code && code !== 'ALL') return code;

  const normalized = normalizeSalesPlatform(platformLabel);
  if (normalized && normalized !== 'ALL') return normalized;
  return null;
}

function distinctScopeLabels(
  many?: Array<string | null | undefined> | null,
  single?: string | null,
): string[] {
  const fromList = [
    ...new Set(
      (many ?? [])
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean),
    ),
  ];
  if (fromList.length) return fromList;
  const trimmed = single?.trim();
  return trimmed ? [trimmed] : [];
}

/** 新版版本名：`yyyy-mm-三位序号`（如 2026-12-001） */
export const FORECAST_VERSION_SEQ_NAME_RE = /^(\d{4}-\d{2})-(\d{3})$/;

export function formatForecastVersionSequenceName(startMonth: string, sequence: number): string {
  const month = startMonth.trim();
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`无效开始月: ${startMonth}`);
  }
  const seq = Math.max(1, Math.floor(sequence));
  if (seq > 999) {
    throw new Error(`开始月 ${month} 版本序号超过 999`);
  }
  return `${month}-${String(seq).padStart(3, '0')}`;
}

export function parseForecastVersionSequenceName(
  versionName?: string | null,
): { startMonth: string; sequence: number } | null {
  const match = versionName?.trim().match(FORECAST_VERSION_SEQ_NAME_RE);
  if (!match) return null;
  return { startMonth: match[1]!, sequence: Number(match[2]) };
}

/** 在已有名称中取下一序号（仅统计同开始月且符合 yyyy-mm-NNN 的名称） */
export function nextForecastVersionSequence(existingNames: string[], startMonth: string): number {
  const month = startMonth.trim();
  let max = 0;
  for (const name of existingNames) {
    const parsed = parseForecastVersionSequenceName(name);
    if (parsed && parsed.startMonth === month) {
      max = Math.max(max, parsed.sequence);
    }
  }
  return max + 1;
}

export type ForecastVersionRenameInput = {
  id: string;
  versionName: string;
  startMonth?: string | null;
  /** 站点隔离；空/null 视为同一组 */
  station?: string | null;
  createdAt: Date | string;
};

export type ForecastVersionRenamePlan = {
  id: string;
  oldName: string;
  newName: string;
  startMonth: string;
  changed: boolean;
};

/**
 * 将历史版本按「站点 + 开始月 + 创建时间」重排为 yyyy-mm-NNN。
 * 无 startMonth 时用 fallbackStartMonth（通常取创建月）。
 */
export function planForecastVersionSequenceRenames(
  versions: ForecastVersionRenameInput[],
  options?: {
    fallbackStartMonth?: (row: ForecastVersionRenameInput) => string | null;
  },
): ForecastVersionRenamePlan[] {
  const withMonth = versions.map((row) => {
    const fromField = row.startMonth?.trim() || '';
    const fallback = options?.fallbackStartMonth?.(row)?.trim() || '';
    const startMonth = /^\d{4}-\d{2}$/.test(fromField)
      ? fromField
      : /^\d{4}-\d{2}$/.test(fallback)
        ? fallback
        : '';
    return { row, startMonth };
  });

  const groups = new Map<string, typeof withMonth>();
  for (const item of withMonth) {
    if (!item.startMonth) continue;
    const stationKey = (item.row.station?.trim().toUpperCase() || '') || '__NULL__';
    const key = `${stationKey}::${item.startMonth}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  const plans: ForecastVersionRenamePlan[] = [];
  for (const [, list] of groups) {
    list.sort((a, b) => {
      const ta = new Date(a.row.createdAt).getTime();
      const tb = new Date(b.row.createdAt).getTime();
      if (ta !== tb) return ta - tb;
      return a.row.id.localeCompare(b.row.id);
    });
    list.forEach((item, index) => {
      const newName = formatForecastVersionSequenceName(item.startMonth, index + 1);
      plans.push({
        id: item.row.id,
        oldName: item.row.versionName,
        newName,
        startMonth: item.startMonth,
        changed: item.row.versionName.trim() !== newName,
      });
    });
  }

  return plans.sort((a, b) => a.newName.localeCompare(b.newName) || a.id.localeCompare(b.id));
}

/**
 * @deprecated 历史展示名；新生成统一用 formatForecastVersionSequenceName / allocateStartMonthSequenceVersionName
 * 保留供旧数据解析与兼容测试。
 */
export function buildBaselineDraftVersionName(input: {
  monthCount: number;
  platform?: string | null;
  projectGroup?: string | null;
  projectGroups?: Array<string | null | undefined> | null;
  skuCode?: string | null;
  now?: Date;
}): string {
  const monthCount = Math.max(1, Math.floor(input.monthCount));
  const platformCode = normalizeSalesPlatform(input.platform?.trim() || 'ALL');
  const platformLabel = BASELINE_PLATFORM_LABEL[platformCode] ?? platformCode;
  const skuCodes = splitForecastSkuCodes(input.skuCode);
  const projectGroups = distinctScopeLabels(input.projectGroups, input.projectGroup);
  const date = (input.now ?? new Date()).toISOString().slice(0, 10);

  let scopeLabel = '全量 SKU';
  if (skuCodes.length === 1) {
    scopeLabel = `单 SKU ${skuCodes[0]}`;
  } else if (skuCodes.length > 1) {
    const joined = skuCodes.join('、');
    scopeLabel =
      joined.length <= 60 ? `SKU ${joined}` : `SKU ${skuCodes[0]} 等${skuCodes.length}个`;
  } else if (projectGroups.length === 1) {
    scopeLabel = `项目组 ${projectGroups[0]}`;
  } else if (projectGroups.length > 1) {
    const joined = projectGroups.join('、');
    scopeLabel =
      joined.length <= 60
        ? `项目组 ${joined}`
        : `项目组 ${projectGroups[0]} 等${projectGroups.length}个`;
  }

  return `${monthCount} 个月 · ${platformLabel} · ${scopeLabel} · ${date}`;
}
