import { pgTable, uuid, varchar, text, timestamp, jsonb, index } from 'drizzle-orm/pg-core';
import { users } from './auth';

export type SalesAnalyticsCubePayload = {
  meta: {
    generatedAt: string;
    dateStart: string | null;
    dateEnd: string | null;
    weekStart: string | null;
    weekEnd: string | null;
    recordCount: number;
    totalSales: number;
    sites: string[];
    depts: string[];
    categories: string[];
    platforms: string[];
    /** 项目组维度列表；有 g 字段的立方才有。 */
    projectGroups?: string[];
    scopePending?: boolean;
    note?: string;
    /**
     * 裁剪项目组之前，由全量月度序列算出的季节因子（比值）。
     * 只在读取接口上附加，不要求快照里已经存过。
     */
    seasonality?: {
      sIdx: Record<number, number>;
      peakM: number;
      troughM: number;
      strength: number;
      monthsUsed: number;
    };
  };
  months: string[];
  weeks: string[];
  data: Array<{
    s: string;
    b: string;
    c: string;
    p: string;
    /** 项目组（与主数据 project_group 同口径）；旧快照可能缺失。 */
    g?: string | null;
    v: number[];
    vw: number[];
  }>;
};

export const salesAnalyticsCubeSnapshots = pgTable(
  'sales_analytics_cube_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    status: varchar('status', { length: 20 }).notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }),
    meta: jsonb('meta').$type<SalesAnalyticsCubePayload['meta']>(),
    payload: jsonb('payload').$type<SalesAnalyticsCubePayload>(),
    payloadAccessory: jsonb('payload_accessory').$type<SalesAnalyticsCubePayload>(),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id),
  },
  (table) => ({
    statusCreatedIdx: index('sales_analytics_cube_snapshots_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
  }),
);
