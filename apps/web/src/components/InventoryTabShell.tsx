import type { ReactNode } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { ProductScopeSwitch } from '@/components/ProductScopeSwitch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

type Props = {
  title: string;
  description?: ReactNode;
  /** 页头右侧主操作（导出 / 同步等） */
  actions?: ReactNode;
  /** 快照/陈旧/同步提示，放在 ProductScope 之前 */
  status?: ReactNode;
  showProductScope?: boolean;
  /** KPI 网格（当前库存 / 未定仓） */
  kpis?: ReactNode;
  cardTitle: ReactNode;
  cardDescription?: ReactNode;
  cardHeaderRight?: ReactNode;
  /** 主 Card 内筛选工具条 */
  toolbar?: ReactNode;
  children: ReactNode;
};

/**
 * 库存查询各 Tab 统一壳层（对齐库存周转范本）：
 * PageHeader → 状态条 → ProductScope → KPI → 主 Card（标题 / 筛选 / 内容）
 */
export function InventoryTabShell({
  title,
  description,
  actions,
  status,
  showProductScope = true,
  kpis,
  cardTitle,
  cardDescription,
  cardHeaderRight,
  toolbar,
  children,
}: Props) {
  return (
    <div className="space-y-6">
      <PageHeader title={title} description={description} className="mb-0">
        {actions}
      </PageHeader>

      {status ? <div className="space-y-2">{status}</div> : null}

      {showProductScope ? <ProductScopeSwitch /> : null}

      {kpis}

      <Card>
        <CardHeader
          className={cn(
            cardHeaderRight ? 'flex flex-row items-start justify-between space-y-0 gap-4' : undefined,
          )}
        >
          <div className="space-y-1.5">
            <CardTitle>{cardTitle}</CardTitle>
            {cardDescription ? (
              <p className="text-sm font-normal text-text-sub">{cardDescription}</p>
            ) : null}
          </div>
          {cardHeaderRight}
        </CardHeader>
        {/* 与库存周转一致：CardContent p-6 保留两侧留白，主表在内容区内再套圆角边框框 */}
        <CardContent className="space-y-4">
          {toolbar}
          {children}
        </CardContent>
      </Card>
    </div>
  );
}

/** 主表外框：对齐库存周转（圆角边框 + 横向滚动，不贴 Card 左右边） */
export const inventoryTableFrameClass =
  'overflow-x-auto rounded-md border border-border bg-card';

/**
 * 主表字号 Token（scm-design）
 * - 表头 Label：14px Regular text-sub
 * - 表体 Body：14px Regular text-main
 * - 辅文 Hint：14px text-hint（不再用 text-xs 抢层级）
 */
export const inventoryTableHeadClass =
  'border-b border-border bg-muted text-left text-sm font-normal text-text-sub';

export const inventoryTableThClass = 'whitespace-nowrap p-2 font-normal';

export const inventoryTableTdClass = 'p-2 align-middle text-sm text-text-main';

export const inventoryTableTdMonoClass =
  'p-2 align-middle font-mono text-sm tabular-nums text-text-main';

export const inventoryTableHintClass = 'text-sm text-text-hint';

/** 筛选区标签 + 下拉（Label 14px） */
export const inventoryFilterLabelClass = 'space-y-1 text-sm text-text-sub';

export const inventoryFilterSelectClass =
  'flex h-9 min-w-40 rounded-md border border-input bg-card px-3 text-sm font-normal text-text-main';

/** KPI 标签 / 数值（标签走 Label，数值用数字字体） */
export const inventoryKpiLabelClass = 'text-sm font-normal text-text-sub';

export const inventoryKpiValueClass =
  'font-numeric text-2xl font-semibold tabular-nums text-text-main';