import { lazy, type ComponentType } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AppLayout } from '@/layouts/AppLayout';
import { RequireAuth } from '@/components/RequireAuth';
import { LoginPage } from '@/pages/LoginPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { LegacyTabRedirect } from '@/components/TabbedPage';
import { ImportLegacyRedirect } from '@/components/import/ImportLegacyRedirect';
import { HomeRedirect } from '@/components/HomeRedirect';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { LEGACY_ROUTE_REDIRECTS } from '@/lib/legacy-routes';

function lazyPage(loader: () => Promise<Record<string, ComponentType>>, name: string) {
  return lazy(async () => {
    const mod = await loader();
    const page = mod[name];
    if (!page) throw new Error(`页面模块缺少导出：${name}`);
    return { default: page };
  });
}

const DashboardPage = lazyPage(() => import('@/pages/DashboardPage'), 'DashboardPage');
const InventoryStockPage = lazyPage(() => import('@/pages/InventoryMergedPages'), 'InventoryStockPage');
const PlanningParamsPage = lazyPage(() => import('@/pages/InventoryMergedPages'), 'PlanningParamsPage');
const PlanningDashboardPage = lazyPage(
  () => import('@/pages/PlanningDashboardPage'),
  'PlanningDashboardPage',
);
const SkuPlanningEntryPage = lazyPage(() => import('@/pages/SkuPlanningEntryPage'), 'SkuPlanningEntryPage');
const SkuInventoryPlanningPage = lazyPage(
  () => import('@/pages/SkuInventoryPlanningPage'),
  'SkuInventoryPlanningPage',
);
const AlertsPage = lazyPage(() => import('@/pages/AlertsPage'), 'AlertsPage');
const ReorderSuggestionsPage = lazyPage(
  () => import('@/pages/ReorderSuggestionsPage'),
  'ReorderSuggestionsPage',
);
const TransferSuggestionsPage = lazyPage(
  () => import('@/pages/TransferSuggestionsPage'),
  'TransferSuggestionsPage',
);
const PmcListPage = lazyPage(() => import('@/pages/PmcListPage'), 'PmcListPage');
const PurchaseTrackingPage = lazyPage(() => import('@/pages/PurchaseTrackingPage'), 'PurchaseTrackingPage');
const ShipmentsPage = lazyPage(() => import('@/pages/ShipmentsPage'), 'ShipmentsPage');
const BulkStockRequestPage = lazyPage(() => import('@/pages/ProcurementPages'), 'BulkStockRequestPage');
const ProcurementFollowUpPage = lazyPage(
  () => import('@/pages/ProcurementPages'),
  'ProcurementFollowUpPage',
);
const PmcDetailPage = lazyPage(() => import('@/pages/PmcDetailPage'), 'PmcDetailPage');
const ProductMasterPage = lazyPage(() => import('@/pages/ProductMasterPage'), 'ProductMasterPage');
const SalesHistoryPage = lazyPage(() => import('@/pages/SalesHistoryPage'), 'SalesHistoryPage');
const SalesForecastListPage = lazyPage(() => import('@/pages/SalesForecastListPage'), 'SalesForecastListPage');
const DemandPlanPilotPage = lazyPage(() => import('@/pages/DemandPlanPilotPage'), 'DemandPlanPilotPage');
const DemandPlanDetailPage = lazyPage(() => import('@/pages/DemandPlanDetailPage'), 'DemandPlanDetailPage');
const SalesForecastVersionDetailPage = lazyPage(
  () => import('@/pages/SalesForecastVersionDetailPage'),
  'SalesForecastVersionDetailPage',
);
const SalesAnalyticsPage = lazyPage(() => import('@/pages/SalesAnalyticsPage'), 'SalesAnalyticsPage');
const InventorySalesAnalyticsPage = lazyPage(
  () => import('@/pages/InventorySalesAnalyticsPage'),
  'InventorySalesAnalyticsPage',
);
const QcReinspectionPage = lazyPage(() => import('@/pages/QcReinspectionPage'), 'QcReinspectionPage');
const FobSettlementListPage = lazyPage(
  () => import('@/pages/FobSettlementListPage'),
  'FobSettlementListPage',
);
const FobSettlementDetailPage = lazyPage(
  () => import('@/pages/FobSettlementDetailPage'),
  'FobSettlementDetailPage',
);
const ExceptionOrderPushPage = lazyPage(
  () => import('@/pages/ExceptionOrderPushPage'),
  'ExceptionOrderPushPage',
);
const AiChatPage = lazyPage(() => import('@/pages/AiChatPage'), 'AiChatPage');
const HelpCenterPage = lazyPage(() => import('@/pages/HelpCenterPage'), 'HelpCenterPage');
const UsersPage = lazyPage(() => import('@/pages/UsersPage'), 'UsersPage');
const ProjectGroupsPage = lazyPage(() => import('@/pages/ProjectGroupsPage'), 'ProjectGroupsPage');
const RoleMenusPage = lazyPage(() => import('@/pages/RoleMenusPage'), 'RoleMenusPage');
const AuditLogsPage = lazyPage(() => import('@/pages/AuditLogsPage'), 'AuditLogsPage');
const SystemTasksPage = lazyPage(() => import('@/pages/SystemTasksPage'), 'SystemTasksPage');
const DownloadsPage = lazyPage(() => import('@/pages/DownloadsPage'), 'DownloadsPage');
const RuleCenterPage = lazyPage(() => import('@/pages/RuleCenterPage'), 'RuleCenterPage');
const RegionMappingPage = lazyPage(() => import('@/pages/RegionMappingPage'), 'RegionMappingPage');
const NewsIntelPage = lazyPage(() => import('@/pages/NewsIntelPage'), 'NewsIntelPage');
const CsReplyQualityPage = lazyPage(() => import('@/pages/CsReplyQualityPage'), 'CsReplyQualityPage');

export function AppRouter() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<AppLayout />}>
          <Route index element={<HomeRedirect />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="inventory/overview" element={<InventoryStockPage />} />
          <Route
            path="inventory/query"
            element={<LegacyTabRedirect to="/inventory/overview" tab="query" />}
          />
          <Route
            path="inventory/procurement-ops"
            element={<LegacyTabRedirect to="/inventory/overview" tab="procurement-ops" />}
          />
          <Route
            path="inventory/pools"
            element={<LegacyTabRedirect to="/inventory/overview" tab="detail" />}
          />
          <Route
            path="inventory/unallocated"
            element={<LegacyTabRedirect to="/inventory/overview" tab="unallocated" />}
          />
          <Route path="inventory/planning-dashboard" element={<PlanningDashboardPage />} />
          <Route path="inventory/data-issues" element={<Navigate to="/inventory/planning-dashboard" replace />} />
          <Route path="inventory/planning" element={<SkuPlanningEntryPage />} />
          <Route path="inventory/planning/:skuId" element={<SkuInventoryPlanningPage />} />
          <Route
            path="inventory/lead-time"
            element={<LegacyTabRedirect to="/inventory/safety" tab="lead-time" />}
          />
          <Route path="inventory/safety" element={<PlanningParamsPage />} />
          <Route path="inventory/alerts" element={<AlertsPage />} />
          <Route path="pmc/suggestions" element={<ReorderSuggestionsPage />} />
          <Route path="pmc/transfer-suggestions" element={<TransferSuggestionsPage />} />
          <Route path="pmc/list" element={<PmcListPage />} />
          <Route path="pmc/tracking" element={<PurchaseTrackingPage />} />
          <Route path="pmc/shipments" element={<ShipmentsPage />} />
          <Route path="procurement/bulk-stock" element={<BulkStockRequestPage />} />
          <Route path="procurement/follow-up" element={<ProcurementFollowUpPage />} />
          <Route path="pmc/drafts" element={<Navigate to="/pmc/tracking" replace />} />
          <Route path="pmc/:id" element={<PmcDetailPage />} />
          <Route path="data/products" element={<ProductMasterPage />} />
          <Route path="data/import" element={<ImportLegacyRedirect />} />
          <Route path="data/sales" element={<SalesHistoryPage />} />
          <Route path="data/forecast" element={<SalesForecastListPage />} />
          <Route path="data/demand-plan" element={<DemandPlanPilotPage />} />
          <Route path="data/demand-plan/:id" element={<DemandPlanDetailPage />} />
          <Route path="data/forecast/strategy" element={<Navigate to="/data/forecast?tab=strategy" replace />} />
          <Route path="data/forecast/:versionId" element={<SalesForecastVersionDetailPage />} />
          <Route path="data/sales-analytics" element={<SalesAnalyticsPage />} />
          <Route path="data/inventory-sales-analytics" element={<InventorySalesAnalyticsPage />} />
          <Route path="pmc/import" element={<Navigate to="/pmc/list?import=1" replace />} />
          <Route path="reorder/suggestions" element={<Navigate to="/pmc/suggestions" replace />} />
          <Route path="reorder/forecast" element={<Navigate to="/data/forecast" replace />} />
          <Route path="reorder/drafts" element={<Navigate to="/pmc/tracking" replace />} />
          <Route path="quality/reinspection" element={<QcReinspectionPage />} />
          <Route path="logistics/fob-settlement" element={<FobSettlementListPage />} />
          <Route
            path="logistics/fob-fee-rules"
            element={<Navigate to="/logistics/fob-settlement?tab=rules" replace />}
          />
          <Route path="logistics/fob-settlement/:id" element={<FobSettlementDetailPage />} />
          <Route path="logistics/exception-push" element={<ExceptionOrderPushPage />} />
          <Route path="ai/chat" element={<AiChatPage />} />
          <Route path="help" element={<HelpCenterPage />} />
          <Route path="system/users" element={<UsersPage />} />
          <Route path="system/project-groups" element={<ProjectGroupsPage />} />
          <Route path="system/roles" element={<RoleMenusPage />} />
          <Route path="system/logs" element={<AuditLogsPage />} />
          <Route path="system/tasks" element={<SystemTasksPage />} />
          <Route path="downloads" element={<DownloadsPage />} />
          <Route path="system/rules" element={<RuleCenterPage />} />
          <Route path="system/region-mapping" element={<RegionMappingPage />} />
          <Route path="intel/news" element={<NewsIntelPage />} />
          <Route path="cs/quality" element={<CsReplyQualityPage />} />
          <Route path="system/menus" element={<Navigate to="/system/roles" replace />} />
          {Object.entries(LEGACY_ROUTE_REDIRECTS).map(([from, to]) => {
            const routePath = from.replace(/^\//, '');
            return (
              <Route key={from} path={routePath} element={<Navigate to={to} replace />} />
            );
          })}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
