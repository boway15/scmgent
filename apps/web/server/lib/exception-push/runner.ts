import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  db,
  exceptionOrderSnapshots,
  exceptionPushLedger,
  exceptionPushLogs,
  exceptionPushRules,
  exceptionPushSettings,
  exceptionSourceSyncStates,
} from '@scm/db';
import {
  listAllRecords,
  searchAllRecords,
  type BitableRecord,
} from '../../integrations/feishu-bitable.js';
import { sendFeishuMessage } from '../../integrations/feishu.js';
import { buildProcessingRemarkIndex, buildStockIndex, enrichExceptionRow } from './enrich.js';
import {
  evaluateFilter,
  matchRulesFirstMatch,
  matchRulesIndependent,
  type FilterNode,
} from './filter.js';
import {
  buildExceptionPushCard,
  type AggregationConfig,
  type AggregationMode,
  type CardTemplateConfig,
} from './card.js';
import {
  applyTestRewrite,
  resolveBranchRoute,
  resolveByFieldRoute,
  resolveStaticRoute,
  type BranchRoutingConfig,
  type ByFieldRoutingConfig,
  type ResolvedRoute,
  type RouteAtUser,
  type StaticRoutingConfig,
} from './route.js';
import { isLedgerInCooldown, isRuleDue } from './schedule.js';
import {
  buildExceptionSourceSearchFilter,
  shouldSearchExceptionSource,
} from './search-filter.js';
import {
  EXCEPTION_PUSH_SOURCES,
  exceptionSourceListOptions,
  getBaseTableUrl,
  PROCESSING_LEDGER_TABLE_ID,
  type ExceptionSourceKey,
} from './sources.js';

export type ExceptionPushRunOptions = {
  dryRun?: boolean;
  force?: boolean;
  ruleCodes?: string[];
  ruleIds?: string[];
  triggerMode?: 'cron' | 'manual' | 'dry_run';
  taskRunId?: string | null;
  /** true = 跳过冷却检查（用于单条规则测试发卡片） */
  ignoreCooldown?: boolean;
};

type RuleRow = typeof exceptionPushRules.$inferSelect;

type BucketKey = string;

type Bucket = {
  rule: RuleRow;
  branchName?: string;
  formalTargetKey: string;
  formalTargetName: string;
  receiveIdType: 'chat_id' | 'open_id';
  receiveId: string;
  isTestPush: boolean;
  cardFields?: string[];
  atUsers: RouteAtUser[];
  lines: Array<{ orderKey: string; fields: Record<string, unknown>; rowUrl?: string }>;
};

function orderKeyFor(sourceKey: string, row: Record<string, unknown>): string {
  const meta = EXCEPTION_PUSH_SOURCES[sourceKey as ExceptionSourceKey];
  const primary = meta?.orderKeyField ?? '订单号';
  const a = String(row[primary] ?? '').trim();
  if (a) return a;
  const b = String(row['订单号'] ?? '').trim();
  if (b) return b;
  const c = String(row['包裹号'] ?? '').trim();
  if (c) return c;
  return String(row._record_id ?? '');
}

async function loadSettings() {
  const [row] = await db.select().from(exceptionPushSettings).limit(1);
  if (!row) throw new Error('exception_push_settings missing; run migration 0167');
  return row;
}

async function fetchTableCached(
  cache: Map<string, BitableRecord[]>,
  appToken: string,
  tableId: string,
  viewId?: string | null,
  searchFilter?: ReturnType<typeof buildExceptionSourceSearchFilter>,
): Promise<BitableRecord[]> {
  const key = `${tableId}:${viewId ?? ''}:${searchFilter ? JSON.stringify(searchFilter) : ''}`;
  if (cache.has(key)) return cache.get(key)!;
  if (searchFilter) {
    try {
      const rows = await searchAllRecords(appToken, tableId, searchFilter, {
        displayFormulaRef: true,
        maxRows: exceptionSourceListOptions(viewId).maxRows,
      });
      cache.set(key, rows);
      return rows;
    } catch (err) {
      console.warn(
        `[exception-push] filtered search failed for ${tableId}, falling back to view list:`,
        err,
      );
    }
  }
  try {
    const rows = await listAllRecords(
      appToken,
      tableId,
      undefined,
      exceptionSourceListOptions(viewId),
    );
    cache.set(key, rows);
    return rows;
  } catch (err) {
    console.error(`[exception-push] fetch table ${tableId} failed:`, err);
    cache.set(key, []);
    throw err;
  }
}

function resolveRoutesForRule(
  row: Record<string, unknown>,
  routingMode: string,
  routingConfig: unknown,
): ResolvedRoute[] {
  if (routingMode === 'branches') {
    return resolveBranchRoute(row, routingConfig as BranchRoutingConfig);
  }
  if (routingMode === 'by_field') {
    return resolveByFieldRoute(row, routingConfig as ByFieldRoutingConfig);
  }
  return resolveStaticRoute(routingConfig as StaticRoutingConfig);
}

export async function runExceptionOrderPush(options: ExceptionPushRunOptions = {}) {
  const settings = await loadSettings();
  const dryRun = Boolean(options.dryRun);
  const triggerMode = options.triggerMode ?? (dryRun ? 'dry_run' : 'cron');
  const now = new Date();

  let rules = await db.select().from(exceptionPushRules);
  if (options.ruleIds?.length) {
    rules = rules.filter((r) => options.ruleIds!.includes(r.id));
  } else if (options.ruleCodes?.length) {
    rules = rules.filter((r) => options.ruleCodes!.includes(r.code));
  } else {
    rules = rules.filter((r) => r.runMode !== 'disabled');
  }

  const dueRules = options.force
    ? rules
    : rules.filter((r) =>
        isRuleDue({
          scheduleType: r.scheduleType,
          scheduleConfig: (r.scheduleConfig ?? {}) as Record<string, unknown>,
          lastRunAt: r.lastRunAt,
          now,
        }),
      );

  if (!dueRules.length) {
    return {
      dryRun,
      ruleCount: 0,
      pushedGroups: 0,
      orderCount: 0,
      unmatchedCount: 0,
      errors: [] as string[],
      preview: [] as unknown[],
      unmatched: [] as unknown[],
    };
  }

  const tableCache = new Map<string, BitableRecord[]>();
  const selfClearAccounts = Array.isArray(settings.selfClearAccounts)
    ? (settings.selfClearAccounts as string[])
    : [];

  let stockIndex: Map<string, Map<string, Map<string, number>>> | undefined;
  const needsStock = dueRules.some((r) => r.sourceTableKey === 'new_package');
  if (needsStock) {
    try {
      const invKey = 'tbl4mLG9Xv6lN2UY:stock';
      let inv = tableCache.get(invKey);
      if (!inv) {
        inv = await listAllRecords(settings.baseAppToken, 'tbl4mLG9Xv6lN2UY', undefined, {
          displayFormulaRef: true,
          maxRows: 50_000,
        });
        tableCache.set(invKey, inv);
      }
      stockIndex = buildStockIndex(inv);
    } catch (err) {
      console.warn('[exception-push] inventory index skipped:', err);
    }
  }

  let processingRemarksByOrder: Map<string, string> | undefined;
  try {
    const ledgerKey = `${PROCESSING_LEDGER_TABLE_ID}:ledger`;
    let ledger = tableCache.get(ledgerKey);
    if (!ledger) {
      ledger = await listAllRecords(settings.baseAppToken, PROCESSING_LEDGER_TABLE_ID, undefined, {
        displayFormulaRef: true,
        maxRows: 50_000,
      });
      tableCache.set(ledgerKey, ledger);
    }
    processingRemarksByOrder = buildProcessingRemarkIndex(ledger);
  } catch (err) {
    console.warn('[exception-push] processing ledger skipped:', err);
  }

  const bySource = new Map<string, RuleRow[]>();
  for (const rule of dueRules) {
    const list = bySource.get(rule.sourceTableKey) ?? [];
    list.push(rule);
    bySource.set(rule.sourceTableKey, list);
  }

  const buckets = new Map<BucketKey, Bucket>();
  const unmatched: Array<{ ruleCode: string; ruleName: string; orderKey: string; reason: string }> =
    [];
  const errors: string[] = [];
  const touchedRuleIds = new Set<string>();
  /** 每条到期规则的命中/冷却/未绑定统计，用于「空跑也写日志」 */
  const ruleStats = new Map<
    string,
    { rule: RuleRow; hit: number; cooled: number; unmatched: number; queued: number }
  >();
  for (const r of dueRules) {
    ruleStats.set(r.id, { rule: r, hit: 0, cooled: 0, unmatched: 0, queued: 0 });
  }

  const syncStates = bySource.size
    ? await db
        .select({
          sourceTableKey: exceptionSourceSyncStates.sourceTableKey,
          rowCount: exceptionSourceSyncStates.rowCount,
        })
        .from(exceptionSourceSyncStates)
        .where(inArray(exceptionSourceSyncStates.sourceTableKey, [...bySource.keys()]))
    : [];
  const rowCountBySource = new Map(syncStates.map((state) => [state.sourceTableKey, state.rowCount]));

  for (const [sourceKey, sourceRules] of bySource) {
    const tableId = sourceRules[0]?.sourceTableId;
    if (!tableId) continue;
    const sourceDef =
      sourceKey in EXCEPTION_PUSH_SOURCES
        ? EXCEPTION_PUSH_SOURCES[sourceKey as keyof typeof EXCEPTION_PUSH_SOURCES]
        : null;
    const viewId =
      sourceRules.find((r) => r.sourceViewId)?.sourceViewId ?? sourceDef?.viewId ?? null;
    const searchFilter = buildExceptionSourceSearchFilter(sourceRules.map((rule) => rule.filterAst));
    const snapshotRows = rowCountBySource.get(sourceKey) ?? 0;
    const narrowedFilter = shouldSearchExceptionSource(snapshotRows, searchFilter)
      ? searchFilter
      : null;
    if (narrowedFilter) {
      console.info(
        `[exception-push] ${sourceKey}: search ${snapshotRows} snapshot rows instead of listing the view`,
      );
    }

    let records: BitableRecord[] = [];
    try {
      records = await fetchTableCached(
        tableCache,
        settings.baseAppToken,
        tableId,
        viewId,
        narrowedFilter,
      );
    } catch (err) {
      errors.push(`${sourceKey}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const enriched = records.map((rec) =>
      enrichExceptionRow(rec.record_id, rec.fields, {
        appToken: settings.baseAppToken,
        tableId,
        selfClearAccounts,
        stockBySkuRegion: stockIndex,
        processingRemarksByOrder,
      }),
    );

    const firstMatchRules = sourceRules.filter((r) => r.matchMode === 'first_match');
    const independentRules = sourceRules.filter((r) => r.matchMode !== 'first_match');

    for (const row of enriched) {
      const matched: RuleRow[] = [];
      if (firstMatchRules.length) {
        const hit = matchRulesFirstMatch(row, firstMatchRules);
        if (hit) matched.push(hit);
      }
      matched.push(...matchRulesIndependent(row, independentRules));
      if (!matched.length) continue;

      for (const rule of matched) {
        touchedRuleIds.add(rule.id);
        const stat = ruleStats.get(rule.id);
        if (stat) stat.hit += 1;
        const routes = resolveRoutesForRule(row, rule.routingMode, rule.routingConfig);

        for (const route of routes) {
          if (route.unmatched) {
            unmatched.push({
              ruleCode: rule.code,
              ruleName: rule.name,
              orderKey: orderKeyFor(sourceKey, row),
              reason: route.formalTargetName,
            });
            if (stat) stat.unmatched += 1;
            // unmatched=skip：测试模式也不按「未绑定字段值」拆卡发送
            continue;
          }

          const effectiveRunMode =
            options.ruleIds?.length && rule.runMode === 'disabled' ? 'test' : rule.runMode;

          const rewrite = applyTestRewrite({
            route,
            globalTestMode: settings.globalTestMode,
            ruleRunMode: effectiveRunMode,
            testChatId: settings.testChatId,
            testChatName: settings.testChatName,
          });
          if (rewrite.skip || !rewrite.actualReceiveId) {
            if (rewrite.skipReason === 'unmatched_route' || route.unmatched) {
              unmatched.push({
                ruleCode: rule.code,
                ruleName: rule.name,
                orderKey: orderKeyFor(sourceKey, row),
                reason: rewrite.skipReason ?? 'unmatched',
              });
              if (stat) stat.unmatched += 1;
            }
            continue;
          }

          const ok = orderKeyFor(sourceKey, row);
          if (!dryRun && !options.ignoreCooldown) {
            const [ledger] = await db
              .select()
              .from(exceptionPushLedger)
              .where(
                and(
                  eq(exceptionPushLedger.ruleId, rule.id),
                  eq(exceptionPushLedger.orderKey, ok),
                  eq(exceptionPushLedger.formalTargetKey, route.formalTargetKey),
                ),
              )
              .limit(1);
            if (ledger?.status === 'open') {
              const cooldown = Number(rule.cooldownHours ?? 24);
              if (
                isLedgerInCooldown({
                  lastPushedAt: ledger.lastPushedAt,
                  cooldownHours: cooldown,
                  now,
                })
              ) {
                if (stat) stat.cooled += 1;
                continue;
              }
            }
          }

          if (stat) stat.queued += 1;
          const bucketKey = `${rule.id}|${route.branchId ?? ''}|${route.formalTargetKey}|${rewrite.actualReceiveId}|${rewrite.isTestPush}`;
          const existing = buckets.get(bucketKey);
          const line = {
            orderKey: ok,
            fields: row,
            rowUrl: String(row._row_url ?? ''),
          };
          if (existing) {
            existing.lines.push(line);
          } else {
            buckets.set(bucketKey, {
              rule,
              branchName: route.branchName,
              formalTargetKey: route.formalTargetKey,
              formalTargetName: route.formalTargetName,
              receiveIdType: rewrite.actualReceiveIdType,
              receiveId: rewrite.actualReceiveId,
              isTestPush: rewrite.isTestPush,
              cardFields: route.cardFields,
              atUsers: route.atUsers ?? [],
              lines: [line],
            });
          }
        }
      }
    }
  }

  const preview: unknown[] = [];
  let pushedGroups = 0;
  let orderCount = 0;

  for (const bucket of buckets.values()) {
    const bucketSource =
      bucket.rule.sourceTableKey in EXCEPTION_PUSH_SOURCES
        ? EXCEPTION_PUSH_SOURCES[bucket.rule.sourceTableKey as ExceptionSourceKey]
        : null;
    const baseTableUrl = getBaseTableUrl(
      settings.baseAppToken,
      bucket.rule.sourceTableId,
      bucket.rule.sourceViewId ?? bucketSource?.viewId,
    );
    const tplCfg = (bucket.rule.cardTemplate ?? {}) as CardTemplateConfig;
    const card = buildExceptionPushCard({
      ruleName: bucket.rule.name,
      branchName: bucket.branchName,
      formalTargetName: bucket.formalTargetName,
      isTestPush: bucket.isTestPush,
      lines: bucket.lines,
      cardFields:
        bucket.cardFields?.length
          ? bucket.cardFields
          : ((bucket.rule.cardFields as string[] | null) ?? null),
      aggregationMode: (bucket.rule.aggregationMode as AggregationMode) ?? 'detail_list',
      aggregationConfig: (bucket.rule.aggregationConfig ?? {}) as AggregationConfig,
      cardTemplate: {
        ...tplCfg,
        baseTableUrl,
      },
      atUsers: bucket.atUsers,
    });
    const orderKeys = bucket.lines.map((l) => l.orderKey);
    orderCount += orderKeys.length;
    preview.push({
      ruleCode: bucket.rule.code,
      ruleName: bucket.rule.name,
      branchName: bucket.branchName,
      formalTargetName: bucket.formalTargetName,
      actualTargetId: bucket.receiveId,
      actualTargetName: bucket.isTestPush ? settings.testChatName : bucket.formalTargetName,
      isTestPush: bucket.isTestPush,
      orderKeys,
      card,
    });

    let status: 'success' | 'dry_run' | 'failed' = dryRun ? 'dry_run' : 'success';
    let messageId: string | null = null;
    let errorMessage: string | null = null;

    if (!dryRun) {
      try {
        const sent = await sendFeishuMessage({
          receiveIdType: bucket.receiveIdType,
          receiveId: bucket.receiveId,
          msgType: 'interactive',
          content: card,
        });
        messageId = sent.messageId;
        pushedGroups += 1;

        for (const line of bucket.lines) {
          const existing = await db
            .select()
            .from(exceptionPushLedger)
            .where(
              and(
                eq(exceptionPushLedger.ruleId, bucket.rule.id),
                eq(exceptionPushLedger.orderKey, line.orderKey),
                eq(exceptionPushLedger.formalTargetKey, bucket.formalTargetKey),
              ),
            )
            .limit(1);
          if (existing[0]) {
            await db
              .update(exceptionPushLedger)
              .set({
                lastPushedAt: now,
                pushCount: existing[0].pushCount + 1,
                status: 'open',
                formalTargetName: bucket.formalTargetName,
                updatedAt: now,
              })
              .where(eq(exceptionPushLedger.id, existing[0].id));
          } else {
            await db.insert(exceptionPushLedger).values({
              ruleId: bucket.rule.id,
              orderKey: line.orderKey,
              formalTargetKey: bucket.formalTargetKey,
              formalTargetName: bucket.formalTargetName,
              status: 'open',
              firstPushedAt: now,
              lastPushedAt: now,
              pushCount: 1,
            });
          }
        }
      } catch (err) {
        status = 'failed';
        errorMessage = err instanceof Error ? err.message : String(err);
        errors.push(`${bucket.rule.name}: ${errorMessage}`);
      }
    }

    await db.insert(exceptionPushLogs).values({
      taskRunId: options.taskRunId ?? null,
      ruleId: bucket.rule.id,
      ruleCode: bucket.rule.code,
      triggerMode,
      formalTargetName: bucket.branchName
        ? `${bucket.branchName} → ${bucket.formalTargetName}`
        : bucket.formalTargetName,
      actualTargetName: bucket.isTestPush ? settings.testChatName : bucket.formalTargetName,
      actualTargetId: bucket.receiveId,
      isTestPush: bucket.isTestPush,
      orderCount: orderKeys.length,
      orderKeys,
      unmatchedKeys: [],
      status,
      feishuMessageId: messageId,
      errorMessage,
      previewPayload: card,
    });
  }

  if (unmatched.length) {
    await db.insert(exceptionPushLogs).values({
      taskRunId: options.taskRunId ?? null,
      ruleCode: 'unmatched_routes',
      triggerMode,
      formalTargetName: '系统诊断：未绑定群映射（未发飞书）',
      actualTargetName: null,
      isTestPush: settings.globalTestMode,
      orderCount: unmatched.length,
      orderKeys: unmatched.map((u) => u.orderKey),
      unmatchedKeys: unmatched.map((u) => `${u.ruleName}:${u.orderKey}:${u.reason}`),
      status: 'success',
      previewPayload: {
        kind: 'unmatched_routes',
        title: '未绑定群映射',
        hint: '这些单命中了规则筛选，但字段值未配置接收群，因此没有发出飞书消息。请到对应规则补齐映射。',
        unmatched,
      },
    });
  }

  // 到期规则若本轮没有发出任何卡片，也写一条「空跑」日志，避免业务误以为定时没跑
  const rulesWithCard = new Set([...buckets.values()].map((b) => b.rule.id));
  for (const [ruleId, stat] of ruleStats) {
    if (rulesWithCard.has(ruleId)) continue;
    if (!touchedRuleIds.has(ruleId) && stat.hit === 0) {
      // interval 规则经常「到期但无命中」，不刷屏；定点/Cron 仍记一条便于对账
      if (stat.rule.scheduleType === 'interval') continue;
      await db.insert(exceptionPushLogs).values({
        taskRunId: options.taskRunId ?? null,
        ruleId: stat.rule.id,
        ruleCode: stat.rule.code,
        triggerMode,
        formalTargetName: '调度已执行 · 无命中订单',
        actualTargetName: null,
        isTestPush: settings.globalTestMode || stat.rule.runMode === 'test',
        orderCount: 0,
        orderKeys: [],
        unmatchedKeys: [],
        status: 'success',
        errorMessage: null,
        previewPayload: {
          kind: 'rule_run_empty',
          reason: 'no_filter_hit',
          summary: '本轮定时已执行，但没有订单满足筛选条件，故未发飞书消息。',
          hit: 0,
          cooled: 0,
          unmatched: 0,
          queued: 0,
        },
      });
      continue;
    }
    if (!touchedRuleIds.has(ruleId)) continue;

    const parts: string[] = [];
    if (stat.hit > 0) parts.push(`命中 ${stat.hit} 单`);
    if (stat.cooled > 0) parts.push(`冷却跳过 ${stat.cooled} 单`);
    if (stat.unmatched > 0) parts.push(`未绑定群 ${stat.unmatched} 单`);
    if (stat.queued === 0 && stat.cooled > 0 && stat.cooled >= stat.hit - stat.unmatched) {
      parts.push('全部在冷却窗口内，未重复推送');
    }
    const summary =
      parts.length > 0
        ? `本轮定时已执行：${parts.join('，')}，未发出飞书卡片。`
        : '本轮定时已执行，但没有可发送的订单。';

    await db.insert(exceptionPushLogs).values({
      taskRunId: options.taskRunId ?? null,
      ruleId: stat.rule.id,
      ruleCode: stat.rule.code,
      triggerMode,
      formalTargetName:
        stat.cooled > 0
          ? '调度已执行 · 冷却未发'
          : stat.unmatched > 0
            ? '调度已执行 · 未绑定群未发'
            : '调度已执行 · 未发送',
      actualTargetName: null,
      isTestPush: settings.globalTestMode || stat.rule.runMode === 'test',
      orderCount: stat.hit,
      orderKeys: [],
      unmatchedKeys: [],
      status: 'success',
      errorMessage: null,
      previewPayload: {
        kind: 'rule_run_empty',
        reason:
          stat.cooled > 0 ? 'cooldown' : stat.unmatched > 0 ? 'unmatched' : 'empty',
        summary,
        hit: stat.hit,
        cooled: stat.cooled,
        unmatched: stat.unmatched,
        queued: stat.queued,
      },
    });
  }

  // 到期规则即使 0 命中也记 lastRunAt，避免 15 分钟窗口内反复空跑占位不清
  const dueIds = dueRules.map((r) => r.id);
  if (!dryRun && dueIds.length) {
    await db
      .update(exceptionPushRules)
      .set({ lastRunAt: now, updatedAt: now })
      .where(inArray(exceptionPushRules.id, dueIds));
  }

  return {
    dryRun,
    ruleCount: dueRules.length,
    pushedGroups: dryRun ? buckets.size : pushedGroups,
    orderCount,
    unmatchedCount: unmatched.length,
    errors,
    preview,
    unmatched: unmatched.slice(0, 100),
  };
}

export type RuleDraftInput = {
  name: string;
  sourceTableKey: ExceptionSourceKey;
  filterAst?: FilterNode | null;
  routingMode: 'static' | 'by_field' | 'branches';
  routingConfig: Record<string, unknown>;
  aggregationMode?: AggregationMode;
  aggregationConfig?: AggregationConfig;
  cardFields?: string[];
  cardTemplate?: CardTemplateConfig;
  runMode?: 'test' | 'prod' | 'disabled';
};

/** 毫秒级草稿试算：读取本地只读快照，不发真实消息，供规则编辑器右侧实时预览 */
export async function simulateExceptionPushDraft(draft: RuleDraftInput) {
  const settings = await loadSettings();
  const sourceDef = EXCEPTION_PUSH_SOURCES[draft.sourceTableKey];
  if (!sourceDef) {
    throw new Error(`未知数据源：${draft.sourceTableKey}`);
  }

  const [state] = await db
    .select()
    .from(exceptionSourceSyncStates)
    .where(eq(exceptionSourceSyncStates.sourceTableKey, draft.sourceTableKey))
    .limit(1);

  const snapshotRows = await db
    .select()
    .from(exceptionOrderSnapshots)
    .where(eq(exceptionOrderSnapshots.sourceTableKey, draft.sourceTableKey));

  const matchedRows: Array<{ orderKey: string; rowUrl: string; fields: Record<string, unknown> }> =
    [];
  for (const snap of snapshotRows) {
    const raw = (snap.rawFields ?? {}) as Record<string, unknown>;
    if (evaluateFilter(raw, draft.filterAst ?? null)) {
      matchedRows.push({
        orderKey: snap.orderKey,
        rowUrl: snap.rowUrl ?? '',
        fields: raw,
      });
    }
  }

  type SimBucket = {
    branchName?: string;
    formalTargetName: string;
    actualTargetName: string;
    actualTargetId: string;
    isTestPush: boolean;
    unmatched: boolean;
    cardFields?: string[];
    atUsers: RouteAtUser[];
    lines: Array<{ orderKey: string; fields: Record<string, unknown>; rowUrl?: string }>;
  };

  const buckets = new Map<string, SimBucket>();
  const unmatchedMap = new Map<string, number>();

  for (const item of matchedRows) {
    const routes = resolveRoutesForRule(item.fields, draft.routingMode, draft.routingConfig);
    for (const route of routes) {
      if (route.unmatched) {
        unmatchedMap.set(route.formalTargetName, (unmatchedMap.get(route.formalTargetName) ?? 0) + 1);
        // 与正式发送一致：未绑定路由不进入「预计发卡」预览组
        continue;
      }
      const rewrite = applyTestRewrite({
        route,
        globalTestMode: settings.globalTestMode,
        ruleRunMode: draft.runMode === 'disabled' ? 'test' : (draft.runMode ?? 'test'),
        testChatId: settings.testChatId,
        testChatName: settings.testChatName,
      });
      if (rewrite.skip || !rewrite.actualReceiveId) continue;
      const key = `${route.branchId ?? ''}|${route.formalTargetKey}|${rewrite.actualReceiveId}|${rewrite.isTestPush}`;
      const cur = buckets.get(key);
      const line = { orderKey: item.orderKey, fields: item.fields, rowUrl: item.rowUrl };
      if (cur) {
        cur.lines.push(line);
      } else {
        buckets.set(key, {
          branchName: route.branchName,
          formalTargetName: route.formalTargetName,
          actualTargetName: rewrite.actualTargetName,
          actualTargetId: rewrite.actualReceiveId ?? '',
          isTestPush: rewrite.isTestPush,
          unmatched: route.unmatched,
          cardFields: route.cardFields,
          atUsers: route.atUsers ?? [],
          lines: [line],
        });
      }
    }
  }

  const baseTableUrl = getBaseTableUrl(settings.baseAppToken, sourceDef.tableId, sourceDef.viewId);
  const groups = [...buckets.values()].map((b) => {
    const card = buildExceptionPushCard({
      ruleName: draft.name?.trim() || '未命名规则',
      branchName: b.branchName,
      formalTargetName: b.formalTargetName,
      isTestPush: b.isTestPush,
      lines: b.lines,
      cardFields: b.cardFields?.length ? b.cardFields : draft.cardFields,
      aggregationMode: draft.aggregationMode ?? 'detail_list',
      aggregationConfig: draft.aggregationConfig ?? {},
      cardTemplate: {
        ...(draft.cardTemplate ?? {}),
        baseTableUrl,
      },
      atUsers: b.atUsers,
    });
    return {
      branchName: b.branchName ?? null,
      formalTargetName: b.formalTargetName,
      actualTargetName: b.actualTargetName,
      actualTargetId: b.actualTargetId,
      isTestPush: b.isTestPush,
      unmatched: b.unmatched,
      orderCount: b.lines.length,
      sampleRows: b.lines.slice(0, 5).map((l) => ({
        orderKey: l.orderKey,
        rowUrl: l.rowUrl,
        fields: l.fields,
      })),
      card,
    };
  });

  return {
    sourceLabel: sourceDef.label,
    lastSyncedAt: state?.lastSyncedAt?.toISOString() ?? null,
    totalScanned: snapshotRows.length,
    matchedCount: matchedRows.length,
    groups,
    unmatchedSummary: [...unmatchedMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([value, count]) => ({ value, count })),
  };
}

export async function listRecentExceptionPushLogs(limit = 50) {
  return db
    .select()
    .from(exceptionPushLogs)
    .orderBy(desc(exceptionPushLogs.createdAt))
    .limit(limit);
}
