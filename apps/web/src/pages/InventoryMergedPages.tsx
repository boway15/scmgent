import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { DataFreshnessBanner } from '@/components/DataFreshnessBanner';
import { TabbedPage } from '@/components/TabbedPage';
import { InventoryOverviewPage } from '@/pages/InventoryOverviewPage';
import { InventoryQueryPage } from '@/pages/InventoryQueryPage';
import { TransferDetailPage } from '@/pages/TransferDetailPage';
import { ProcurementOpsPage } from '@/pages/ProcurementOpsPage';
import { InventoryPoolsPage } from '@/pages/InventoryPoolsPage';
import { InventoryUnallocatedPage } from '@/pages/InventoryUnallocatedPage';
import { SafetyStockPage } from '@/pages/SafetyStockPage';
import { LeadTimeProfilesPage } from '@/pages/LeadTimeProfilesPage';

const LEGACY_DETAIL_TABS = new Set(['pools', 'current-stock']);

/** 旧 tab=pools / current-stock → detail */
function InventoryStockLegacyTabs({ children }: { children: ReactNode }) {
  const [searchParams] = useSearchParams();
  const tab = searchParams.get('tab');
  if (tab && LEGACY_DETAIL_TABS.has(tab)) {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'detail');
    return <Navigate to={`/inventory/overview?${next.toString()}`} replace />;
  }
  return children;
}

/** 菜单「库存查询」：飞书对照 + 权威库存明细 + 源表排查 */
export function InventoryStockPage() {
  return (
    <InventoryStockLegacyTabs>
      <div className="space-y-4">
        <DataFreshnessBanner />
        <TabbedPage
          tabs={[
            { id: 'detail', label: '库存明细', group: '日常查询', render: () => <InventoryPoolsPage /> },
            { id: 'turnover', label: '库存周转', group: '日常查询', render: () => <InventoryOverviewPage /> },
            { id: 'unallocated', label: '未定仓', group: '日常查询', render: () => <InventoryUnallocatedPage /> },
            { id: 'query', label: '分仓明细', group: '源表对账', render: () => <InventoryQueryPage /> },
            {
              id: 'transfer-detail',
              label: '调拨明细',
              group: '源表对账',
              render: () => <TransferDetailPage />,
            },
            {
              id: 'procurement-ops',
              label: '全链库存',
              group: '源表对账',
              render: () => <ProcurementOpsPage />,
            },
          ]}
        />
      </div>
    </InventoryStockLegacyTabs>
  );
}

/** @deprecated 供给池已并入库存查询；保留导出以免旧 import 报错 */
export function InventorySupplyPage() {
  return <InventoryStockPage />;
}

/** 菜单「规划参数」：安全库存 + 工厂交期 */
export function PlanningParamsPage() {
  return (
    <TabbedPage
      tabs={[
        { id: 'safety', label: '安全库存', render: () => <SafetyStockPage /> },
        { id: 'lead-time', label: '工厂交期', render: () => <LeadTimeProfilesPage /> },
      ]}
    />
  );
}
