const ACTION_LABELS: Record<string, string> = {
  'auth.login': '邮箱登录',
  'auth.logout': '退出登录',
  'auth.register': '邮箱注册',
  'auth.login_failed': '登录失败',
  'auth.register_failed': '注册失败',
  'auth.feishu_login': '飞书登录',
  'auth.feishu_login_failed': '飞书登录失败',
  'user.update': '更新用户',
  'user.password_reset': '重置密码',
  'user.data_scopes.update': '更新数据范围',
  'role.create': '创建角色',
  'role.update': '更新角色',
  'role.delete': '删除角色',
  'role.menus_update': '更新角色菜单',
  'sales_forecast.generate_baseline': '生成预测基线',
  'sales_forecast.dify_single': '单品预测',
  'sales_forecast.clear_review_items': '清空复核项',
  'sales_forecast.batch_review_items': '批量复核',
  'sales_forecast.calibration_import': '导入预测校准',
  'sales_forecast.calibration_clear': '清空预测校准',
  'sales_forecast.rebuild_seasonality': '重建季节性',
  'sales_forecast.reset_all': '重置预测',
  'sales_forecast.unpublish': '取消发布预测',
  'sales_forecast.aggregate_monthly_sales': '汇总月销量',
  'sales_forecast.walkforward_backtest': '滚动回测',
  'sales_forecast.accuracy_review_queue': '准确率复核',
  'sales_forecast.accuracy_backtest': '准确率回测',
  'sales_forecast.update': '更新预测',
  'sales_forecast.promo_calendar_upsert': '更新促销日历',
  'forecast_version.create': '创建预测版本',
  'forecast_version.publish': '发布预测版本',
  'forecast_version.merge_to_published': '合并到已发布',
  'forecast_version.archive': '归档预测版本',
  'forecast_version.delete': '删除预测版本',
  'reorder_suggestion.create_from_alert': '从预警生成补货建议',
  'reorder_suggestion.refresh_from_alert': '刷新补货建议',
  'reorder_suggestion.batch_create_from_alert': '批量生成补货建议',
  'reorder_suggestion.update': '更新补货建议',
  'reorder_suggestion.batch_delete': '批量删除补货建议',
  'reorder_suggestion.delete': '删除补货建议',
  'reorder_suggestion.export_xunjie': '导出迅捷补货',
  'stock_alert.resolve': '处理缺货预警',
  'transfer_suggestion.create_from_alert': '从预警生成调拨建议',
  'transfer_suggestion.refresh_from_alert': '刷新调拨建议',
  'transfer_suggestion.update': '更新调拨建议',
  'demand_plan.calibration_import': '导入需求计划校准',
  'demand_plan.calibration_clear': '清空需求计划校准',
  'inventory_exception.update': '更新库存异常',
};

export function auditActionCodesForLabel(keyword: string): string[] {
  const q = keyword.trim();
  if (!q) return [];
  const entries = Object.entries(ACTION_LABELS);
  const exact = entries.filter(([, label]) => label === q).map(([code]) => code);
  if (exact.length) return exact;
  return entries.filter(([, label]) => label.includes(q)).map(([code]) => code);
}

const METHOD_LABELS: Record<string, string> = {
  post: '提交',
  put: '更新',
  patch: '修改',
  delete: '删除',
};

export function formatAuditAction(action: string): string {
  const known = ACTION_LABELS[action];
  if (known) return known;
  const match = /^(post|put|patch|delete)\s+(\/\S+)$/.exec(action);
  if (!match) return action;
  return `${METHOD_LABELS[match[1]] ?? match[1]} ${match[2]}`;
}

export function formatAuditResult(detail?: string | null): string | null {
  if (!detail) return null;
  try {
    const parsed = JSON.parse(detail) as { result?: unknown; status?: unknown };
    if (parsed.result === 'success') return '成功';
    if (parsed.result === 'failed') return '失败';
    if (typeof parsed.status === 'number') {
      return parsed.status >= 200 && parsed.status < 400 ? '成功' : '失败';
    }
  } catch {
    return null;
  }
  return null;
}

export function formatAuditDetail(detail?: string | null): string {
  if (!detail) return '-';
  try {
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    const entries = Object.entries(parsed).filter(([key]) => key !== 'result' && key !== 'status');
    if (!entries.length) return '-';
    return entries
      .map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
      .join(' · ');
  } catch {
    return detail;
  }
}
