/** 与 deploy/cron/crontab 对齐的可手动触发任务目录 */
export type ScheduledTask = {
  id: string;
  name: string;
  path: string;
  cron: string;
  cronLabel: string;
  description: string;
};

export const SCHEDULED_TASKS: ScheduledTask[] = [
  {
    id: 'procurement_ops_pull',
    name: '全链库存飞书拉取',
    path: '/api/tasks/procurement-ops-pull',
    cron: '0 6 * * *',
    cronLabel: '每天 06:00',
    description: '从飞书多维表格同步全链库存日快照（tblWUnYLwD8UATAS）',
  },
  {
    id: 'stock_alert',
    name: '库存概览更新',
    path: '/api/tasks/stock-alert',
    cron: '0 7 * * *',
    cronLabel: '已停用（原每天 07:00）',
    description: '扫描库存并生成缺货预警。手动触发后在后台执行；定时已并入每日流水线',
  },
  {
    id: 'inventory_query_pull',
    name: '库存查询飞书拉取',
    path: '/api/tasks/inventory-query-pull',
    cron: '20 7 * * *',
    cronLabel: '每天 07:20',
    description: '从飞书多维表格同步库存查询分仓明细快照',
  },
  {
    id: 'transfer_detail_pull',
    name: '调拨明细飞书拉取',
    path: '/api/tasks/transfer-detail-pull',
    cron: '30 7 * * *',
    cronLabel: '每天 07:30',
    description: '按视图 vewnE7iSY4 同步调拨明细快照（已上架保留可查，不计入权威在途）',
  },
  {
    id: 'stock_position_build',
    name: '库存事实表构建',
    path: '/api/tasks/stock-position-build',
    cron: '50 8 * * *',
    cronLabel: '随每日流水线 08:50',
    description: '按阶段×位置发布 stock_position_daily（权威+对照）；主路径在流水线内',
  },
  {
    id: 'inventory_turnover_pull',
    name: '库存周转飞书拉取',
    path: '/api/tasks/inventory-turnover-pull',
    cron: '40 7 * * *',
    cronLabel: '每天 07:40',
    description: '从飞书同步 SKU 周转相关信息，供库存总览使用',
  },
  {
    id: 'sales_daily_feishu_pull',
    name: '销量飞书拉取',
    path: '/api/tasks/sales-daily-feishu-pull',
    cron: '35 8 * * *',
    cronLabel: '每天 08:35',
    description: '从飞书产品销售报表-长表同步近 3 日销量：新行插入，已有行覆盖，供当天预测使用',
  },
  {
    id: 'daily_inventory_pipeline',
    name: '每日库存流水线',
    path: '/api/tasks/daily-inventory-pipeline',
    cron: '50 8 * * *',
    cronLabel: '每天 08:50',
    description:
      '后台执行：三池批次同步 → 库存事实表 → 库存健康重算（不写备货建议）→ 缺货/时间轴预警 → 飞书 digest',
  },
  {
    id: 'inventory_sales_cube_rebuild',
    name: '存销分析 Cube 重建',
    path: '/api/tasks/inventory-sales-cube-rebuild',
    cron: '50 8 * * *',
    cronLabel: '仅手动触发 / 随日流水线内联（勿单独 crontab）',
    description:
      '周转可用时重建 SKU×仓存销分析行表；未发布则跳过并保留上一 ready。主路径是每日库存流水线 08:50 内联 step；勿单独与 08:50 流水线并行挂 crontab，仅供运维手动补跑',
  },
  {
    id: 'news_ingest',
    name: '新闻情报采集',
    path: '/api/tasks/news-ingest',
    cron: '0 8 * * *',
    cronLabel: '已停用（原每天 08:00）',
    description: 'RSS 抓取、正文提取与飞书归档。定时已关闭；模块不再使用，必要时仍可手动触发',
  },
  {
    id: 'procurement_bulk_stock_pull',
    name: '大件备货飞书拉取',
    path: '/api/tasks/procurement-bulk-stock-pull',
    cron: '5 8 * * *',
    cronLabel: '每天 08:05',
    description: '从飞书拉取大件备货需求列表',
  },
  {
    id: 'procurement_follow_up_pull',
    name: '采购跟单飞书拉取',
    path: '/api/tasks/procurement-follow-up-pull',
    cron: '25 8 * * *',
    cronLabel: '每天 08:25',
    description: '从飞书拉取采购跟单列表',
  },
  {
    id: 'qc_reinspection_sync',
    name: '二次验货同步',
    path: '/api/tasks/qc-reinspection-sync',
    cron: '30 8 * * *',
    cronLabel: '每天 08:30',
    description:
      '按采购跟进「二次验货」视图同步；采购单号+SKU+需求单号+调拨单号已存在则只更新，不新增',
  },
  {
    id: 'replenishment_forecast',
    name: '库存健康重算',
    path: '/api/tasks/replenishment-forecast',
    cron: '0 9 * * 1',
    cronLabel: '已并入每日流水线，不写备货建议',
    description:
      '重算库存健康与安全库存，不再生成备货建议。备货清单只从库存概览加入；勿再单独挂 crontab',
  },
  {
    id: 'download_jobs_cleanup',
    name: '下载中心清理',
    path: '/api/tasks/download-jobs-cleanup',
    cron: '15 3 * * *',
    cronLabel: '每天 03:15',
    description: '清空超过 15 天有效期的下载记录与文件，并收尾超时任务',
  },
  {
    id: 'sales_history_maintenance',
    name: '销售历史维护',
    path: '/api/tasks/sales-history-maintenance',
    cron: '30 3 * * 0',
    cronLabel: '每周日 03:30',
    description: '销量月表全量重聚合 + 日表超期滚动裁剪，防止日表无限膨胀',
  },
];

export const TASK_NAME_LABELS: Record<string, string> = {
  stock_alert: '库存概览更新',
  procurement_ops_pull: '全链库存飞书拉取',
  inventory_query_pull: '库存查询飞书拉取',
  transfer_detail_pull: '调拨明细飞书拉取',
  stock_position_build: '库存事实表构建',
  stock_position_compare: '库存事实表对比',
  inventory_turnover_pull: '库存周转飞书拉取',
  news_ingest: '新闻情报采集',
  procurement_bulk_stock_pull: '大件备货飞书拉取',
  procurement_follow_up_pull: '采购跟单飞书拉取',
  qc_reinspection_sync: '二次验货同步',
  replenishment_forecast: '库存健康重算',
  download_jobs_cleanup: '下载中心清理',
  purchase_follow_up: '采购跟单提醒',
  exception_order_push: '异常订单飞书推送',
  inventory_exception_scan: '库存异常扫描',
  inventory_data_issue_scan: '库存数据问题扫描',
  daily_inventory_pipeline: '每日库存流水线',
  supply_lot_sync: '三池批次同步',
  forecast_accuracy: '预测准确率计算',
  forecast_accuracy_backtest: '预测准确率批量回测',
  forecast_baseline: '预测基线生成',
  sales_history_maintenance: '销售历史维护',
  sales_daily_feishu_pull: '销量飞书拉取',
  inventory_sales_cube_rebuild: '存销分析 Cube 重建',
  procurement_bulk_stock_push: '备货需求飞书推送',
  procurement_follow_up_push: '采购跟单飞书推送',
};
