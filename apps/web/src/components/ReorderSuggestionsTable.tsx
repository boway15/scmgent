import { Link } from 'react-router-dom';
import { StickyDataTable, type StickyColumnDef } from '@/components/StickyDataTable';
import { Button } from '@/components/ui/button';
import {
  YES_NO_OPTIONS,
  emptyXunjieDraft,
  formatExpectedDeliveryDate,
  parseExpectedDeliveryDate,
  parseXunjieDraft,
  resolveExpectedDeliveryDate,
  type XunjieDraft,
} from '@/lib/reorder-xunjie';

export type ReorderSuggestionTableRow = {
  id: string;
  fulfillmentRegion?: string | null;
  platform?: string | null;
  warehouseCode?: string | null;
  skuId?: string | null;
  skuCode: string;
  merchantCode?: string | null;
  merchantName?: string | null;
  healthStatus?: string | null;
  suggestedDate: string;
  addedDate?: string | null;
  leadTimeDays?: number | null;
  coverageDays?: string | number | null;
  suggestedQty: number;
  reason?: string | null;
  metrics?: Record<string, unknown> | null;
  status: string;
  planId?: string | null;
};

export type ReorderRowDraft = {
  suggestedQty: string;
  ebayQty: string;
  wayfairQty: string;
  walmartQty: string;
  overstockQty: string;
  shopifyQty: string;
  manomanoQty: string;
  destWarehouse: string;
  shipMethod: string;
  expectedDeliveryDate: string;
  sampleSealed: string;
  isFree: string;
  remark: string;
};

const COLUMNS: StickyColumnDef[] = [
  { id: 'skuCode', label: '备货SKU' },
  { id: 'addedDate', label: '添加日期' },
  { id: 'suggestedQty', label: '亚马逊备货数量*', align: 'right' },
  { id: 'ebayQty', label: 'ebay', align: 'right' },
  { id: 'wayfairQty', label: 'wayfair', align: 'right' },
  { id: 'walmartQty', label: 'Walmart', align: 'right' },
  { id: 'overstockQty', label: 'overstock', align: 'right' },
  { id: 'shopifyQty', label: 'shopify', align: 'right' },
  { id: 'manomanoQty', label: 'manomano', align: 'right' },
  { id: 'destWarehouse', label: '目的仓', flexGrow: true },
  { id: 'shipMethod', label: '运输方式' },
  { id: 'expectedDeliveryDate', label: '合同期望交付日期' },
  { id: 'sampleSealed', label: '是否封样' },
  { id: 'isFree', label: '是否免费' },
  { id: 'remark', label: '备注', flexGrow: true },
  { id: 'actions', label: '操作', align: 'center' },
];

const FROZEN = ['skuCode', 'addedDate'];

const cellInput =
  'h-8 w-full min-w-0 rounded-md border border-border bg-card px-1.5 text-sm text-text-main';

function qtyText(value: number | null | undefined): string {
  return value == null ? '' : String(value);
}

function deliveryDraftText(
  row: ReorderSuggestionTableRow,
  draft: Pick<XunjieDraft, 'expectedDeliveryDate'>,
): string {
  const resolved = resolveExpectedDeliveryDate(draft, row.leadTimeDays, row.addedDate ?? row.suggestedDate);
  return formatExpectedDeliveryDate(resolved);
}

export function draftFromRow(row: ReorderSuggestionTableRow): ReorderRowDraft {
  const draft = parseXunjieDraft(row.metrics);
  const resolved =
    resolveExpectedDeliveryDate(draft, row.leadTimeDays, row.addedDate ?? row.suggestedDate) ?? '';
  return {
    suggestedQty: String(row.suggestedQty ?? 0),
    ebayQty: qtyText(draft.ebayQty),
    wayfairQty: qtyText(draft.wayfairQty),
    walmartQty: qtyText(draft.walmartQty),
    overstockQty: qtyText(draft.overstockQty),
    shopifyQty: qtyText(draft.shopifyQty),
    manomanoQty: qtyText(draft.manomanoQty),
    destWarehouse: draft.destWarehouse.trim() || row.warehouseCode?.trim() || '',
    shipMethod: draft.shipMethod || '海运',
    expectedDeliveryDate: resolved,
    sampleSealed: draft.sampleSealed || '是',
    isFree: draft.isFree || '是',
    remark: draft.remark,
  };
}

export function sameReorderDraft(a: ReorderRowDraft, b: ReorderRowDraft): boolean {
  return (Object.keys(a) as Array<keyof ReorderRowDraft>).every((key) => a[key] === b[key]);
}

function parseQty(value: string): number | null {
  const raw = value.trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export function draftToXunjie(draft: ReorderRowDraft): {
  suggestedQty: number;
  warehouseCode: string | null;
  xunjie: XunjieDraft;
} {
  const dest = draft.destWarehouse.trim();
  const deliveryRaw = draft.expectedDeliveryDate.trim();
  const delivery = parseExpectedDeliveryDate(deliveryRaw) ?? (deliveryRaw || null);
  const xunjie = emptyXunjieDraft({
    ebayQty: parseQty(draft.ebayQty),
    wayfairQty: parseQty(draft.wayfairQty),
    walmartQty: parseQty(draft.walmartQty),
    overstockQty: parseQty(draft.overstockQty),
    shopifyQty: parseQty(draft.shopifyQty),
    manomanoQty: parseQty(draft.manomanoQty),
    destWarehouse: dest,
    shipMethod: draft.shipMethod.trim() || '海运',
    expectedDeliveryDate: delivery,
    sampleSealed: draft.sampleSealed || '是',
    isFree: draft.isFree || '是',
    remark: draft.remark,
  });
  return {
    suggestedQty: parseQty(draft.suggestedQty) ?? 0,
    warehouseCode: dest || null,
    xunjie,
  };
}

type Props = {
  items: ReorderSuggestionTableRow[];
  drafts: Record<string, ReorderRowDraft>;
  onDraftChange: (id: string, patch: Partial<ReorderRowDraft>) => void;
  onDelete?: (id: string) => void;
  deletingId?: string | null;
  getWidth: (columnId: string) => number;
  onResizeStart: (
    columnId: string,
    event: Pick<PointerEvent, 'clientX' | 'preventDefault' | 'stopPropagation'>,
  ) => void;
  emptyLabel?: string;
  layoutKey?: string | number;
};

export function ReorderSuggestionsTable({
  items,
  drafts,
  onDraftChange,
  onDelete,
  deletingId,
  getWidth,
  onResizeStart,
  emptyLabel = '暂无建议，点击上方「运行补货预测」生成',
  layoutKey,
}: Props) {
  return (
    <StickyDataTable
      columns={COLUMNS}
      items={items}
      rowKey={(row) => row.id}
      frozenColumnIds={FROZEN}
      getWidth={getWidth}
      onResizeStart={onResizeStart}
      emptyLabel={emptyLabel}
      layoutKey={layoutKey}
      renderCell={(item, columnId) => {
        const draft = drafts[item.id] ?? draftFromRow(item);
        const set = (patch: Partial<ReorderRowDraft>) => onDraftChange(item.id, patch);

        switch (columnId) {
          case 'skuCode':
            return item.skuId ? (
              <Link
                to={`/inventory/planning/${item.skuId}`}
                className="font-mono text-primary hover:underline"
                onClick={(e) => e.stopPropagation()}
              >
                {item.skuCode}
              </Link>
            ) : (
              <span className="font-mono text-text-main">{item.skuCode}</span>
            );
          case 'addedDate':
            return (
              <span className="font-numeric tabular-nums text-text-main" title="写入当天，不能修改">
                {item.addedDate?.replaceAll('-', '/') ?? '—'}
              </span>
            );
          case 'suggestedQty':
            return (
              <input
                className={`${cellInput} text-right font-numeric`}
                inputMode="numeric"
                value={draft.suggestedQty}
                onChange={(e) => set({ suggestedQty: e.target.value })}
              />
            );
          case 'ebayQty':
          case 'wayfairQty':
          case 'walmartQty':
          case 'overstockQty':
          case 'shopifyQty':
          case 'manomanoQty':
            return (
              <input
                className={`${cellInput} text-right font-numeric`}
                inputMode="numeric"
                value={draft[columnId]}
                onChange={(e) => set({ [columnId]: e.target.value })}
              />
            );
          case 'destWarehouse':
            return (
              <input
                className={cellInput}
                value={draft.destWarehouse}
                placeholder="目的仓"
                onChange={(e) => set({ destWarehouse: e.target.value })}
              />
            );
          case 'shipMethod':
            return (
              <input
                className={cellInput}
                value={draft.shipMethod}
                onChange={(e) => set({ shipMethod: e.target.value })}
              />
            );
          case 'expectedDeliveryDate':
            return (
              <input
                className={`${cellInput} font-numeric`}
                placeholder="yyyy/MM/DD"
                title={
                  item.leadTimeDays
                    ? `默认：添加日 + 工厂交货周期 ${item.leadTimeDays} 天`
                    : '按 yyyy/MM/DD 填写'
                }
                value={
                  draft.expectedDeliveryDate.includes('-')
                    ? formatExpectedDeliveryDate(draft.expectedDeliveryDate)
                    : draft.expectedDeliveryDate || deliveryDraftText(item, parseXunjieDraft(item.metrics))
                }
                onChange={(e) => set({ expectedDeliveryDate: e.target.value })}
                onBlur={(e) => {
                  const parsed = parseExpectedDeliveryDate(e.target.value.trim());
                  if (parsed?.match(/^\d{4}-\d{2}-\d{2}$/)) {
                    set({ expectedDeliveryDate: formatExpectedDeliveryDate(parsed) });
                  }
                }}
              />
            );
          case 'sampleSealed':
            return (
              <select
                className={cellInput}
                value={draft.sampleSealed || '是'}
                onChange={(e) => set({ sampleSealed: e.target.value })}
              >
                {YES_NO_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            );
          case 'isFree':
            return (
              <select
                className={cellInput}
                value={draft.isFree || '是'}
                onChange={(e) => set({ isFree: e.target.value })}
              >
                {YES_NO_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            );
          case 'remark':
            return (
              <input
                className={cellInput}
                value={draft.remark}
                onChange={(e) => set({ remark: e.target.value })}
              />
            );
          case 'actions':
            return onDelete ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-destructive hover:text-destructive"
                disabled={deletingId === item.id}
                onClick={() => onDelete(item.id)}
              >
                {deletingId === item.id ? '删除中…' : '删除'}
              </Button>
            ) : null;
          default:
            return null;
        }
      }}
    />
  );
}