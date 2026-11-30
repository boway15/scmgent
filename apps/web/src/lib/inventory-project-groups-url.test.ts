import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseProjectGroupsParam,
  serializeProjectGroupsParam,
} from './inventory-project-groups-url.js';

describe('inventory-project-groups-url', () => {
  it('parses comma-separated codes', () => {
    assert.deepEqual(parseProjectGroupsParam('100,101'), ['100', '101']);
  });

  it('parses empty string as empty array', () => {
    assert.deepEqual(parseProjectGroupsParam(''), []);
  });

  it('parses null as empty array', () => {
    assert.deepEqual(parseProjectGroupsParam(null), []);
  });

  it('trims and drops empty segments', () => {
    assert.deepEqual(parseProjectGroupsParam(' 100 , , 101 '), ['100', '101']);
  });

  it('serializes empty array to null', () => {
    assert.equal(serializeProjectGroupsParam([]), null);
  });

  it('serializes single code', () => {
    assert.equal(serializeProjectGroupsParam(['100']), '100');
  });

  it('serializes multiple codes comma-separated', () => {
    assert.equal(serializeProjectGroupsParam(['100', '101']), '100,101');
  });

  it('drops blank codes on serialize', () => {
    assert.equal(serializeProjectGroupsParam([' 100 ', '', '101']), '100,101');
    assert.equal(serializeProjectGroupsParam(['', '  ']), null);
  });
});