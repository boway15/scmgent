/**
 * 销量预测校准表 xlsx。
 * 暖橙列是要填写的生效日均，灰底列是过去完整月对照。导入只认列名。
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import XLSX from 'xlsx-js-style';

export const CALIBRATION_SHEET_NAME = '校准表';
export const CALIBRATION_FILL_GROUP_LABEL = '填写生效日均';
export const CALIBRATION_HISTORY_GROUP_LABEL = '对照：过去 6 个月日均';
export const FORECAST_CALIBRATION_XLSX_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const FONT = '微软雅黑';
const TEXT = 'FF1F1F1F';
const HISTORY_TEXT = 'FF6B7280';
const FILL_TEXT = 'FF9A3412';
const BORDER_COLOR = 'FFE5E5E5';

export type CalibrationColumnKind = 'identity' | 'forecast' | 'history';

type BorderEdge = { style: 'thin'; color: { rgb: string } };

const borderEdge: BorderEdge = { style: 'thin', color: { rgb: BORDER_COLOR } };
const border = { top: borderEdge, bottom: borderEdge, left: borderEdge, right: borderEdge };

function solid(rgb: string) {
  return { patternType: 'solid' as const, fgColor: { rgb } };
}

function font(color: string, bold = false, size = 10) {
  return { name: FONT, sz: size, bold, color: { rgb: color } };
}

const center = { horizontal: 'center' as const, vertical: 'center' as const };
const left = { horizontal: 'left' as const, vertical: 'center' as const };

const styleByKind = {
  group: {
    identity: { fill: solid('FFF3F4F6'), font: font(TEXT, true, 11), alignment: center, border },
    forecast: { fill: solid('FFFFEDD5'), font: font(FILL_TEXT, true, 11), alignment: center, border },
    history: { fill: solid('FFE5E7EB'), font: font(HISTORY_TEXT, true, 11), alignment: center, border },
  },
  header: {
    identity: { fill: solid('FFE5E7EB'), font: font(TEXT, true, 11), alignment: center, border },
    forecast: { fill: solid('FFFFEDD5'), font: font(FILL_TEXT, true, 11), alignment: center, border },
    history: { fill: solid('FFD1D5DB'), font: font(HISTORY_TEXT, true, 11), alignment: center, border },
  },
  body: {
    identity: { fill: solid('FFFFFFFF'), font: font(TEXT), alignment: left, border },
    forecast: { fill: solid('FFFFFFFF'), font: font(TEXT), alignment: center, border },
    history: { fill: solid('FFF3F4F6'), font: font(HISTORY_TEXT), alignment: center, border },
  },
};

function columnWidth(header: string, kind: CalibrationColumnKind): number {
  if (kind === 'identity') {
    if (header === 'SKU名称') return 28;
    if (header === 'SKU') return 16;
    if (header === '分层') return 16;
    return 12;
  }
  return 16;
}

function putCell(
  sheet: XLSX.WorkSheet,
  row: number,
  column: number,
  value: string | number | null,
  style: object,
  textFormat = false,
) {
  const address = XLSX.utils.encode_cell({ r: row, c: column });
  if (typeof value === 'number' && Number.isFinite(value)) {
    sheet[address] = { t: 'n', v: value, z: '0.00', s: style };
    return;
  }
  const text = value == null ? '' : String(value);
  sheet[address] = textFormat
    ? { t: 's', v: text, z: '@', s: style }
    : { t: 's', v: text, s: style };
}

export function buildCalibrationWorkbook(input: {
  columns: Array<{ header: string; kind: CalibrationColumnKind }>;
  rows: Array<Array<string | number | null>>;
}): { buffer: Buffer; rowCount: number } {
  const columnCount = input.columns.length;
  const sheet: XLSX.WorkSheet = {};
  const merges: XLSX.Range[] = [];

  input.columns.forEach((column, index) => {
    putCell(sheet, 0, index, '', styleByKind.group[column.kind]);
    putCell(sheet, 1, index, column.header, styleByKind.header[column.kind], column.kind !== 'identity');
  });

  const forecastStart = input.columns.findIndex((column) => column.kind === 'forecast');
  const forecastCount = input.columns.filter((column) => column.kind === 'forecast').length;
  const historyStart = input.columns.findIndex((column) => column.kind === 'history');
  const historyCount = input.columns.filter((column) => column.kind === 'history').length;
  if (forecastStart >= 0 && forecastCount > 0) {
    putCell(sheet, 0, forecastStart, CALIBRATION_FILL_GROUP_LABEL, styleByKind.group.forecast);
    if (forecastCount > 1) {
      merges.push({
        s: { r: 0, c: forecastStart },
        e: { r: 0, c: forecastStart + forecastCount - 1 },
      });
    }
  }
  if (historyStart >= 0 && historyCount > 0) {
    putCell(sheet, 0, historyStart, CALIBRATION_HISTORY_GROUP_LABEL, styleByKind.group.history);
    if (historyCount > 1) {
      merges.push({
        s: { r: 0, c: historyStart },
        e: { r: 0, c: historyStart + historyCount - 1 },
      });
    }
  }

  input.rows.forEach((row, rowIndex) => {
    input.columns.forEach((column, columnIndex) => {
      putCell(sheet, rowIndex + 2, columnIndex, row[columnIndex] ?? null, styleByKind.body[column.kind]);
    });
  });

  const lastRow = Math.max(1, input.rows.length + 1);
  const lastColumn = Math.max(0, columnCount - 1);
  sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: lastColumn } });
  sheet['!merges'] = merges;
  sheet['!cols'] = input.columns.map((column) => ({ wch: columnWidth(column.header, column.kind) }));
  sheet['!rows'] = [{ hpt: 22 }, { hpt: 20 }];
  sheet['!freeze'] = {
    xSplit: 1,
    ySplit: 2,
    topLeftCell: 'B3',
    activePane: 'bottomRight',
    state: 'frozen',
  };
  if (columnCount > 0) {
    sheet['!autofilter'] = {
      ref: XLSX.utils.encode_range({
        s: { r: 1, c: 0 },
        e: { r: lastRow, c: lastColumn },
      }),
    };
  }

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, CALIBRATION_SHEET_NAME);
  const written = XLSX.write(book, { type: 'buffer', bookType: 'xlsx', cellStyles: true });
  const raw = Buffer.isBuffer(written) ? written : Buffer.from(written as ArrayBuffer);
  const buffer = freezeCalibrationPane(raw);
  return { buffer, rowCount: input.rows.length };
}

const SHEET_XML = 'xl/worksheets/sheet1.xml';

/** xlsx-js-style 不写出冻结窗格，这里补上 SKU 列和两行表头。 */
function freezeCalibrationPane(xlsx: Buffer): Buffer {
  const entries = readZipEntries(xlsx);
  const sheet = entries.find((entry) => entry.name === SHEET_XML);
  if (!sheet) return xlsx;
  const xml = unzipEntry(sheet).toString('utf8');
  const pane =
    '<pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/>' +
    '<selection pane="bottomRight" activeCell="B3" sqref="B3"/>';
  const next = xml.replace(
    /<sheetViews>\s*<sheetView([^>]*)\/>\s*<\/sheetViews>/,
    `<sheetViews><sheetView$1>${pane}</sheetView></sheetViews>`,
  );
  if (next === xml) return xlsx;
  replaceZipEntry(sheet, Buffer.from(next, 'utf8'));
  return writeZipEntries(entries);
}

export function calibrationWorkbookFrozenPane(buffer: Buffer): { xSplit: string; ySplit: string } | null {
  const sheet = readZipEntries(buffer).find((entry) => entry.name === SHEET_XML);
  if (!sheet) return null;
  const xml = unzipEntry(sheet).toString('utf8');
  const match = xml.match(/<pane [^>]*xSplit="(\d+)" [^>]*ySplit="(\d+)"[^>]*state="frozen"/);
  if (!match) return null;
  return { xSplit: match[1]!, ySplit: match[2]! };
}

type ZipEntry = {
  name: string;
  method: number;
  flag: number;
  time: number;
  date: number;
  crc: number;
  compressed: Buffer;
  uncompressedSize: number;
  localExtra: Buffer;
  centralExtra: Buffer;
  comment: Buffer;
  verMade: number;
  verNeed: number;
  intAttr: number;
  extAttr: number;
};

function crc32(data: Buffer): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

function unzipEntry(entry: ZipEntry): Buffer {
  if (entry.method === 0) return entry.compressed;
  if (entry.method === 8) return inflateRawSync(entry.compressed);
  throw new Error(`不支持的 xlsx 压缩方式 ${entry.method}`);
}

function replaceZipEntry(entry: ZipEntry, data: Buffer) {
  entry.crc = crc32(data);
  entry.uncompressedSize = data.length;
  entry.compressed = deflateRawSync(data);
  entry.method = 8;
  entry.flag &= ~0x8;
}

function readZipEntries(buffer: Buffer): ZipEntry[] {
  let eocd = -1;
  const min = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error('校准表 xlsx 缺少目录');
  const count = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('校准表 xlsx 目录损坏');
    const verMade = buffer.readUInt16LE(cursor + 4);
    const verNeed = buffer.readUInt16LE(cursor + 6);
    const flag = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const time = buffer.readUInt16LE(cursor + 12);
    const date = buffer.readUInt16LE(cursor + 14);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const intAttr = buffer.readUInt16LE(cursor + 36);
    const extAttr = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8');
    const centralExtra = Buffer.from(buffer.subarray(nameStart + nameLength, nameStart + nameLength + extraLength));
    const comment = Buffer.from(
      buffer.subarray(
        nameStart + nameLength + extraLength,
        nameStart + nameLength + extraLength + commentLength,
      ),
    );
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.push({
      name,
      method,
      flag,
      time,
      date,
      crc,
      compressed: Buffer.from(buffer.subarray(dataStart, dataStart + compressedSize)),
      uncompressedSize,
      localExtra: Buffer.from(buffer.subarray(dataStart - localExtraLength, dataStart)),
      centralExtra,
      comment,
      verMade,
      verNeed,
      intAttr,
      extAttr,
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function writeZipEntries(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const flag = entry.flag & ~0x8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(entry.verNeed, 4);
    local.writeUInt16LE(flag, 6);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt16LE(entry.time, 10);
    local.writeUInt16LE(entry.date, 12);
    local.writeUInt32LE(entry.crc, 14);
    local.writeUInt32LE(entry.compressed.length, 18);
    local.writeUInt32LE(entry.uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(entry.localExtra.length, 28);
    locals.push(local, name, entry.localExtra, entry.compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.verMade, 4);
    central.writeUInt16LE(entry.verNeed, 6);
    central.writeUInt16LE(flag, 8);
    central.writeUInt16LE(entry.method, 10);
    central.writeUInt16LE(entry.time, 12);
    central.writeUInt16LE(entry.date, 14);
    central.writeUInt32LE(entry.crc, 16);
    central.writeUInt32LE(entry.compressed.length, 20);
    central.writeUInt32LE(entry.uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(entry.centralExtra.length, 30);
    central.writeUInt16LE(entry.comment.length, 32);
    central.writeUInt16LE(entry.intAttr, 36);
    central.writeUInt32LE(entry.extAttr, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name, entry.centralExtra, entry.comment);
    offset += local.length + name.length + entry.localExtra.length + entry.compressed.length;
  }
  const centralStart = offset;
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function excelSerialToYearMonth(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 20_000 || serial > 80_000) return null;
  const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000);
  if (utc.getUTCDate() !== 1) return null;
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, '0')}`;
}

function dateToYearMonth(value: Date): string | null {
  if (value.getUTCDate() === 1) {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  if (value.getDate() === 1) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}`;
  }
  return null;
}

/** 表头：文本月份保持原样；Excel 把 YYYY-MM 存成日期时还原成 YYYY-MM。 */
export function calibrationHeaderText(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date) return dateToYearMonth(value) ?? '';
  if (typeof value === 'number') return excelSerialToYearMonth(value) ?? String(value);
  return String(value).trim();
}

export function calibrationCellText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    if (Number.isInteger(value)) return String(value);
    return String(Math.round(value * 100) / 100);
  }
  if (value instanceof Date) return dateToYearMonth(value) ?? '';
  return String(value).trim();
}

/** 读校准表 xlsx。跳过分组标题行，从含 SKU 的那一行取列名。 */
export function calibrationWorkbookToRowObjects(buffer: Buffer): Array<Record<string, string>> {
  const book = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheetName = book.SheetNames.includes(CALIBRATION_SHEET_NAME)
    ? CALIBRATION_SHEET_NAME
    : book.SheetNames[0];
  const sheet = sheetName ? book.Sheets[sheetName] : undefined;
  if (!sheet) return [];
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: '',
    blankrows: false,
  });
  const headerIndex = grid.findIndex((row) =>
    row.some((cell) => calibrationHeaderText(cell).trim().toLowerCase() === 'sku'),
  );
  if (headerIndex < 0) return [];
  const headers = (grid[headerIndex] ?? []).map((cell) => calibrationHeaderText(cell));
  const objects: Array<Record<string, string>> = [];
  for (const row of grid.slice(headerIndex + 1)) {
    const record: Record<string, string> = {};
    let any = false;
    headers.forEach((header, index) => {
      if (!header) return;
      const text = calibrationCellText(row[index]);
      if (text) any = true;
      record[header] = text;
    });
    if (any) objects.push(record);
  }
  return objects;
}
