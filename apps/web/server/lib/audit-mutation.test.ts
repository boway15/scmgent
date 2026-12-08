import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMutationAuditInput,
  extractAuditResourceId,
  normalizeAuditPath,
  shouldAuditMutation,
} from './audit-mutation.js';

describe('shouldAuditMutation', () => {
  it('records mutating business requests', () => {
    assert.equal(shouldAuditMutation('POST', '/api/skus'), true);
    assert.equal(shouldAuditMutation('patch', '/api/users/1'), true);
  });

  it('skips reads, auth, and cron tasks', () => {
    assert.equal(shouldAuditMutation('GET', '/api/skus'), false);
    assert.equal(shouldAuditMutation('POST', '/api/auth/login'), false);
    assert.equal(shouldAuditMutation('POST', '/api/tasks/stock-alert'), false);
    assert.equal(shouldAuditMutation('GET', '/api/health'), false);
  });
});

describe('normalizeAuditPath', () => {
  it('strips the api prefix and replaces ids', () => {
    assert.equal(
      normalizeAuditPath('/api/skus/3f1c2a70-7b1e-4d2a-9c31-6b0e4f2a1c90/suppliers'),
      '/skus/:id/suppliers',
    );
    assert.equal(normalizeAuditPath('/api/rules/12/param-sets/8'), '/rules/:id/param-sets/:id');
  });
});

describe('buildMutationAuditInput', () => {
  it('keeps status in detail and the last id as the resource', () => {
    const skuId = '3f1c2a70-7b1e-4d2a-9c31-6b0e4f2a1c90';
    const input = buildMutationAuditInput('PUT', `/api/skus/${skuId}`, 200);
    assert.equal(input.action, 'put /skus/:id');
    assert.equal(input.resourceType, 'skus');
    assert.equal(input.resourceId, skuId);
    assert.deepEqual(input.detail, { status: 200, result: 'success' });
    assert.equal(extractAuditResourceId(`/api/rules/${skuId}/items/42`), '42');
  });

  it('marks non-success responses as failed without storing a body', () => {
    const input = buildMutationAuditInput('POST', '/api/inventory/records', 403);
    assert.equal(input.action, 'post /inventory/records');
    assert.deepEqual(input.detail, { status: 403, result: 'failed' });
  });
});
