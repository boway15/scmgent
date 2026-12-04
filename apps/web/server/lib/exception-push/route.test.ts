import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTestRewrite,
  resolveBranchRoute,
  resolveByFieldRoute,
  resolveStaticRoute,
} from './route.js';

describe('exception-push route', () => {
  it('resolves static targets', () => {
    const routes = resolveStaticRoute({
      targets: [{ type: 'chat', key: 'logistics', name: '物流群', feishuId: 'oc_1' }],
    });
    assert.equal(routes[0]?.receiveId, 'oc_1');
    assert.equal(routes[0]?.unmatched, false);
  });

  it('exact by_field match and unmatched skip', () => {
    const hit = resolveByFieldRoute(
      { 二级团队: '大件品牌一部-Amazon' },
      {
        field: '二级团队',
        match: 'exact',
        mappings: [
          {
            value: '大件品牌一部-Amazon',
            target: { type: 'chat', key: 't1', name: '一部群', feishuId: 'oc_a' },
          },
        ],
        unmatched: 'skip',
      },
    );
    assert.equal(hit[0]?.receiveId, 'oc_a');

    const miss = resolveByFieldRoute(
      { 二级团队: '大件品牌二部-Amazon' },
      {
        field: '二级团队',
        match: 'exact',
        mappings: [],
        unmatched: 'skip',
      },
    );
    assert.equal(miss[0]?.unmatched, true);
  });

  it('rewrites to test chat when global test mode on', () => {
    const out = applyTestRewrite({
      route: {
        formalTargetKey: 'oc_real',
        formalTargetName: '一部群',
        receiveIdType: 'chat_id',
        receiveId: 'oc_real',
        unmatched: false,
        atNames: [],
      },
      globalTestMode: true,
      ruleRunMode: 'prod',
      testChatId: 'oc_test',
      testChatName: '迅捷订单&时效测试',
    });
    assert.equal(out.isTestPush, true);
    assert.equal(out.actualReceiveId, 'oc_test');
  });

  it('never sends unmatched routes even in test mode', () => {
    const out = applyTestRewrite({
      route: {
        formalTargetKey: 'unmatched:品类A',
        formalTargetName: '品类A',
        receiveIdType: 'chat_id',
        receiveId: null,
        unmatched: true,
        atNames: [],
        branchName: '品类A',
      },
      globalTestMode: true,
      ruleRunMode: 'test',
      testChatId: 'oc_test',
      testChatName: '迅捷订单&时效测试',
    });
    assert.equal(out.skip, true);
    assert.equal(out.skipReason, 'unmatched_route');
    assert.equal(out.actualReceiveId, null);
  });

  it('resolves branch routes in order with default fallback', () => {
    const cfg = {
      branches: [
        {
          id: 'b_temu',
          name: 'TEMU面单',
          filterAst: {
            op: 'and' as const,
            children: [{ field: '平台', op: 'eq' as const, value: 'TEMU' }],
          },
          targets: [{ type: 'chat' as const, key: 't1', name: '面单群', feishuId: 'oc_temu' }],
        },
        {
          id: 'b_dg',
          name: '东莞仓',
          filterAst: {
            op: 'and' as const,
            children: [{ field: '仓库', op: 'contains' as const, value: '东莞' }],
          },
          targets: [{ type: 'chat' as const, key: 't2', name: '客服群', feishuId: 'oc_cs' }],
        },
      ],
      defaultBranchName: '物流兜底',
      defaultTargets: [{ type: 'chat' as const, key: 't3', name: '物流群', feishuId: 'oc_log' }],
    };

    const r1 = resolveBranchRoute({ 平台: 'TEMU', 仓库: '东莞仓' }, cfg);
    assert.equal(r1[0]?.branchName, 'TEMU面单');
    assert.equal(r1[0]?.receiveId, 'oc_temu');

    const r2 = resolveBranchRoute({ 平台: 'Amazon', 仓库: '东莞一仓' }, cfg);
    assert.equal(r2[0]?.branchName, '东莞仓');
    assert.equal(r2[0]?.receiveId, 'oc_cs');

    const r3 = resolveBranchRoute({ 平台: 'Amazon', 仓库: '美西仓' }, cfg);
    assert.equal(r3[0]?.branchName, '物流兜底');
    assert.equal(r3[0]?.receiveId, 'oc_log');
  });
});
