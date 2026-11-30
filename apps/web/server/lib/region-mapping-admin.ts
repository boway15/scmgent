import { parseMappableRegion, type MappableRegion } from './region-codes.js';
import { normalizeStationKey } from './region-mapping.js';
import { warehouseZoneByCode } from './warehouse-zone.js';

export type MappingKind = 'station' | 'warehouse';

export type ParsedMappingRow = {
  key: string;
  region: MappableRegion;
  /** 仅仓库导入。undefined 表示 CSV 没有仓区列，不改已有仓区。 */
  zoneCode?: string | null;
};

export type MappingParseResult =
  | { ok: true; rows: ParsedMappingRow[] }
  | { ok: false; message: string };

const HEADERS: Record<MappingKind, [string, string]> = {
  station: ['station', 'sales_region'],
  warehouse: ['warehouse_code', 'fulfillment_region'],
};

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function parseStationMappingBody(body: {
  station?: unknown;
  salesRegion?: unknown;
}): { ok: true; station: string; salesRegion: MappableRegion } | { ok: false; message: string } {
  const station = normalizeStationKey(asText(body.station));
  if (!station) return { ok: false, message: 'station is required' };
  const salesRegion = parseMappableRegion(asText(body.salesRegion));
  if (!salesRegion) return { ok: false, message: 'salesRegion must be US, CA, EU, UK, or OTHER' };
  return { ok: true, station, salesRegion };
}

export function parseWarehouseMappingBody(body: {
  warehouseCode?: unknown;
  fulfillmentRegion?: unknown;
  zoneCode?: unknown;
}):
  | {
      ok: true;
      warehouseCode: string;
      fulfillmentRegion: MappableRegion;
      zoneCode?: string | null;
    }
  | { ok: false; message: string } {
  const warehouseCode = asText(body.warehouseCode).trim();
  if (!warehouseCode) return { ok: false, message: 'warehouseCode is required' };
  const fulfillmentRegion = parseMappableRegion(asText(body.fulfillmentRegion));
  if (!fulfillmentRegion) {
    return { ok: false, message: 'fulfillmentRegion must be US, CA, EU, UK, or OTHER' };
  }
  if (body.zoneCode === undefined) {
    return { ok: true, warehouseCode, fulfillmentRegion };
  }
  const rawZone = asText(body.zoneCode).trim();
  if (!rawZone) return { ok: true, warehouseCode, fulfillmentRegion, zoneCode: null };
  const zone = warehouseZoneByCode(rawZone);
  if (!zone) return { ok: false, message: 'zoneCode is not a known warehouse zone' };
  return { ok: true, warehouseCode, fulfillmentRegion, zoneCode: zone.code };
}

function parseCsvTable(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    cell += ch;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((line) => line.some((value) => value.trim() !== ''));
}

export function parseMappingCsv(text: string, kind: MappingKind): MappingParseResult {
  const table = parseCsvTable(text);
  if (table.length === 0) return { ok: false, message: 'CSV is empty' };
  const [expectedKey, expectedRegion] = HEADERS[kind];
  const header = table[0].map((cell) => cell.trim().toLowerCase());
  if (header[0] !== expectedKey || header[1] !== expectedRegion) {
    return { ok: false, message: `CSV header must be ${expectedKey},${expectedRegion}` };
  }
  const zoneIndex = kind === 'warehouse' ? header.indexOf('zone_code') : -1;
  if (kind === 'warehouse' && header.length > 2 && zoneIndex !== 2) {
    return { ok: false, message: 'CSV header must be warehouse_code,fulfillment_region,zone_code' };
  }

  const merged = new Map<string, ParsedMappingRow>();
  for (let i = 1; i < table.length; i += 1) {
    const key = (table[i][0] ?? '').trim();
    const region = parseMappableRegion(table[i][1] ?? '');
    if (!key || !region) {
      return {
        ok: false,
        message: `row ${i + 1} must map to US, CA, EU, UK, or OTHER`,
      };
    }
    const row: ParsedMappingRow = { key, region };
    if (zoneIndex === 2) {
      const rawZone = (table[i][2] ?? '').trim();
      if (!rawZone) {
        row.zoneCode = null;
      } else {
        const zone = warehouseZoneByCode(rawZone);
        if (!zone) return { ok: false, message: `row ${i + 1} has unknown zone_code` };
        row.zoneCode = zone.code;
      }
    }
    merged.set(key, row);
  }
  if (merged.size === 0) return { ok: false, message: 'CSV has no data rows' };
  return { ok: true, rows: [...merged.values()] };
}

function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function toMappingCsv(kind: MappingKind, rows: Array<{ key: string; region: string; zoneCode?: string | null }>): string {
  const [keyHeader, regionHeader] = HEADERS[kind];
  const withZone = kind === 'warehouse';
  const header = withZone ? `${keyHeader},${regionHeader},zone_code` : `${keyHeader},${regionHeader}`;
  const lines = rows.map((row) => {
    const base = `${csvCell(row.key)},${csvCell(row.region)}`;
    return withZone ? `${base},${csvCell(row.zoneCode ?? '')}` : base;
  });
  return `${header}\n${lines.join('\n')}${lines.length ? '\n' : ''}`;
}
