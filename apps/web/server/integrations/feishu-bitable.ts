import { getTenantAccessToken } from './feishu.js';
import { getMaxRows } from '../lib/upload-guard.js';
import { withFeishuFetchRetry } from './feishu-fetch-retry.js';

const FEISHU_BASE = 'https://open.feishu.cn/open-apis';

export type BitableRecord = {
  record_id: string;
  fields: Record<string, unknown>;
};

type ListRecordsResponse = {
  code: number;
  msg?: string;
  data?: {
    items?: BitableRecord[];
    has_more?: boolean;
    page_token?: string;
    total?: number;
  };
};

/** Normalize Bitable / import header keys for lookup. */
export function normalizeBitableKey(key: string): string {
  return key.trim().toLowerCase().replace(/\s+/g, '_');
}

/**
 * Lookup / 公式单选在 display_formula_ref 下返回选项 ID，名称在 value_extra.options。
 * 只取 value 里选中的 ID，避免把字段全部选项写进单元格。
 */
function singleOptionNames(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const extra = obj.value_extra;
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null;
  const options = (extra as Record<string, unknown>).options;
  if (!Array.isArray(options) || options.length === 0) return null;

  const nameById = new Map<string, string>();
  const fallbackNames: string[] = [];
  for (const opt of options) {
    if (!opt || typeof opt !== 'object') continue;
    const rec = opt as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!name) continue;
    fallbackNames.push(name);
    if (typeof rec.id === 'string' && rec.id) nameById.set(rec.id, name);
  }
  if (!fallbackNames.length) return null;

  if (Array.isArray(obj.value) && obj.value.every((item) => typeof item === 'string')) {
    const mapped = (obj.value as string[])
      .map((id) => nameById.get(id))
      .filter((name): name is string => Boolean(name));
    if (mapped.length) return mapped.join(', ');
  }
  return fallbackNames.join(', ');
}

/** Extract a scalar string from a Bitable field value. */
export function extractFieldValue(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value > 1_000_000_000_000) {
      return formatTimestampDate(value);
    }
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  if (Array.isArray(value)) {
    if (!value.length) return '';
    // 保留 "0"；勿用 filter(Boolean) 误伤数字零
    const parts = value
      .map((item) => extractFieldValue(item))
      .filter((part) => part !== '');
    return parts.join(', ');
  }

  if (typeof value === 'object') {
    const optionText = singleOptionNames(value);
    if (optionText) return optionText;
    const obj = value as Record<string, unknown>;
    // 公式 / 查找引用：{ type, ui_type, value }
    if ('value' in obj && (obj.type != null || obj.ui_type != null)) {
      return extractFieldValue(obj.value);
    }
    if (typeof obj.text === 'string') return obj.text.trim();
    if (typeof obj.name === 'string') return obj.name.trim();
    if (typeof obj.value === 'string' || typeof obj.value === 'number') {
      return extractFieldValue(obj.value);
    }
    if (typeof obj.date === 'string') return obj.date.trim();
    if (typeof obj.full_address === 'string') return obj.full_address.trim();
    if (Array.isArray(obj.link_record_ids)) {
      return extractFieldValue(obj.link_record_ids);
    }
  }

  return String(value).trim();
}

function formatTimestampDate(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function listAllRecords(
  appToken: string,
  tableId: string,
  importType?: string,
  options?: { displayFormulaRef?: boolean; viewId?: string; maxRows?: number },
): Promise<BitableRecord[]> {
  const maxRows = options?.maxRows ?? getMaxRows(importType);
  const token = await getTenantAccessToken();
  const records: BitableRecord[] = [];
  let pageToken: string | undefined;
  const displayFormulaRef = options?.displayFormulaRef ?? false;
  const viewId = options?.viewId?.trim();

  do {
    const url = new URL(
      `${FEISHU_BASE}/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records`,
    );
    url.searchParams.set('page_size', '500');
    // 公式/查找引用需显式打开，否则数字结果常为空
    if (displayFormulaRef) {
      url.searchParams.set('display_formula_ref', 'true');
    }
    if (viewId) url.searchParams.set('view_id', viewId);
    if (pageToken) url.searchParams.set('page_token', pageToken);

    const body = await withFeishuFetchRetry(
      async () => {
        const res = await fetch(url.toString(), {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = (await res.json()) as ListRecordsResponse;
        if (json.code !== 0) {
          const msg = json.msg ?? 'unknown';
          // 交给 withFeishuFetchRetry 识别并退避
          if (/TooManyRequest|Data not ready|frequency|rate limit/i.test(msg)) {
            throw new Error(`Feishu Bitable list failed: ${msg}`);
          }
        }
        return json;
      },
      { retries: 6, baseDelayMs: 1500 },
    );

    if (body.code !== 0) {
      const msg = body.msg ?? 'unknown';
      if (msg === 'RolePermNotAllow' || body.code === 91403) {
        throw new Error(
          `Feishu Bitable list failed: RolePermNotAllow（应用无该表读权限）。请在多维表格「… → 更多 → 添加文档应用 / 协作者」中加入当前飞书应用，并在「高级权限」里允许该应用可读表 ${tableId}（与库存总览同 Base 时，常因明细表单独限制角色导致）。`,
        );
      }
      throw new Error(`Feishu Bitable list failed: ${msg}`);
    }

    const items = body.data?.items ?? [];
    records.push(...items);

    if (records.length > maxRows) {
      throw new Error(`Too many rows. Maximum is ${maxRows}`);
    }

    pageToken = body.data?.has_more ? body.data.page_token : undefined;
  } while (pageToken);

  return records;
}

export type BitableSearchFilter = {
  conjunction: 'and' | 'or';
  conditions?: Array<{
    field_name: string;
    operator: string;
    value?: string[];
  }>;
  children?: BitableSearchFilter[];
};

/**
 * 按条件检索记录。带 filter 时飞书会忽略 view_id，结果是整表超集，调用方仍须本地再筛。
 */
export async function searchAllRecords(
  appToken: string,
  tableId: string,
  filter: BitableSearchFilter,
  options?: { displayFormulaRef?: boolean; maxRows?: number },
): Promise<BitableRecord[]> {
  const maxRows = options?.maxRows ?? getMaxRows(undefined);
  const token = await getTenantAccessToken();
  const records: BitableRecord[] = [];
  let pageToken: string | undefined;
  const displayFormulaRef = options?.displayFormulaRef ?? false;

  do {
    const url = new URL(
      `${FEISHU_BASE}/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/search`,
    );
    url.searchParams.set('page_size', '500');
    if (displayFormulaRef) {
      url.searchParams.set('display_formula_ref', 'true');
    }
    if (pageToken) url.searchParams.set('page_token', pageToken);

    const body = await withFeishuFetchRetry(
      async () => {
        const res = await fetch(url.toString(), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ filter, automatic_fields: false }),
        });
        const json = (await res.json()) as ListRecordsResponse;
        if (json.code !== 0) {
          const msg = json.msg ?? 'unknown';
          if (/TooManyRequest|Data not ready|frequency|rate limit/i.test(msg)) {
            throw new Error(`Feishu Bitable search failed: ${msg}`);
          }
        }
        return json;
      },
      { retries: 6, baseDelayMs: 1500 },
    );

    if (body.code !== 0) {
      throw new Error(`Feishu Bitable search failed: ${body.msg ?? 'unknown'}`);
    }

    const items = body.data?.items ?? [];
    records.push(...items);
    if (records.length > maxRows) {
      throw new Error(`Too many rows. Maximum is ${maxRows}`);
    }
    pageToken = body.data?.has_more ? body.data.page_token : undefined;
  } while (pageToken);

  return records;
}

type MutateRecordsResponse = {
  code: number;
  msg?: string;
  data?: {
    record?: { record_id: string };
    records?: Array<{ record_id: string }>;
    field?: { field_id: string; field_name: string; type: number };
  };
};

export type BitableFieldMeta = {
  field_id: string;
  field_name: string;
  type: number;
  ui_type?: string;
};

/** Pure helper: which required names are absent from an existing field-name set. */
export function missingBitableFieldNames(
  requiredNames: string[],
  existingNames: Iterable<string>,
): string[] {
  const existing = new Set(
    [...existingNames].map((name) => name.trim()).filter(Boolean),
  );
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const name of requiredNames) {
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed) || existing.has(trimmed)) continue;
    seen.add(trimmed);
    missing.push(trimmed);
  }
  return missing;
}

/**
 * Keep only field keys that exist on the Feishu table.
 * Extra Feishu columns are left untouched; unknown local keys are dropped
 * to avoid FieldNameNotFound on create/update.
 */
export function pickExistingBitableFields(
  fields: Record<string, unknown>,
  existingNames: Iterable<string>,
): Record<string, unknown> {
  const existing = new Set(
    [...existingNames].map((name) => name.trim()).filter(Boolean),
  );
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (existing.has(key)) picked[key] = value;
  }
  return picked;
}

async function bitableFetch(
  path: string,
  init?: RequestInit,
): Promise<MutateRecordsResponse> {
  const token = await getTenantAccessToken();
  const res = await fetch(`${FEISHU_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as MutateRecordsResponse;
  if (body.code !== 0) {
    throw new Error(`Feishu Bitable API failed: ${body.msg ?? res.status}`);
  }
  return body;
}

export async function listBitableFields(
  appToken: string,
  tableId: string,
): Promise<BitableFieldMeta[]> {
  const token = await getTenantAccessToken();
  const fields: BitableFieldMeta[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(
      `${FEISHU_BASE}/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields`,
    );
    url.searchParams.set('page_size', '100');
    if (pageToken) url.searchParams.set('page_token', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as {
      code: number;
      msg?: string;
      data?: {
        items?: BitableFieldMeta[];
        has_more?: boolean;
        page_token?: string;
      };
    };
    if (body.code !== 0) {
      throw new Error(`Feishu Bitable list fields failed: ${body.msg ?? res.status}`);
    }

    fields.push(...(body.data?.items ?? []));
    pageToken = body.data?.has_more ? body.data.page_token : undefined;
  } while (pageToken);

  return fields;
}

export async function createBitableTextField(
  appToken: string,
  tableId: string,
  fieldName: string,
): Promise<void> {
  await createBitableField(appToken, tableId, { field_name: fieldName, type: 1 });
}

export type BitableFieldCreateInput = {
  field_name: string;
  /** Feishu field type: 1 text, 2 number, 3 single, 4 multi, 5 datetime, 7 checkbox, 15 url */
  type: number;
  property?: Record<string, unknown>;
};

export async function createBitableField(
  appToken: string,
  tableId: string,
  input: BitableFieldCreateInput,
): Promise<void> {
  await bitableFetch(
    `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

/**
 * Ensure every required field name exists as a Text column on the Feishu table.
 * Creates missing fields (rate-limited); does not rename or change existing types.
 */
export async function ensureBitableTextFields(
  appToken: string,
  tableId: string,
  requiredNames: string[],
): Promise<{ existing: string[]; created: string[] }> {
  const current = await listBitableFields(appToken, tableId);
  const existing = current.map((f) => f.field_name);
  const toCreate = missingBitableFieldNames(requiredNames, existing);
  const created: string[] = [];

  for (const name of toCreate) {
    await createBitableTextField(appToken, tableId, name);
    created.push(name);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  return { existing, created };
}

/**
 * Ensure typed fields exist. Skips names already present (does not alter type).
 */
export async function ensureBitableFields(
  appToken: string,
  tableId: string,
  required: BitableFieldCreateInput[],
): Promise<{ existing: string[]; created: string[]; skippedExisting: string[] }> {
  const current = await listBitableFields(appToken, tableId);
  const existing = current.map((f) => f.field_name);
  const existingSet = new Set(existing.map((n) => n.trim()));
  const created: string[] = [];
  const skippedExisting: string[] = [];

  for (const field of required) {
    const name = field.field_name.trim();
    if (!name) continue;
    if (existingSet.has(name)) {
      skippedExisting.push(name);
      continue;
    }
    await createBitableField(appToken, tableId, field);
    created.push(name);
    existingSet.add(name);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  return { existing, created, skippedExisting };
}

export async function createBitableRecord(
  appToken: string,
  tableId: string,
  fields: Record<string, unknown>,
): Promise<string> {
  const body = await bitableFetch(
    `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records`,
    {
      method: 'POST',
      body: JSON.stringify({ fields }),
    },
  );
  const recordId = body.data?.record?.record_id;
  if (!recordId) throw new Error('Feishu Bitable create returned no record_id');
  return recordId;
}

export async function updateBitableRecord(
  appToken: string,
  tableId: string,
  recordId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  await bitableFetch(
    `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/${encodeURIComponent(recordId)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ fields }),
    },
  );
}

export async function batchCreateBitableRecords(
  appToken: string,
  tableId: string,
  records: Array<Record<string, unknown>>,
): Promise<string[]> {
  if (!records.length) return [];
  const ids: string[] = [];
  const chunkSize = 50;
  for (let i = 0; i < records.length; i += chunkSize) {
    const chunk = records.slice(i, i + chunkSize);
    const body = await bitableFetch(
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/batch_create`,
      {
        method: 'POST',
        body: JSON.stringify({ records: chunk.map((fields) => ({ fields })) }),
      },
    );
    const created = body.data?.records ?? [];
    for (const row of created) {
      if (row.record_id) ids.push(row.record_id);
    }
  }
  return ids;
}

/** Batch-read records by id (max 100 per request). */
export async function batchGetBitableRecords(
  appToken: string,
  tableId: string,
  recordIds: string[],
  options?: { displayFormulaRef?: boolean },
): Promise<BitableRecord[]> {
  const ids = [...new Set(recordIds.map((id) => id.trim()).filter(Boolean))];
  if (!ids.length) return [];

  const token = await getTenantAccessToken();
  const out: BitableRecord[] = [];
  const chunkSize = 100;
  const displayFormulaRef = options?.displayFormulaRef ?? false;

  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const url = new URL(
      `${FEISHU_BASE}/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/batch_get`,
    );
    if (displayFormulaRef) {
      url.searchParams.set('display_formula_ref', 'true');
    }

    const body = await withFeishuFetchRetry(async () => {
      const res = await fetch(url.toString(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ record_ids: chunk }),
      });
      return (await res.json()) as ListRecordsResponse & {
        data?: { records?: BitableRecord[] };
      };
    });

    if (body.code !== 0) {
      throw new Error(`Feishu Bitable batch_get failed: ${body.msg ?? 'unknown'}`);
    }

    const records = body.data?.records ?? body.data?.items ?? [];
    out.push(...records);
  }

  return out;
}

export async function batchUpdateBitableRecords(
  appToken: string,
  tableId: string,
  records: Array<{ recordId: string; fields: Record<string, unknown> }>,
): Promise<void> {
  if (!records.length) return;
  const chunkSize = 50;
  for (let i = 0; i < records.length; i += chunkSize) {
    const chunk = records.slice(i, i + chunkSize);
    await bitableFetch(
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/batch_update`,
      {
        method: 'POST',
        body: JSON.stringify({
          records: chunk.map((row) => ({
            record_id: row.recordId,
            fields: row.fields,
          })),
        }),
      },
    );
  }
}

export async function batchDeleteBitableRecords(
  appToken: string,
  tableId: string,
  recordIds: string[],
): Promise<void> {
  if (!recordIds.length) return;
  const chunkSize = 50;
  for (let i = 0; i < recordIds.length; i += chunkSize) {
    const chunk = recordIds.slice(i, i + chunkSize);
    await bitableFetch(
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/batch_delete`,
      {
        method: 'POST',
        body: JSON.stringify({ records: chunk }),
      },
    );
  }
}
