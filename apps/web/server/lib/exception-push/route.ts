import { extractFieldValue } from '../../integrations/feishu-bitable.js';
import { evaluateFilter, type FilterNode } from './filter.js';

export type RouteTarget = {
  type: 'chat' | 'user';
  key: string;
  name: string;
  feishuId?: string | null;
};

export type RouteAtUser = {
  type?: string;
  name: string;
  feishuId?: string;
};

export type StaticRoutingConfig = {
  targets?: RouteTarget[];
  at?: RouteAtUser[];
};

export type ByFieldRoutingConfig = {
  field: string;
  match?: 'exact' | 'contains';
  mappings?: Array<{
    value: string;
    target: RouteTarget;
    runMode?: 'test' | 'prod' | 'disabled';
  }>;
  unmatched?: 'skip' | 'fallback';
  fallbackTarget?: RouteTarget;
};

export type RouteBranchItem = {
  id: string;
  name: string;
  filterAst?: FilterNode | null;
  targets?: RouteTarget[];
  at?: RouteAtUser[];
  cardFields?: string[];
  disabled?: boolean;
};

export type BranchRoutingConfig = {
  branches?: RouteBranchItem[];
  defaultBranchName?: string;
  defaultTargets?: RouteTarget[];
  defaultAt?: RouteAtUser[];
};

export type ResolvedRoute = {
  formalTargetKey: string;
  formalTargetName: string;
  receiveIdType: 'chat_id' | 'open_id';
  receiveId: string | null;
  unmatched: boolean;
  atNames: string[];
  atUsers?: RouteAtUser[];
  branchId?: string;
  branchName?: string;
  cardFields?: string[];
};

function targetKey(t: RouteTarget): string {
  return t.feishuId?.trim() || t.key || t.name;
}

export function resolveStaticRoute(config: StaticRoutingConfig | null | undefined): ResolvedRoute[] {
  const targets = config?.targets ?? [];
  const atUsers = config?.at ?? [];
  const atNames = atUsers.map((a) => a.name).filter(Boolean);
  if (!targets.length) {
    return [
      {
        formalTargetKey: 'unset',
        formalTargetName: '未配置目标',
        receiveIdType: 'chat_id',
        receiveId: null,
        unmatched: true,
        atNames,
        atUsers,
      },
    ];
  }
  return targets.map((t) => ({
    formalTargetKey: targetKey(t),
    formalTargetName: t.name || t.key,
    receiveIdType: t.type === 'user' ? 'open_id' : 'chat_id',
    receiveId: t.feishuId?.trim() || null,
    unmatched: !t.feishuId?.trim(),
    atNames,
    atUsers,
  }));
}

export function resolveByFieldRoute(
  row: Record<string, unknown>,
  config: ByFieldRoutingConfig | null | undefined,
): ResolvedRoute[] {
  const field = config?.field || '二级团队';
  const raw = extractFieldValue(row[field]);
  const matchMode = config?.match ?? 'exact';
  const mappings = config?.mappings ?? [];

  for (const m of mappings) {
    if (m.runMode === 'disabled') continue;
    const hit = matchMode === 'contains' ? raw.includes(m.value) : raw === m.value;
    if (!hit) continue;
    return [
      {
        formalTargetKey: targetKey(m.target),
        formalTargetName: m.target.name || m.value,
        receiveIdType: m.target.type === 'user' ? 'open_id' : 'chat_id',
        receiveId: m.target.feishuId?.trim() || null,
        unmatched: !m.target.feishuId?.trim(),
        atNames: [],
        atUsers: [],
        branchName: raw || m.value,
      },
    ];
  }

  if (config?.unmatched === 'fallback' && config.fallbackTarget) {
    const t = config.fallbackTarget;
    return [
      {
        formalTargetKey: targetKey(t),
        formalTargetName: t.name || '兜底',
        receiveIdType: t.type === 'user' ? 'open_id' : 'chat_id',
        receiveId: t.feishuId?.trim() || null,
        unmatched: !t.feishuId?.trim(),
        atNames: [],
        atUsers: [],
        branchName: raw || '兜底',
      },
    ];
  }

  return [
    {
      formalTargetKey: `unmatched:${raw || '(empty)'}`,
      formalTargetName: raw || `(空${field})`,
      receiveIdType: 'chat_id',
      receiveId: null,
      unmatched: true,
      atNames: [],
      atUsers: [],
      branchName: raw || `(空${field})`,
    },
  ];
}

export function resolveBranchRoute(
  row: Record<string, unknown>,
  config: BranchRoutingConfig | null | undefined,
): ResolvedRoute[] {
  const branches = config?.branches ?? [];
  for (const b of branches) {
    if (b.disabled) continue;
    if (evaluateFilter(row, b.filterAst ?? null)) {
      const targets = b.targets ?? [];
      const atUsers = b.at ?? [];
      const atNames = atUsers.map((a) => a.name).filter(Boolean);
      if (!targets.length) {
        return [
          {
            formalTargetKey: `branch:${b.id}:unset`,
            formalTargetName: `${b.name}（未配置群）`,
            receiveIdType: 'chat_id',
            receiveId: null,
            unmatched: true,
            atNames,
            atUsers,
            branchId: b.id,
            branchName: b.name,
            cardFields: b.cardFields,
          },
        ];
      }
      return targets.map((t) => ({
        formalTargetKey: `${b.id}:${targetKey(t)}`,
        formalTargetName: t.name || t.key,
        receiveIdType: t.type === 'user' ? 'open_id' : 'chat_id',
        receiveId: t.feishuId?.trim() || null,
        unmatched: !t.feishuId?.trim(),
        atNames,
        atUsers,
        branchId: b.id,
        branchName: b.name,
        cardFields: b.cardFields,
      }));
    }
  }

  const defaultTargets = config?.defaultTargets ?? [];
  if (!defaultTargets.length) return [];
  const defaultAt = config?.defaultAt ?? [];
  const atNames = defaultAt.map((a) => a.name).filter(Boolean);
  const defaultName = config?.defaultBranchName?.trim() || '其余兜底';

  return defaultTargets.map((t) => ({
    formalTargetKey: `default:${targetKey(t)}`,
    formalTargetName: t.name || t.key,
    receiveIdType: t.type === 'user' ? 'open_id' : 'chat_id',
    receiveId: t.feishuId?.trim() || null,
    unmatched: !t.feishuId?.trim(),
    atNames,
    atUsers: defaultAt,
    branchId: 'default',
    branchName: defaultName,
  }));
}

export function applyTestRewrite(params: {
  route: ResolvedRoute;
  globalTestMode: boolean;
  ruleRunMode: string;
  testChatId: string;
  testChatName: string;
}): {
  actualReceiveIdType: 'chat_id' | 'open_id';
  actualReceiveId: string | null;
  actualTargetName: string;
  isTestPush: boolean;
  skip: boolean;
  skipReason?: string;
} {
  const { route, globalTestMode, ruleRunMode, testChatId, testChatName } = params;
  if (ruleRunMode === 'disabled') {
    return {
      actualReceiveIdType: 'chat_id',
      actualReceiveId: null,
      actualTargetName: route.formalTargetName,
      isTestPush: true,
      skip: true,
      skipReason: 'rule_disabled',
    };
  }
  // 未绑定路由一律不发（含测试/全局测试模式），避免按字段拆群时「未匹配值」刷屏到测试群。
  // 未匹配明细仍由 runner 记入 unmatched_routes 日志汇总。
  if (route.unmatched) {
    return {
      actualReceiveIdType: route.receiveIdType,
      actualReceiveId: null,
      actualTargetName: route.formalTargetName,
      isTestPush: globalTestMode || ruleRunMode === 'test',
      skip: true,
      skipReason: 'unmatched_route',
    };
  }

  const forceTest = globalTestMode || ruleRunMode === 'test';
  if (forceTest) {
    return {
      actualReceiveIdType: 'chat_id',
      actualReceiveId: testChatId,
      actualTargetName: testChatName,
      isTestPush: true,
      skip: !testChatId,
      skipReason: testChatId ? undefined : 'missing_test_chat',
    };
  }

  if (!route.receiveId) {
    return {
      actualReceiveIdType: route.receiveIdType,
      actualReceiveId: null,
      actualTargetName: route.formalTargetName,
      isTestPush: false,
      skip: true,
      skipReason: 'missing_formal_target',
    };
  }

  return {
    actualReceiveIdType: route.receiveIdType,
    actualReceiveId: route.receiveId,
    actualTargetName: route.formalTargetName,
    isTestPush: false,
    skip: false,
  };
}
