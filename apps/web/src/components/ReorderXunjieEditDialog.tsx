import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { parseXunjieDraft, type XunjieDraft } from '@/lib/reorder-xunjie';

type Props = {
  open: boolean;
  skuCode: string;
  suggestedQty: number;
  warehouseCode?: string | null;
  metrics?: Record<string, unknown> | null;
  saving?: boolean;
  onClose: () => void;
  onSave: (payload: {
    suggestedQty: number;
    warehouseCode: string | null;
    xunjie: XunjieDraft;
  }) => void;
};

function NumField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="text-text-sub">{label}</span>
      <Input
        type="number"
        min={0}
        value={value ?? ''}
        onChange={(e) => {
          const raw = e.target.value.trim();
          if (!raw) {
            onChange(null);
            return;
          }
          const n = Number(raw);
          onChange(Number.isFinite(n) ? n : null);
        }}
      />
    </label>
  );
}

export function ReorderXunjieEditDialog({
  open,
  skuCode,
  suggestedQty,
  warehouseCode,
  metrics,
  saving,
  onClose,
  onSave,
}: Props) {
  const [qty, setQty] = useState(suggestedQty);
  const [draft, setDraft] = useState<XunjieDraft>(() => parseXunjieDraft(metrics));

  useEffect(() => {
    if (!open) return;
    const next = parseXunjieDraft(metrics);
    if (!next.destWarehouse.trim() && warehouseCode?.trim()) {
      next.destWarehouse = warehouseCode.trim();
    }
    setDraft(next);
    setQty(suggestedQty);
  }, [open, metrics, suggestedQty, warehouseCode]);

  if (!open) return null;

  const set = <K extends keyof XunjieDraft>(key: K, value: XunjieDraft[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-lg border border-border bg-card p-4 shadow-lg">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-text-main">编辑迅捷字段 · {skuCode}</h2>
          <Button variant="ghost" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm sm:col-span-2">
            <span className="text-text-sub">建议数量</span>
            <Input
              type="number"
              min={0}
              value={qty}
              onChange={(e) => setQty(Number(e.target.value) || 0)}
            />
          </label>
          <NumField label="亚马逊备货量" value={draft.amazonQty} onChange={(v) => set('amazonQty', v)} />
          <NumField label="Shopify" value={draft.shopifyQty} onChange={(v) => set('shopifyQty', v)} />
          <NumField label="ebay" value={draft.ebayQty} onChange={(v) => set('ebayQty', v)} />
          <NumField label="wayfair" value={draft.wayfairQty} onChange={(v) => set('wayfairQty', v)} />
          <NumField label="Walmart" value={draft.walmartQty} onChange={(v) => set('walmartQty', v)} />
          <NumField label="overstock" value={draft.overstockQty} onChange={(v) => set('overstockQty', v)} />
          <NumField label="manomano" value={draft.manomanoQty} onChange={(v) => set('manomanoQty', v)} />
          <label className="block space-y-1 text-sm sm:col-span-2">
            <span className="text-text-sub">目的仓 *</span>
            <Input
              value={draft.destWarehouse}
              onChange={(e) => set('destWarehouse', e.target.value)}
              placeholder="迅捷目的仓全称"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-text-sub">运输方式</span>
            <Input value={draft.shipMethod} onChange={(e) => set('shipMethod', e.target.value)} />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-text-sub">合同周期</span>
            <Input
              value={draft.contractDate ?? ''}
              onChange={(e) => set('contractDate', e.target.value.trim() || null)}
              placeholder="YYYY/MM/DD"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-text-sub">是否封样</span>
            <select
              className="h-9 w-full rounded-md border border-border bg-card px-2 text-sm"
              value={draft.sampleSealed}
              onChange={(e) => set('sampleSealed', e.target.value)}
            >
              <option value="是">是</option>
              <option value="否">否</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-text-sub">是否免费</span>
            <select
              className="h-9 w-full rounded-md border border-border bg-card px-2 text-sm"
              value={draft.isFree}
              onChange={(e) => set('isFree', e.target.value)}
            >
              <option value="否">否</option>
              <option value="是">是</option>
            </select>
          </label>
          <label className="block space-y-1 text-sm sm:col-span-2">
            <span className="text-text-sub">备注</span>
            <Input value={draft.remark} onChange={(e) => set('remark', e.target.value)} />
          </label>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button
            disabled={saving}
            onClick={() =>
              onSave({
                suggestedQty: qty,
                warehouseCode: draft.destWarehouse.trim() || null,
                xunjie: draft,
              })
            }
          >
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </div>
  );
}
