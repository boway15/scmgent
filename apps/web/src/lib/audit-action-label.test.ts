import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatAuditAction, formatAuditDetail, formatAuditResult, auditActionCodesForLabel } from './audit-action-label.js';

describe('formatAuditAction', () => {
  it('uses the business label when one exists', () => {
    assert.equal(formatAuditAction('auth.login_failed'), '登录失败');
    assert.equal(formatAuditAction('reorder_suggestion.export_xunjie'), '导出迅捷补货');
    assert.equal(formatAuditAction('put /skus/:id'), '更新 /skus/:id');
  });

  it('maps a Chinese label back to the stored action code', () => {
    assert.deepEqual(auditActionCodesForLabel('登录失败'), ['auth.login_failed']);
    assert.ok(auditActionCodesForLabel('登录').includes('auth.login'));
    assert.deepEqual(auditActionCodesForLabel('nobody@scm.local'), []);
  });
});

describe('formatAuditResult', () => {
  it('reads result from detail json', () => {
    assert.equal(formatAuditResult(JSON.stringify({ result: 'failed', status: 401 })), '失败');
    assert.equal(formatAuditResult(JSON.stringify({ status: 201 })), '成功');
    assert.equal(formatAuditResult('plain text'), null);
  });
});

describe('formatAuditDetail', () => {
  it('hides status fields that already have their own column', () => {
    assert.equal(
      formatAuditDetail(JSON.stringify({ result: 'failed', status: 401, email: 'a@b.c' })),
      'email: a@b.c',
    );
    assert.equal(formatAuditDetail(JSON.stringify({ result: 'success' })), '-');
  });
});
