import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

type CardElement = {
  tag?: string;
  content?: string;
  text?: { tag?: string; content?: string };
  columns?: Array<{ name?: string; display_name?: string }>;
  rows?: Array<Record<string, string>>;
  actions?: Array<{
    tag?: string;
    text?: { content?: string };
    url?: string;
    type?: string;
  }>;
  behaviors?: Array<{ type?: string; default_url?: string }>;
};

/** 将飞书 lark_md 简化渲染为易读的富文本节点 */
function renderLarkMd(content: string): ReactNode[] {
  return content.split('\n').map((line, lineIdx) => {
    const tokens: ReactNode[] = [];
    const regex = /(\*\*[^*]+\*\*|<at\s+id=[^>]+>[^<]*<\/at>|\[[^\]]+\]\([^)]+\))/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(line)) !== null) {
      if (m.index > last) {
        tokens.push(line.slice(last, m.index));
      }
      const seg = m[0];
      if (seg.startsWith('**') && seg.endsWith('**')) {
        tokens.push(
          <strong key={`${lineIdx}-${m.index}`} className="font-semibold text-text-main">
            {seg.slice(2, -2)}
          </strong>,
        );
      } else if (seg.startsWith('<at')) {
        const inner = seg.replace(/^<at[^>]*>/, '').replace(/<\/at>$/, '') || '负责人';
        tokens.push(
          <span
            key={`${lineIdx}-${m.index}`}
            className="mx-0.5 inline-flex items-center rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-600"
          >
            @{inner}
          </span>,
        );
      } else if (seg.startsWith('[')) {
        const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(seg);
        if (linkMatch) {
          tokens.push(
            <a
              key={`${lineIdx}-${m.index}`}
              href={linkMatch[2]}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 text-blue-600 hover:underline"
            >
              {linkMatch[1]}
              <ExternalLink className="h-3 w-3" />
            </a>,
          );
        }
      }
      last = m.index + seg.length;
    }
    if (last < line.length) {
      tokens.push(line.slice(last));
    }
    return (
      <div key={lineIdx} className="leading-relaxed">
        {tokens.length ? tokens : '\u00A0'}
      </div>
    );
  });
}

function extractElements(card: Record<string, unknown>): CardElement[] {
  // Card JSON 2.0: body.elements；旧版 1.0: elements
  const body = card.body as { elements?: CardElement[] } | undefined;
  if (Array.isArray(body?.elements)) return body.elements;
  if (Array.isArray(card.elements)) return card.elements as CardElement[];
  return [];
}

function renderElement(el: CardElement, idx: number): ReactNode {
  if (el.tag === 'hr') {
    return <hr key={idx} className="border-border/70" />;
  }

  if (el.tag === 'table') {
    const columns = el.columns ?? [];
    const rows = el.rows ?? [];
    return (
      <div key={idx} className="overflow-x-auto rounded border border-border">
        <table className="w-full min-w-[420px] border-collapse text-left text-[11px]">
          <thead className="bg-slate-100 text-text-sub">
            <tr>
              {columns.map((col) => (
                <th key={col.name} className="whitespace-nowrap px-2 py-1.5 font-semibold">
                  {col.display_name || col.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {rows.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-slate-50">
                {columns.map((col) => {
                  const raw = row[col.name ?? ''] ?? '-';
                  return (
                    <td key={col.name} className="max-w-[160px] truncate px-2 py-1.5 text-text-main">
                      {typeof raw === 'string' && raw.includes('[')
                        ? renderLarkMd(raw)
                        : String(raw)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (el.tag === 'button') {
    const url = el.behaviors?.find((b) => b.type === 'open_url')?.default_url || '#';
    return (
      <a
        key={idx}
        href={url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
      >
        {el.text?.content || '查看详情'}
        <ExternalLink className="h-3 w-3" />
      </a>
    );
  }

  if (el.tag === 'action' && Array.isArray(el.actions)) {
    return (
      <div key={idx} className="flex flex-wrap gap-2 pt-1">
        {el.actions.map((act, aIdx) => (
          <a
            key={aIdx}
            href={act.url || '#'}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
          >
            {act.text?.content || '查看详情'}
            <ExternalLink className="h-3 w-3" />
          </a>
        ))}
      </div>
    );
  }

  const content = el.content ?? el.text?.content ?? '';
  if (!content) return null;
  return (
    <div key={idx} className="break-words rounded bg-slate-50/70 px-2.5 py-1.5">
      {renderLarkMd(content)}
    </div>
  );
}

export function FeishuCardPreview({ card }: { card: Record<string, unknown> | null | undefined }) {
  if (!card || typeof card !== 'object') {
    return (
      <div className="rounded-md border border-dashed border-border bg-white p-6 text-center text-sm text-text-hint">
        暂无卡片预览内容
      </div>
    );
  }

  const header = (card.header ?? {}) as {
    title?: { content?: string };
    subtitle?: { content?: string };
    template?: string;
  };
  const elements = extractElements(card);
  const isOrange = header.template === 'orange';

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-white shadow-sm">
      <div
        className={`px-4 py-2.5 text-sm font-semibold text-white ${
          isOrange ? 'bg-[#FF7A22]' : 'bg-[#D93026]'
        }`}
      >
        <div>{header.title?.content || '飞书消息卡片'}</div>
        {header.subtitle?.content ? (
          <div className="mt-0.5 text-xs font-normal opacity-90">{header.subtitle.content}</div>
        ) : null}
      </div>
      <div className="space-y-2.5 p-4 text-xs text-text-sub">
        {elements.map((el, idx) => renderElement(el, idx))}
      </div>
    </div>
  );
}
