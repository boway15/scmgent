import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Calendar } from 'lucide-react';
import { StickyDataTable, type StickyColumnDef } from '@/components/StickyDataTable';
import { Button } from '@/components/ui/button';
import {
  YES_NO_OPTIONS,
  emptyXunjieDraft,
  fallbackStockingRemark,
  formatDemandGateFlags,
  formatExpectedDeliveryDate,
  parseExpectedDeliveryDate,
  parseXunjieDraft,
  resolveExpectedDeliveryDate,
  totalDraftQty,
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
  generatedAt?: string | null;
  leadTimeDays?: number | null;
  coverageDays?: string | number | null;
  totalLeadDays?: number | null;
  suggestedQty: number;
  reason?: string | null;
  metrics?: Record<string, unknown> | null;
  status: string;
  planId?: string | null;
  exportedAt?: string | null;
  needsManualConfirm?: boolean;
  demandGateFlags?: string[];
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

const FROZEN_LEFT = ['select', 'skuCode'];
const FROZEN_RIGHT = ['actions'];

const cellInput =
  'h-8 w-full min-w-0 rounded-md border border-border bg-card px-1.5 text-sm text-text-main';
const cellInputError =
  'h-8 w-full min-w-0 rounded-md border border-destructive bg-destructive/5 px-1.5 text-sm text-text-main';

function qtyText(value: number | null | undefined): string {
  return value == null ? '' : String(value);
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
    expectedDeliveryDate: resolved ? formatExpectedDeliveryDate(resolved) : '',
    sampleSealed: draft.sampleSealed || '是',
    isFree: draft.isFree || '是',
    remark: draft.remark.trim()
      ? draft.remark
      : fallbackStockingRemark({
          reason: row.reason,
          fulfillmentRegion: row.fulfillmentRegion,
          platform: row.platform,
        }),
  };
}

export function recommendedQtyOf(row: Pick<ReorderSuggestionTableRow, 'suggestedQty' | 'metrics'>): number {
  const raw = row.metrics?.recommendedQty;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) {
    return Math.round(Number(raw));
  }
  return row.suggestedQty ?? 0;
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

export type ReorderWarehouseOption = {
  code: string;
  name: string;
  zoneLabel?: string | null;
};

type Props = {
  items: ReorderSuggestionTableRow[];
  drafts: Record<string, ReorderRowDraft>;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onDraftChange: (id: string, patch: Partial<ReorderRowDraft>) => void;
  onDelete?: (id: string) => void;
  onInspect?: (row: ReorderSuggestionTableRow) => void;
  deletingId?: string | null;
  warehouses?: ReorderWarehouseOption[];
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
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onDraftChange,
  onDelete,
  onInspect,
  deletingId,
  warehouses = [],
  getWidth,
  onResizeStart,
  emptyLabel = '暂无备货建议，请从库存概览勾选后加入',
  layoutKey,
}: Props) {
  const allSelected = items.length > 0 && items.every((row) => selectedIds.has(row.id));
  const someSelected = items.some((row) => selectedIds.has(row.id));

  const columns: StickyColumnDef[] = useMemo(
    () => [
      {
        id: 'select',
        label: '选择',
        align: 'center',
        header: (
          <input
            type="checkbox"
            aria-label="全选当前页"
            className="h-4 w-4 accent-primary"
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = someSelected && !allSelected;
            }}
            onChange={onToggleSelectAll}
          />
        ),
      },
      { id: 'skuCode', label: '备货SKU' },
      { id: 'addedDate', label: '添加日期' },
      { id: 'recommendedQty', label: '总建议备货数', align: 'right' },
      { id: 'currentQty', label: '当前备货数', align: 'right' },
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
    ],
    [allSelected, someSelected, onToggleSelectAll],
  );

  return (
    <StickyDataTable
      columns={columns}
      items={items}
      rowKey={(row) => row.id}
      frozenColumnIds={FROZEN_LEFT}
      frozenRightColumnIds={FROZEN_RIGHT}
      getWidth={getWidth}
      onResizeStart={onResizeStart}
      emptyLabel={emptyLabel}
      layoutKey={layoutKey}
      renderCell={(item, columnId) => {
        const draft = drafts[item.id] ?? draftFromRow(item);
        const set = (patch: Partial<ReorderRowDraft>) => onDraftChange(item.id, patch);
        const totalQty = totalDraftQty(draft);
        const qtyInvalid = totalQty <= 0;
        const warehouseEmpty = !draft.destWarehouse.trim();

        switch (columnId) {
          case 'select':
            return (
              <input
                type="checkbox"
                aria-label={`选择 ${item.skuCode}`}
                className="h-4 w-4 accent-primary"
                checked={selectedIds.has(item.id)}
                onChange={() => onToggleSelect(item.id)}
              />
            );
          case 'skuCode':
            return (
              <div className="flex items-center gap-1.5 truncate">
                {item.skuId ? (
                  <Link
                    to={`/inventory/planning/${item.skuId}`}
                    className="truncate font-mono text-primary hover:underline"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {item.skuCode}
                  </Link>
                ) : (
                  <span className="truncate font-mono text-text-main">{item.skuCode}</span>
                )}
                {item.needsManualConfirm ? (
                  <span
                    className="shrink-0 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-800"
                    title={formatDemandGateFlags(item.demandGateFlags ?? item.metrics?.demandGateFlags)}
                  >
                    需复核
                  </span>
                ) : null}
              </div>
            );
          case 'recommendedQty': {
            const recommended = recommendedQtyOf(item);
            return (
              <span
                className="font-numeric tabular-nums text-text-main"
                title="加入或刷新时，库存概览给出的建议备货总量。修改各平台数量不会改变它"
              >
                {recommended.toLocaleString('zh-CN')}
              </span>
            );
          }
          case 'currentQty':
            return (
              <span
                className={`font-numeric tabular-nums ${
                  totalQty !== recommendedQtyOf(item) ? 'font-medium text-primary' : 'text-text-main'
                }`}
                title="亚马逊与各平台备货数量的合计，随表格编辑实时变化"
              >
                {totalQty.toLocaleString('zh-CN')}
              </span>
            );
          case 'addedDate':
            return (
              <div className="flex items-center gap-1 font-numeric tabular-nums text-text-main">
                <span
                  title={
                    item.generatedAt
                      ? `添加时间 ${new Date(item.generatedAt).toLocaleString('zh-CN', { hour12: false })}，不能修改`
                      : '写入当天，不能修改'
                  }
                >
                  {item.addedDate?.replaceAll('-', '/') ?? '—'}
                </span>
                {item.status === 'accepted' ? (
                  <span
                    className="shrink-0 rounded bg-emerald-100 px-1 py-0.5 text-[10px] font-medium text-emerald-800"
                    title={
                      item.exportedAt
                        ? `导出时间：${new Date(item.exportedAt).toLocaleString('zh-CN')}`
                        : '已导出迅捷'
                    }
                  >
                    已导出
                  </span>
                ) : null}
              </div>
            );
          case 'suggestedQty':
            return (
              <input
                className={`${qtyInvalid ? cellInputError : cellInput} text-right font-numeric`}
                inputMode="numeric"
                value={draft.suggestedQty}
                title={qtyInvalid ? '亚马逊或各平台备货数量至少一项大于 0' : undefined}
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
          case 'destWarehouse': {
            const known = warehouses.some((wh) => wh.code === draft.destWarehouse);
            return (
              <select
                className={warehouseEmpty ? cellInputError : cellInput}
                value={draft.destWarehouse}
                title={warehouseEmpty ? '请选择目的仓' : draft.destWarehouse}
                onChange={(e) => set({ destWarehouse: e.target.value })}
              >
                <option value="">选择目的仓</option>
                {!known && draft.destWarehouse ? (
                  <option value={draft.destWarehouse}>{draft.destWarehouse}</option>
                ) : null}
                {warehouses.map((wh) => (
                  <option key={wh.code} value={wh.code}>
                    {wh.zoneLabel ? `${wh.code}（${wh.zoneLabel}）` : wh.code}
                  </option>
                ))}
              </select>
            );
          }
          case 'shipMethod':
            return (
              <input
                className={cellInput}
                value={draft.shipMethod}
                onChange={(e) => set({ shipMethod: e.target.value })}
              />
            );
          case 'expectedDeliveryDate': {
            const isoVal = parseExpectedDeliveryDate(draft.expectedDeliveryDate) ?? '';
            const validIso = /^\d{4}-\d{2}-\d{2}$/.test(isoVal) ? isoVal : '';
            return (
              <div className="relative flex items-center">
                <input
                  className={`${cellInput} pr-8 font-numeric`}
                  placeholder={item.leadTimeDays ? 'yyyy/MM/DD' : '未设工厂交期'}
                  title={
                    item.leadTimeDays
                      ? `默认：添加日 + 工厂交货周期 ${item.leadTimeDays} 天。也可点右侧日历选择`
                      : '可手填 yyyy/MM/DD，或点右侧日历选择'
                  }
                  value={draft.expectedDeliveryDate}
                  onChange={(e) => set({ expectedDeliveryDate: e.target.value })}
                  onBlur={(e) => {
                    const parsed = parseExpectedDeliveryDate(e.target.value.trim());
                    if (parsed && /^\d{4}-\d{2}-\d{2}$/.test(parsed)) {
                      set({ expectedDeliveryDate: formatExpectedDeliveryDate(parsed) });
                    }
                  }}
                />
                <button
                  type="button"
                  className="absolute right-0.5 flex h-7 w-7 items-center justify-center rounded text-text-hint hover:bg-muted hover:text-text-main"
                  title="选择日期"
                  aria-label="选择合同期望交付日期"
                  onClick={(event) => {
                    const picker = event.currentTarget.querySelector('input');
                    if (!picker) return;
                    if (typeof picker.showPicker === 'function') {
                      try {
                        picker.showPicker();
                        return;
                      } catch {
                        // 浏览器拒绝时退回原生点击
                      }
                    }
                    picker.click();
                  }}
                >
                  <Calendar className="h-3.5 w-3.5" />
                  <input
                    type="date"
                    tabIndex={-1}
                    className="pointer-events-none absolute h-px w-px opacity-0"
                    value={validIso}
                    onChange={(e) => {
                      if (e.target.value) {
                        set({ expectedDeliveryDate: formatExpectedDeliveryDate(e.target.value) });
                      }
                    }}
                  />
                </button>
              </div>
            );
          }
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
                title={draft.remark}
                onChange={(e) => set({ remark: e.target.value })}
              />
            );
          case 'actions':
            return (
              <div className="flex items-center justify-center gap-1">
                {onInspect ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-1.5 text-xs text-primary hover:text-primary"
                    onClick={() => onInspect(item)}
                  >
                    详情
                  </Button>
                ) : null}
                {onDelete ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-1.5 text-xs text-destructive hover:text-destructive"
                    disabled={deletingId === item.id}
                    onClick={() => onDelete(item.id)}
                  >
                    {deletingId === item.id ? '删…' : '删除'}
                  </Button>
                ) : null}
              </div>
            );
          default:
            return null;
        }
      }}
    />
  );
}
