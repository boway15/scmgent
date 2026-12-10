export const EXCEPTION_PUSH_SOURCES = {
  unmatched_warehouse: {
    key: 'unmatched_warehouse',
    tableId: 'tblGUec3JFnakZZg',
    /** 飞书默认表格视图，同步范围与多维表格展示一致 */
    viewId: 'vewvNyUKy8',
    viewName: '表格',
    label: '1.未匹配仓库',
    shortLabel: '未匹配仓库',
    orderKeyField: '订单号',
    description: '订单未能自动匹配发货仓库',
  },
  size_exception: {
    key: 'size_exception',
    tableId: 'tbl3PJULUUwNfBR2',
    /** 从「全部待处理」视图取数（含尺寸异常），不再用「仅查看尺寸异常类」 */
    viewId: 'vew7Z5PLJz',
    viewName: '全部待处理数据表格',
    label: '全部待处理-含尺寸异常',
    shortLabel: '全部待处理-含尺寸异常',
    orderKeyField: '订单号',
    description: '全部待处理（含尺寸异常），对齐飞书「全部待处理数据表格」视图；与包裹类场景分开统计',
  },
  neg_margin: {
    key: 'neg_margin',
    tableId: 'tblJEbHP9kGTTgTa',
    viewId: 'vewvNyUKy8',
    viewName: '表格',
    label: '3.负毛利',
    shortLabel: '负毛利',
    orderKeyField: '订单号',
    description: '订单毛利或毛利率异常偏低',
  },
  unmatched_logistics: {
    key: 'unmatched_logistics',
    tableId: 'tbl8mRJvEacPUNsX',
    viewId: 'vewvNyUKy8',
    viewName: '表格',
    label: '4.未匹配物流',
    shortLabel: '未匹配物流',
    orderKeyField: '订单号',
    description: '未匹配到可用物流渠道/面单',
  },
  other_exception: {
    key: 'other_exception',
    tableId: 'tbl6C3ihyyJVfzGU',
    viewId: 'vewvNyUKy8',
    viewName: '表格',
    label: '4.其他异常',
    shortLabel: '其他异常',
    orderKeyField: '订单号',
    description: '偏远地址及其他审单异常',
  },
  new_package: {
    key: 'new_package',
    tableId: 'tbl2YYhBlTnw8dB0',
    viewId: 'vewvNyUKy8',
    viewName: '表格',
    label: '5.新包裹-近7天',
    shortLabel: '新包裹',
    orderKeyField: '订单号',
    description: '近 7 天新包裹库存、换仓、自清与预售异常',
  },
  overseas_package: {
    key: 'overseas_package',
    tableId: 'tbloFXkxSA4bQml8',
    viewId: 'vew5jLs4FD',
    viewName: '最近3天',
    label: '6.海外包裹管理-近3天',
    shortLabel: '海外包裹',
    orderKeyField: '包裹号',
    description: '近 3 天海外仓推送失败与面单追踪异常',
  },
} as const;

export type ExceptionSourceKey = keyof typeof EXCEPTION_PUSH_SOURCES;

/**
 * 异常源视图整表拉取上限。
 * listAllRecords 在未指定导入类型时默认 5000；看板同步已用 2 万行，
 * 试推与定时推送必须用同一上限，否则视图超过 5000 行时会在筛选前被跳过。
 */
export const EXCEPTION_SOURCE_LIST_MAX_ROWS = 20_000;

export function exceptionSourceListOptions(viewId?: string | null): {
  displayFormulaRef: true;
  viewId?: string;
  maxRows: number;
} {
  const id = viewId?.trim();
  return {
    displayFormulaRef: true,
    viewId: id || undefined,
    maxRows: EXCEPTION_SOURCE_LIST_MAX_ROWS,
  };
}

export const EXCEPTION_SOURCE_ORDER: ExceptionSourceKey[] = [
  'size_exception',
  'unmatched_warehouse',
  'neg_margin',
  'unmatched_logistics',
  'other_exception',
  'new_package',
  'overseas_package',
];

export const SENSITIVE_CARD_FIELDS = new Set([
  '买家姓名',
  '买家留言',
  '邮箱',
  '电话',
  '地址1',
  '地址2',
  '邮编',
  '省/州',
  '市',
  '买家名称',
  '买家ID',
]);

export const DEFAULT_CARD_FIELDS = [
  '订单号',
  '包裹号',
  '平台',
  '站点',
  '仓库',
  '配送仓',
  'SKU',
  '数量',
  '二级团队',
  '异常原因',
  '失败原因',
  '包裹状态',
  '处理备注',
  '查询备注',
  '国家',
];

/** 规则引擎派生字段（提供给前端可视化选择器展示中文标签） */
export const DERIVED_FILTER_FIELDS: Array<{
  name: string;
  label: string;
  kind: 'text' | 'number' | 'bool';
  sampleValues: string[];
  sources?: ExceptionSourceKey[];
}> = [
  {
    name: '_processing_status',
    label: '处理状态（空值自动视为待处理）',
    kind: 'text',
    sampleValues: ['待处理', '处理中', '已完成'],
  },
  {
    name: '_is_locked',
    label: '是否锁定（智能判定）',
    kind: 'bool',
    sampleValues: ['true', 'false'],
    sources: ['new_package'],
  },
  {
    name: '_avail_stock_num',
    label: '区域可用库存（数值）',
    kind: 'number',
    sampleValues: [],
    sources: [
      'size_exception',
      'unmatched_warehouse',
      'neg_margin',
      'unmatched_logistics',
      'other_exception',
      'new_package',
    ],
  },
  {
    name: '_region_total_stock_num',
    label: '区域总库存（数值）',
    kind: 'number',
    sampleValues: [],
    sources: [
      'size_exception',
      'unmatched_warehouse',
      'neg_margin',
      'unmatched_logistics',
      'other_exception',
      'new_package',
    ],
  },
  {
    name: '_self_clear_stock_num',
    label: '自清可用库存（数值）',
    kind: 'number',
    sampleValues: [],
    sources: [
      'size_exception',
      'unmatched_warehouse',
      'neg_margin',
      'unmatched_logistics',
      'other_exception',
      'new_package',
    ],
  },
  {
    name: '_self_clear_total_stock_num',
    label: '自清总库存（数值）',
    kind: 'number',
    sampleValues: [],
    sources: [
      'size_exception',
      'unmatched_warehouse',
      'neg_margin',
      'unmatched_logistics',
      'other_exception',
      'new_package',
    ],
  },
  {
    name: '_qty_num',
    label: '订单数量（数值）',
    kind: 'number',
    sampleValues: [],
  },
  {
    name: '_gross_margin_num',
    label: '毛利（数值）',
    kind: 'number',
    sampleValues: [],
    sources: ['neg_margin'],
  },
  {
    name: '_other_warehouse_has_stock',
    label: '同区域他仓有货可换仓',
    kind: 'bool',
    sampleValues: ['true', 'false'],
    sources: ['new_package'],
  },
  {
    name: '_self_clear_mismatch',
    label: '自清账号与库存不一致',
    kind: 'bool',
    sampleValues: ['true', 'false'],
    sources: ['new_package'],
  },
  {
    name: '_has_in_transit',
    label: '存在在途海外仓',
    kind: 'bool',
    sampleValues: ['true', 'false'],
    // 飞书已在多张订单表加「在途海外仓」；enrich 全表计算，规则侧对订单类开放
    sources: [
      'size_exception',
      'unmatched_warehouse',
      'neg_margin',
      'unmatched_logistics',
      'other_exception',
      'new_package',
    ],
  },
];

/** 飞书「处理情况」台账：查询备注 / 最近备注 Lookup 的数据源表 */
export const PROCESSING_LEDGER_TABLE_ID = 'tblahjauy5jrgSwp';

export function getBaseTableUrl(appToken: string, tableId: string, viewId?: string | null): string {
  const base = `https://chinabestwo.feishu.cn/base/${appToken}?table=${tableId}`;
  return viewId ? `${base}&view=${viewId}` : base;
}
