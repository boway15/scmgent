import { Link } from 'react-router-dom';
import {
  groupLotsByPool,
  poolGroupEarliestAvailableAt,
  poolGroupQtySum,
  type PoolLotGroup,
} from '@/lib/inventory-pools-sku-drawer';
import { formatPlanningWarehouseLabel } from '@/lib/inventory-planning-glossary';
import type { SupplyLotRow } from '@/lib/api';
import { cn } from '@/lib/utils';

const POOL_IDS = ['local', 'in_transit', 'overseas'] as const;

function shareSourceLabel(sourceId: string | null): string | null {
  if (!sourceId) return null;
  if (
    sourceId.includes('avail-share') ||
    sourceId.includes('transit-share') ||
    sourceId.includes('prod-share')
  ) {
    return '占比拆仓';
  }
  if (sourceId.endsWith('#share')) return '仓由占比推定';
  return null;
}

/** 调拨目的仓常被解析为仓区码；与 overseas 抽屉一致拆成仓区 / 仓库 */
const ZONE_CODE_LIKE =
  /^(US-|CA-|UK-|PLATFORM-|RETURN-|DOMESTIC-|OCEAN-|UNKNOWN$|DE$)/i;

function transitZoneLabel(lot: SupplyLotRow): string {
  if (lot.warehouseCode === 'OVERSEAS' || lot.warehouseCode === 'UNASSIGNED') return '—';
  if (lot.zoneCode?.trim()) return lot.zoneCode.trim();
  if (ZONE_CODE_LIKE.test(lot.warehouseCode)) return lot.warehouseCode;
  return '—';
}

function transitWarehouseLabel(lot: SupplyLotRow): string {
  if (lot.warehouseCode === 'OVERSEAS' || lot.warehouseCode === 'UNASSIGNED') {
    return formatPlanningWarehouseLabel('OVERSEAS');
  }
  const zone =
    lot.zoneCode?.trim() || (ZONE_CODE_LIKE.test(lot.warehouseCode) ? lot.warehouseCode : '');
  if (zone && lot.warehouseCode === zone) return '—';
  if (ZONE_CODE_LIKE.test(lot.warehouseCode)) return '—';
  return lot.warehouseCode || '—';
}

/** 表头/表体：文本左对齐，数量右对齐；三表数量均在末列以便竖向对齐 */
export const poolLotThText = 'px-3 py-2 text-left text-sm font-normal text-text-sub';
export const poolLotThQty = 'px-3 py-2 text-right text-sm font-normal text-text-sub';
export const poolLotTdSub = 'px-3 py-2 text-left text-sm text-text-sub';
export const poolLotTdMono = 'px-3 py-2 text-left font-mono text-sm text-text-sub';
export const poolLotTdQty = 'px-3 py-2 text-right font-numeric text-sm tabular-nums text-text-main';

/** 共用列宽：在途/海外仓区·仓库起点一致；三表数量列同宽贴右 */
const COL_ZONE = 'w-[14%]';
const COL_WAREHOUSE = 'w-[28%]';
const COL_QTY = 'w-[12%]';
const COL_DATE = 'w-[18%]';
const COL_DOC = 'w-[28%]';
const COL_LOCAL_DOC = 'w-[40%]';
const COL_LOCAL_READY = 'w-[24%]';
const COL_LOCAL_QTY = 'w-[18%]';
const COL_OVERSEAS_WH = 'w-[74%]';

export function PoolLotTableHead({ pool }: { pool: 'local' | 'in_transit' | 'overseas' }) {
  if (pool === 'overseas') {
    return (
      <tr>
        <th className={poolLotThText}>仓区</th>
        <th className={poolLotThText}>仓库</th>
        <th className={poolLotThQty}>数量</th>
      </tr>
    );
  }
  if (pool === 'in_transit') {
    return (
      <tr>
        <th className={poolLotThText}>仓区</th>
        <th className={poolLotThText}>仓库</th>
        <th className={poolLotThText}>到货日期</th>
        <th className={poolLotThText}>调拨单号</th>
        <th className={poolLotThQty}>数量</th>
      </tr>
    );
  }
  return (
    <tr>
      <th className={poolLotThText}>采购跟单需求单号</th>
      <th className={poolLotThText}>货好时间</th>
      <th className={poolLotThQty}>未调拨数量</th>
      <th className={poolLotThQty} title="国内工厂库存">
        未入库数量
      </th>
    </tr>
  );
}

export function PoolLotRow({
  lot,
  pool,
}: {
  lot: SupplyLotRow;
  pool: 'local' | 'in_transit' | 'overseas';
}) {
  if (pool === 'overseas') {
    return (
      <tr className="border-b border-border/60 last:border-0">
        <td className={poolLotTdSub}>{lot.zoneCode || '未知'}</td>
        <td className={poolLotTdSub}>
          {formatPlanningWarehouseLabel(lot.warehouseCode) || '—'}
        </td>
        <td className={poolLotTdQty}>{lot.qty}</td>
      </tr>
    );
  }

  if (pool === 'in_transit') {
    const shareLabel = shareSourceLabel(lot.sourceId);
    return (
      <tr className="border-b border-border/60 last:border-0">
        <td className={poolLotTdSub}>{transitZoneLabel(lot)}</td>
        <td className={poolLotTdSub}>
          {transitWarehouseLabel(lot)}
          {shareLabel ? (
            <span className="ml-1 text-sm text-text-hint">{shareLabel}</span>
          ) : null}
        </td>
        <td className={poolLotTdMono}>{lot.availableAt || '—'}</td>
        <td className={poolLotTdMono}>{lot.sourceDocNo || '—'}</td>
        <td className={poolLotTdQty}>{lot.qty}</td>
      </tr>
    );
  }

  return (
    <tr className="border-b border-border/60 last:border-0">
      <td className={poolLotTdMono}>{lot.sourceDocNo || '—'}</td>
      <td className={poolLotTdMono}>{lot.shipReadyAt || '—'}</td>
      <td className={poolLotTdQty}>{lot.untransferredQty ?? '—'}</td>
      <td className={poolLotTdQty}>{lot.unreceivedQty ?? '—'}</td>
    </tr>
  );
}

export type SupplyPoolSectionMeta = {
  total: number;
  truncated: boolean;
  listSummaryQty?: number | null;
};

type SupplyPoolSectionsProps = {
  grouped: PoolLotGroup[];
  /** 各池 total / 截断信息，与 POOL_IDS 顺序对齐；可省略 */
  metaByPool?: Partial<Record<(typeof POOL_IDS)[number], SupplyPoolSectionMeta>>;
  timelineHref?: string;
  className?: string;
};

/** 国内未发 → 在途 → 海外库存 三段批次表（库存明细 / 存销抽屉共用） */
export function SupplyPoolSections({
  grouped,
  metaByPool,
  timelineHref,
  className,
}: SupplyPoolSectionsProps) {
  return (
    <div className={cn('space-y-6', className)}>
      {grouped.map((group) => {
        const meta = metaByPool?.[group.id];
        const poolTotal = meta?.total ?? group.lots.length;
        const truncated = Boolean(meta?.truncated);
        const listSummaryQty = meta?.listSummaryQty ?? null;
        const qtySum = poolGroupQtySum(group.lots);
        const headerQty =
          truncated && listSummaryQty != null && listSummaryQty > 0 ? listSummaryQty : qtySum;
        const earliest = poolGroupEarliestAvailableAt(group.lots);

        return (
          <section key={group.id}>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-text-main">{group.label}</h3>
              <p className="text-xs text-text-hint">
                {headerQty} 件 · {truncated ? poolTotal : group.lots.length} 批
                {truncated ? (
                  <span className="ml-2 text-amber-700">
                    （明细仅前 {group.lots.length} 批）
                  </span>
                ) : null}
                {earliest ? (
                  <span className="ml-2 font-mono">最近可售 {earliest}</span>
                ) : group.lots.length > 0 ? (
                  <span className="ml-2 text-amber-700">日期待补</span>
                ) : null}
              </p>
            </div>

            {group.lots.length === 0 ? (
              listSummaryQty != null && listSummaryQty > 0 ? (
                <p className="rounded-md bg-muted/20 px-3 py-2 text-sm text-text-sub">
                  列表合计 {listSummaryQty} 件；当前条件下未加载到批次行
                  {timelineHref ? (
                    <>
                      ，请
                      <Link to={timelineHref} className="mx-1 text-primary hover:underline">
                        打开时间轴
                      </Link>
                      查看完整明细。
                    </>
                  ) : (
                    '。'
                  )}
                </p>
              ) : (
                <p className="rounded-md bg-muted/20 px-3 py-2 text-sm text-text-sub">暂无</p>
              )
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="min-w-full table-fixed text-sm">
                  <colgroup>
                    {group.id === 'overseas' ? (
                      <>
                        <col className={COL_ZONE} />
                        <col className={COL_OVERSEAS_WH} />
                        <col className={COL_QTY} />
                      </>
                    ) : group.id === 'in_transit' ? (
                      <>
                        <col className={COL_ZONE} />
                        <col className={COL_WAREHOUSE} />
                        <col className={COL_DATE} />
                        <col className={COL_DOC} />
                        <col className={COL_QTY} />
                      </>
                    ) : (
                      <>
                        <col className={COL_LOCAL_DOC} />
                        <col className={COL_LOCAL_READY} />
                        <col className={COL_LOCAL_QTY} />
                        <col className={COL_LOCAL_QTY} />
                      </>
                    )}
                  </colgroup>
                  <thead className="border-b border-border bg-muted">
                    <PoolLotTableHead pool={group.id} />
                  </thead>
                  <tbody>
                    {group.lots.map((lot) => (
                      <PoolLotRow key={lot.id} lot={lot} pool={group.id} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {truncated && group.lots.length > 0 ? (
              <p className="mt-2 text-xs text-amber-700">
                仅展示前 {group.lots.length} 条（该类别共 {poolTotal} 条）。
              </p>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

export { groupLotsByPool, POOL_IDS };
