import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildExceptionPushCard, pickSafeCardFields } from './card.js';

describe('exception-push card', () => {
  it('strips sensitive fields', () => {
    const fields = pickSafeCardFields(['订单号', '电话', '邮箱', 'SKU']);
    assert.deepEqual(fields, ['订单号', 'SKU']);
  });

  it('builds Card 2.0 interactive card with table and test header', () => {
    const card = buildExceptionPushCard({
      ruleName: '负毛利·按二级团队',
      formalTargetName: '大件品牌一部-Amazon',
      isTestPush: true,
      lines: [
        {
          orderKey: '111',
          fields: { 订单号: '111', 电话: '13800000000', SKU: 'A', 异常原因: '偏远地址' },
          rowUrl: 'https://example.com/r/1',
        },
      ],
      cardFields: ['订单号', '电话', 'SKU', '异常原因'],
    });
    assert.equal(card.schema, '2.0');
    const header = card.header as { title: { content: string }; template: string };
    assert.match(header.title.content, /【测试】/);
    assert.equal(header.template, 'orange');
    const dumped = JSON.stringify(card);
    assert.equal(dumped.includes('13800000000'), false);
    assert.match(dumped, /"tag":"table"/);
    assert.match(dumped, /异常原因/);
  });

  it('builds summary_plus_top card with @user, table rows and base table button', () => {
    const card = buildExceptionPushCard({
      ruleName: '负毛利日报',
      branchName: '美区',
      formalTargetName: '一部群',
      isTestPush: false,
      aggregationMode: 'summary_plus_top',
      aggregationConfig: { groupByField: '站点', topN: 2 },
      cardTemplate: {
        includeBaseLink: true,
        baseTableUrl: 'https://chinabestwo.feishu.cn/base/app?table=tbl1',
      },
      atUsers: [{ name: '张三', feishuId: 'ou_123' }],
      lines: [
        { orderKey: 'O1', fields: { 订单号: 'O1', 站点: 'US', SKU: 'S1' } },
        { orderKey: 'O2', fields: { 订单号: 'O2', 站点: 'US', SKU: 'S2' } },
        { orderKey: 'O3', fields: { 订单号: 'O3', 站点: 'DE', SKU: 'S3' } },
      ],
      cardFields: ['订单号', '站点', 'SKU'],
    });
    const dumped = JSON.stringify(card);
    assert.equal(card.schema, '2.0');
    assert.match(dumped, /按「站点」汇总（共 3 单）/);
    assert.match(dumped, /\*\*US\*\*：2 单/);
    assert.match(dumped, /<at id=ou_123>张三<\/at>/);
    assert.match(dumped, /打开飞书多维表格处理/);
    assert.match(dumped, /另有 \*\*1\*\* 单未展开/);
    assert.match(dumped, /"tag":"table"/);
  });
});
