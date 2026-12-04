import type { RouteAtUser } from './route.js';
import { DEFAULT_CARD_FIELDS, SENSITIVE_CARD_FIELDS } from './sources.js';

export type CardOrderLine = {
  orderKey: string;
  fields: Record<string, unknown>;
  rowUrl?: string;
};

export type AggregationMode = 'detail_list' | 'summary_by_field' | 'summary_plus_top';

export type AggregationConfig = {
  groupByField?: string;
  topN?: number;
};

export type CardTemplateConfig = {
  titleTemplate?: string;
  maxLines?: number;
  includeBaseLink?: boolean;
  baseTableUrl?: string;
  atUsers?: RouteAtUser[];
  /** 明细展示：table=飞书原生表格（默认），list=逐条文本 */
  detailLayout?: 'table' | 'list';
};

function cell(value: unknown, maxLen = 80): string {
  if (value == null) return '-';
  if (typeof value === 'boolean') return value ? '是' : '否';
  const s = String(value).trim();
  if (!s) return '-';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

export function pickSafeCardFields(preferred: string[] | null | undefined): string[] {
  const base = preferred?.length ? preferred : DEFAULT_CARD_FIELDS;
  return base.filter((f) => !SENSITIVE_CARD_FIELDS.has(f) && !f.startsWith('_'));
}

function buildSummaryLines(lines: CardOrderLine[], groupByField: string): string[] {
  const counts = new Map<string, number>();
  for (const line of lines) {
    const raw = cell(line.fields[groupByField], 40);
    const key = raw === '-' ? '（未填写）' : raw;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([k, count]) => `• **${k}**：${count} 单`);
}

function formatAtLine(atUsers: RouteAtUser[] | undefined): string | null {
  if (!atUsers?.length) return null;
  const parts = atUsers
    .map((u) => {
      const id = u.feishuId?.trim();
      if (id) return `<at id=${id}>${u.name || ''}</at>`;
      return u.name ? `@${u.name}` : null;
    })
    .filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

function buildDetailTable(params: {
  fields: string[];
  lines: CardOrderLine[];
  includeBaseLink: boolean;
}): Record<string, unknown> {
  const columns: Array<Record<string, unknown>> = params.fields.map((f, idx) => ({
    name: `c${idx}`,
    display_name: f,
    data_type: 'text',
    horizontal_align: 'left',
    width: 'auto',
  }));

  if (params.includeBaseLink) {
    columns.push({
      name: 'link',
      display_name: '操作',
      data_type: 'lark_md',
      horizontal_align: 'left',
      width: 'auto',
    });
  }

  const rows = params.lines.map((line) => {
    const row: Record<string, string> = {};
    params.fields.forEach((f, idx) => {
      // 包裹号常为空，勿用 orderKey（多半是订单号）回填，避免看板/卡片误显示成订单号
      const raw = line.fields[f];
      const text = raw == null ? '' : String(raw).trim();
      row[`c${idx}`] = cell(text || (f === '订单号' ? line.orderKey : ''), 60);
    });
    if (params.includeBaseLink) {
      row.link = line.rowUrl ? `[打开](${line.rowUrl})` : '-';
    }
    return row;
  });

  return {
    tag: 'table',
    page_size: Math.min(10, Math.max(5, params.lines.length)),
    row_height: 'low',
    header_style: {
      text_align: 'left',
      text_size: 'normal',
      background_style: 'grey',
      bold: true,
      lines: 1,
    },
    columns,
    rows,
  };
}

function buildDetailListElements(params: {
  fields: string[];
  lines: CardOrderLine[];
  includeBaseLink: boolean;
}): Array<Record<string, unknown>> {
  const elements: Array<Record<string, unknown>> = [];
  for (const line of params.lines) {
    const parts = params.fields
      .map((f) => {
        const v = line.fields[f];
        if (v == null || String(v).trim() === '') return null;
        return `**${f}** ${cell(v)}`;
      })
      .filter(Boolean);
    const body = parts.length ? parts.join(' · ') : `单号 ${line.orderKey}`;
    const withLink =
      params.includeBaseLink && line.rowUrl ? `${body}\n[打开记录](${line.rowUrl})` : body;
    elements.push({
      tag: 'markdown',
      content: withLink,
    });
  }
  return elements;
}

/** 构建飞书交互卡片（默认 Card JSON 2.0 + 原生 table 表格） */
export function buildExceptionPushCard(params: {
  ruleName: string;
  branchName?: string;
  formalTargetName: string;
  isTestPush: boolean;
  lines: CardOrderLine[];
  cardFields?: string[] | null;
  maxLines?: number;
  aggregationMode?: AggregationMode | string | null;
  aggregationConfig?: AggregationConfig | null;
  cardTemplate?: CardTemplateConfig | null;
  atUsers?: RouteAtUser[];
}): Record<string, unknown> {
  // 表格列数不宜过多，最多取前 8 个勾选字段
  const fields = pickSafeCardFields(params.cardFields).slice(0, 8);
  const mode: AggregationMode =
    params.aggregationMode === 'summary_by_field' || params.aggregationMode === 'summary_plus_top'
      ? params.aggregationMode
      : 'detail_list';
  const aggCfg = params.aggregationConfig ?? {};
  const tpl = params.cardTemplate ?? {};
  const maxLines = Number(params.maxLines ?? tpl.maxLines ?? aggCfg.topN ?? 15);
  const includeBaseLink = tpl.includeBaseLink !== false;
  const detailLayout = tpl.detailLayout === 'list' ? 'list' : 'table';

  const titlePrefix = params.isTestPush ? '【测试】' : '';
  const displayName = params.branchName
    ? `${params.ruleName} · ${params.branchName}`
    : params.ruleName;

  const customTitle = tpl.titleTemplate?.trim();
  const baseTitle = customTitle
    ? customTitle
        .replace(/\{规则名称\}/g, params.ruleName)
        .replace(/\{分支名称\}/g, params.branchName ?? '')
        .replace(/\{总单数\}/g, String(params.lines.length))
        .replace(/\{目标群\}/g, params.formalTargetName)
    : `${displayName}（${params.lines.length} 单）`;
  const title = `${titlePrefix}${baseTitle}`;

  const subtitle = params.isTestPush
    ? `正式应发：${params.formalTargetName}`
    : `接收：${params.formalTargetName}`;

  const mergedAt = [...(tpl.atUsers ?? []), ...(params.atUsers ?? [])];
  const atLine = formatAtLine(mergedAt);

  const bodyElements: Array<Record<string, unknown>> = [];

  if (atLine) {
    bodyElements.push({ tag: 'markdown', content: atLine });
  }

  // 汇总统计段
  if (mode === 'summary_by_field' || mode === 'summary_plus_top') {
    const groupField = aggCfg.groupByField?.trim() || '二级团队';
    const summaryRows = buildSummaryLines(params.lines, groupField);
    bodyElements.push({
      tag: 'markdown',
      content: `**按「${groupField}」汇总（共 ${params.lines.length} 单）**\n${summaryRows.join('\n')}`,
    });
  }

  // 明细段（默认原生表格）
  if (mode === 'detail_list' || mode === 'summary_plus_top') {
    const shown = params.lines.slice(0, Math.max(1, maxLines));
    const extra = Math.max(0, params.lines.length - shown.length);

    if (mode === 'summary_plus_top') {
      bodyElements.push({
        tag: 'markdown',
        content: `**异常明细（展示前 ${shown.length} 单）**`,
      });
    }

    if (detailLayout === 'table' && fields.length > 0) {
      bodyElements.push(
        buildDetailTable({
          fields,
          lines: shown,
          includeBaseLink,
        }),
      );
    } else {
      bodyElements.push(
        ...buildDetailListElements({
          fields,
          lines: shown,
          includeBaseLink,
        }),
      );
    }

    if (extra > 0) {
      bodyElements.push({
        tag: 'markdown',
        content: `…另有 **${extra}** 单未展开，请到多维表格查看`,
      });
    }
  }

  if (includeBaseLink && tpl.baseTableUrl) {
    bodyElements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '打开飞书多维表格处理' },
      type: 'primary',
      width: 'default',
      size: 'medium',
      behaviors: [
        {
          type: 'open_url',
          default_url: tpl.baseTableUrl,
          pc_url: '',
          ios_url: '',
          android_url: '',
        },
      ],
    });
  }

  return {
    schema: '2.0',
    config: { wide_screen_mode: true },
    header: {
      title: { tag: 'plain_text', content: title.slice(0, 80) },
      subtitle: { tag: 'plain_text', content: subtitle.slice(0, 100) },
      template: params.isTestPush ? 'orange' : 'red',
    },
    body: {
      elements: bodyElements,
    },
  };
}
