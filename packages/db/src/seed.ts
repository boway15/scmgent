import { eq } from 'drizzle-orm';
import 'dotenv/config';
import { db } from './client';
import { roles, menus, roleMenus, users } from './schema/auth';
import { hashPassword } from './password';
import { seedFobFeeRules } from './seed-fob-rules';
import { seedFobServiceProviders } from './seed-fob-service-providers';

const ROLE_SEEDS = [
  { code: 'super_admin', name: '超级管理员', description: '管理角色/菜单/用户', isSystem: true },
  { code: 'pending', name: '待分配', description: '注册或首次飞书登录默认角色，无菜单权限', isSystem: true },
  { code: 'pmc_planner', name: 'PMC 计划员', description: '管理 PMC 计划', isSystem: true },
  { code: 'warehouse', name: '仓库员', description: '录入库存/出入库', isSystem: true },
  { code: 'purchaser', name: '采购员', description: '管理采购/补货', isSystem: true },
  { code: 'viewer', name: '只读查看', description: '只读访问', isSystem: true },
];

type MenuSeed = {
  code: string;
  name: string;
  icon?: string;
  path?: string;
  sortOrder: number;
  isLeaf: boolean;
  children?: MenuSeed[];
};

const MENU_SEEDS: MenuSeed[] = [
  {
    code: 'inventory',
    name: '库存运营',
    icon: 'Package',
    sortOrder: 10,
    isLeaf: false,
    children: [
      {
        code: 'inventory.planning_dashboard',
        name: '库存看板',
        path: '/inventory/planning-dashboard',
        sortOrder: 10,
        isLeaf: true,
      },
      { code: 'inventory.alert', name: '库存概览', path: '/inventory/alerts', sortOrder: 20, isLeaf: true },
      {
        code: 'data.inventory_sales_analytics',
        name: '存销分析',
        path: '/data/inventory-sales-analytics',
        sortOrder: 25,
        isLeaf: true,
      },
      { code: 'inventory.overview', name: '库存查询', path: '/inventory/overview', sortOrder: 30, isLeaf: true },
      { code: 'inventory.safety', name: '规划参数', path: '/inventory/safety', sortOrder: 90, isLeaf: true },
    ],
  },
  {
    code: 'data',
    name: '数据预测',
    icon: 'TrendingUp',
    sortOrder: 15,
    isLeaf: false,
    children: [
      {
        code: 'data.sales_analytics',
        name: '趋势看板',
        path: '/data/sales-analytics',
        sortOrder: 10,
        isLeaf: true,
      },
      { code: 'data.forecast', name: '销售预测', path: '/data/forecast', sortOrder: 20, isLeaf: true },
      {
        code: 'data.demand_plan',
        name: '需求计划-周',
        path: '/data/demand-plan',
        sortOrder: 30,
        isLeaf: true,
      },
      { code: 'data.sales', name: '销售历史', path: '/data/sales', sortOrder: 40, isLeaf: true },
      { code: 'data.products', name: '商品主数据', path: '/data/products', sortOrder: 50, isLeaf: true },
    ],
  },
  {
    code: 'supply',
    name: '采购补货',
    icon: 'Truck',
    sortOrder: 20,
    isLeaf: false,
    children: [
      { code: 'pmc.suggestion', name: '备货建议', path: '/pmc/suggestions', sortOrder: 10, isLeaf: true },
      {
        code: 'pmc.transfer_suggestion',
        name: '调拨建议',
        path: '/pmc/transfer-suggestions',
        sortOrder: 11,
        isLeaf: true,
      },
      {
        code: 'procurement.bulk_stock',
        name: '大件备货申请',
        path: '/procurement/bulk-stock',
        sortOrder: 50,
        isLeaf: true,
      },
      {
        code: 'procurement.follow_up',
        name: '采购跟单',
        path: '/procurement/follow-up',
        sortOrder: 60,
        isLeaf: true,
      },
    ],
  },
  {
    code: 'quality',
    name: '质检验货',
    icon: 'ClipboardCheck',
    sortOrder: 24,
    isLeaf: false,
    children: [
      {
        code: 'quality.reinspection',
        name: '二次验货',
        path: '/quality/reinspection',
        sortOrder: 10,
        isLeaf: true,
      },
    ],
  },
  {
    code: 'logistics',
    name: '物流订单',
    icon: 'Ship',
    sortOrder: 26,
    isLeaf: false,
    children: [
      {
        code: 'logistics.fob_settlement',
        name: 'FOB 分账',
        icon: 'Receipt',
        path: '/logistics/fob-settlement',
        sortOrder: 10,
        isLeaf: true,
      },
      {
        code: 'logistics.exception_push',
        name: '异常订单',
        path: '/logistics/exception-push',
        sortOrder: 20,
        isLeaf: true,
      },
    ],
  },
  {
    code: 'assistant',
    name: '智能助手',
    icon: 'Bot',
    sortOrder: 40,
    isLeaf: false,
    children: [
      { code: 'ai.chat', name: '知识问答', path: '/ai/chat', sortOrder: 10, isLeaf: true },
      { code: 'intel.news', name: '跨境资讯', path: '/intel/news', sortOrder: 20, isLeaf: true },
      { code: 'cs.quality', name: '客服回复评分', path: '/cs/quality', sortOrder: 30, isLeaf: true },
    ],
  },
  {
    code: 'help',
    name: '帮助中心',
    icon: 'HelpCircle',
    path: '/help',
    sortOrder: 90,
    isLeaf: true,
  },
  {
    code: 'downloads',
    name: '下载中心',
    icon: 'Download',
    path: '/downloads',
    sortOrder: 95,
    isLeaf: true,
  },
  {
    code: 'system',
    name: '系统设置',
    icon: 'Settings',
    sortOrder: 100,
    isLeaf: false,
    children: [
      { code: 'system.users', name: '用户管理', path: '/system/users', sortOrder: 10, isLeaf: true },
      {
        code: 'system.project_groups',
        name: '项目组',
        path: '/system/project-groups',
        sortOrder: 15,
        isLeaf: true,
      },
      { code: 'system.roles', name: '角色与菜单', path: '/system/roles', sortOrder: 20, isLeaf: true },
      { code: 'system.tasks', name: '定时任务', path: '/system/tasks', sortOrder: 30, isLeaf: true },
      { code: 'system.logs', name: '操作日志', icon: 'ScrollText', path: '/system/logs', sortOrder: 40, isLeaf: true },
      {
        code: 'system.region_mapping',
        name: '区域映射',
        path: '/system/region-mapping',
        sortOrder: 45,
        isLeaf: true,
      },
    ],
  },
];

/** 已合并到其他菜单的废弃项，seed 时清理（先子后父） */
const DEPRECATED_MENU_CODES = [
  'pmc.import',
  'pmc.drafts',
  'reorder',
  'reorder.suggestion',
  'reorder.forecast',
  'reorder.drafts',
  'system.menus',
  'logistics.fob_fee_rules',
  'compliance.overview',
  'compliance.skus',
  'compliance',
  'data.import',
  'data.forecast.strategy',
  'data.layered_forecast',
  'inventory.planning',
  'inventory.query',
  'inventory.procurement_ops',
  'inventory.unallocated',
  'inventory.pools',
  'inventory.lead_time',
  'pmc',
  'procurement',
  'cs',
  'ai',
  'intel',
  // 2026-10 减法：PMC 写流程停用（下单在迅捷 ERP），经营看板下线；恢复时移回 MENU_SEEDS
  'dashboard',
  'pmc.list',
  'pmc.tracking',
  'pmc.shipments',
  'data.region_mapping',
  // 2026-11 减法：产品成本核算（采购成本分析）下线
  'procurement.costing',
  // 2026-11 减法：数据问题队列无业务跟进，菜单下线；表保留
  'inventory.data_issues',
];

const SUPPLY_MENU_CODES = [
  'supply',
  'pmc.suggestion',
  'pmc.transfer_suggestion',
  'procurement.bulk_stock',
  'procurement.follow_up',
] as const;

const QUALITY_MENU_CODES = ['quality', 'quality.reinspection'] as const;

const LOGISTICS_MENU_CODES = [
  'logistics',
  'logistics.fob_settlement',
  'logistics.exception_push',
] as const;

const ASSISTANT_MENU_CODES = ['assistant', 'ai.chat', 'cs.quality', 'intel.news'] as const;

const DATA_MENU_CODES = [
  'data',
  'data.sales_analytics',
  'data.products',
  'data.sales',
  'data.forecast',
] as const;

const INVENTORY_MENU_CODES = [
  'inventory',
  'inventory.planning_dashboard',
  'inventory.alert',
  'data.inventory_sales_analytics',
  'inventory.overview',
  'inventory.safety',
] as const;

const ROLE_MENU_CODES: Record<string, string[]> = {
  super_admin: [
    ...INVENTORY_MENU_CODES,
    ...SUPPLY_MENU_CODES,
    ...QUALITY_MENU_CODES,
    ...LOGISTICS_MENU_CODES,
    ...DATA_MENU_CODES,
    'data.demand_plan',
    ...ASSISTANT_MENU_CODES,
    'help',
    'downloads',
    'system',
    'system.users',
    'system.project_groups',
    'system.roles',
    'system.logs',
    'system.tasks',
    'system.region_mapping',
  ],
  pmc_planner: [
    ...INVENTORY_MENU_CODES,
    'supply',
    'pmc.suggestion',
    'pmc.transfer_suggestion',
    'procurement.bulk_stock',
    ...QUALITY_MENU_CODES,
    ...LOGISTICS_MENU_CODES,
    ...DATA_MENU_CODES,
    'data.demand_plan',
    'assistant',
    'ai.chat',
    'cs.quality',
    'help',
    'downloads',
    'system.region_mapping',
  ],
  warehouse: [
    'inventory',
    'inventory.overview',
    'inventory.alert',
    'data.inventory_sales_analytics',
    ...LOGISTICS_MENU_CODES,
    ...DATA_MENU_CODES,
    'assistant',
    'ai.chat',
    'cs.quality',
    'help',
    'downloads',
    'system.region_mapping',
  ],
  purchaser: [
    ...INVENTORY_MENU_CODES,
    ...SUPPLY_MENU_CODES,
    ...QUALITY_MENU_CODES,
    ...LOGISTICS_MENU_CODES,
    ...DATA_MENU_CODES,
    'assistant',
    'ai.chat',
    'cs.quality',
    'help',
    'downloads',
    'system.region_mapping',
  ],
  viewer: [
    'inventory',
    'inventory.planning_dashboard',
    'inventory.overview',
    'data.inventory_sales_analytics',
    'supply',
    'pmc.suggestion',
    'pmc.transfer_suggestion',
    'procurement.bulk_stock',
    'procurement.follow_up',
    ...QUALITY_MENU_CODES,
    ...LOGISTICS_MENU_CODES,
    ...DATA_MENU_CODES.filter((code) => code !== 'data.products'),
    'assistant',
    'ai.chat',
    'cs.quality',
    'help',
    'downloads',
    'system.region_mapping',
  ],
};

async function removeMenuTreeByCode(code: string) {
  const [menu] = await db.select({ id: menus.id }).from(menus).where(eq(menus.code, code)).limit(1);
  if (!menu) return;

  const children = await db
    .select({ id: menus.id, code: menus.code })
    .from(menus)
    .where(eq(menus.parentId, menu.id));

  for (const child of children) {
    await removeMenuTreeByCode(child.code);
  }

  await db.delete(roleMenus).where(eq(roleMenus.menuId, menu.id));
  await db.delete(menus).where(eq(menus.id, menu.id));
  console.log(`Removed deprecated menu: ${code}`);
}

async function removeDeprecatedMenus() {
  // 先删子菜单再删父菜单（按路径深度倒序，避免 parent_id 外键冲突）
  const sorted = [...DEPRECATED_MENU_CODES].sort(
    (a, b) => b.split('.').length - a.split('.').length,
  );
  for (const code of sorted) {
    await removeMenuTreeByCode(code);
  }
}

async function seedMenus(items: MenuSeed[], parentId?: string): Promise<Map<string, string>> {
  const codeToId = new Map<string, string>();

  for (const item of items) {
    const values = {
      code: item.code,
      name: item.name,
      icon: item.icon,
      path: item.path,
      parentId: parentId ?? null,
      sortOrder: item.sortOrder,
      isLeaf: item.isLeaf,
    };

    const [existing] = await db
      .select({ id: menus.id })
      .from(menus)
      .where(eq(menus.code, item.code))
      .limit(1);

    let menuId: string | undefined;
    if (existing) {
      await db.update(menus).set(values).where(eq(menus.id, existing.id));
      menuId = existing.id;
    } else {
      const [inserted] = await db.insert(menus).values(values).returning({ id: menus.id });
      menuId = inserted?.id;
    }

    if (!menuId) continue;
    codeToId.set(item.code, menuId);

    if (item.children?.length) {
      const childMap = await seedMenus(item.children, menuId);
      childMap.forEach((id, code) => codeToId.set(code, id));
    }
  }

  return codeToId;
}

async function main() {
  console.log('Seeding roles...');
  const roleIdByCode = new Map<string, string>();

  for (const role of ROLE_SEEDS) {
    const [row] = await db
      .insert(roles)
      .values(role)
      .onConflictDoNothing({ target: roles.code })
      .returning({ id: roles.id });

    const roleId =
      row?.id ??
      (await db.select({ id: roles.id }).from(roles).where(eq(roles.code, role.code)).limit(1))[0]?.id;

    if (roleId) roleIdByCode.set(role.code, roleId);
  }

  console.log('Cleaning deprecated menus...');
  await removeDeprecatedMenus();

  console.log('Seeding menus...');
  const menuIdByCode = await seedMenus(MENU_SEEDS);

  console.log('Seeding role menus...');
  for (const [roleCode, menuCodes] of Object.entries(ROLE_MENU_CODES)) {
    const roleId = roleIdByCode.get(roleCode);
    if (!roleId) continue;

    for (const menuCode of menuCodes) {
      const menuId = menuIdByCode.get(menuCode);
      if (!menuId) continue;

      await db
        .insert(roleMenus)
        .values({ roleId, menuId })
        .onConflictDoNothing({ target: [roleMenus.roleId, roleMenus.menuId] });
    }
  }

  const adminRoleId = roleIdByCode.get('super_admin');
  const bootstrapPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD?.trim();
  if (adminRoleId) {
    const existing = await db.select().from(users).where(eq(users.email, 'admin@scm.local')).limit(1);
    if (!existing.length) {
      await db.insert(users).values({
        name: '系统管理员',
        email: 'admin@scm.local',
        roleId: adminRoleId,
        isActive: true,
        ...(bootstrapPassword ? { passwordHash: hashPassword(bootstrapPassword) } : {}),
      });
      console.log('Created default admin user: admin@scm.local');
    } else if (bootstrapPassword) {
      const forceSync = process.env.BOOTSTRAP_ADMIN_PASSWORD_FORCE === 'true';
      if (!existing[0].passwordHash || forceSync) {
        await db
          .update(users)
          .set({ passwordHash: hashPassword(bootstrapPassword) })
          .where(eq(users.email, 'admin@scm.local'));
        console.log(
          forceSync
            ? 'Synced bootstrap password for admin@scm.local'
            : 'Set bootstrap password for admin@scm.local',
        );
      }
    }
  }

  console.log('Seeding FOB fee allocation rules...');
  await seedFobFeeRules();

  console.log('Seeding FOB service providers...');
  await seedFobServiceProviders();

  console.log('Seed completed.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
