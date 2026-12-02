import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateAdminUserNameUpdate } from './user-name-update.js';

describe('validateAdminUserNameUpdate', () => {
  it('rejects Feishu-linked users', () => {
    const result = validateAdminUserNameUpdate('ou_abc', '  新名字  ');
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /飞书/);
  });

  it('accepts trimmed name for email users', () => {
    const result = validateAdminUserNameUpdate(null, '  张三  ');
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.name, '张三');
  });

  it('rejects empty after trim', () => {
    const result = validateAdminUserNameUpdate(null, '   ');
    assert.equal(result.ok, false);
  });

  it('rejects names longer than 100 characters', () => {
    const result = validateAdminUserNameUpdate(null, 'x'.repeat(101));
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /100/);
  });
});