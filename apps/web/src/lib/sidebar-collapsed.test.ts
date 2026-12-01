import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readSidebarCollapsed, writeSidebarCollapsed, SIDEBAR_COLLAPSED_KEY } from './sidebar-collapsed.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
  };
}

describe('readSidebarCollapsed', () => {
  it('reads "1" as collapsed', () => {
    const storage = memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: '1' });
    assert.equal(readSidebarCollapsed(storage), true);
  });

  it('treats missing, "0", and other values as expanded', () => {
    assert.equal(readSidebarCollapsed(memoryStorage()), false);
    assert.equal(readSidebarCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: '0' })), false);
    assert.equal(readSidebarCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: 'true' })), false);
  });

  it('returns expanded when getItem throws', () => {
    const storage = {
      getItem() {
        throw new Error('denied');
      },
    };
    assert.equal(readSidebarCollapsed(storage), false);
  });
});

describe('writeSidebarCollapsed', () => {
  it('writes "1" or "0"', () => {
    const storage = memoryStorage();
    writeSidebarCollapsed(storage, true);
    assert.equal(storage.data[SIDEBAR_COLLAPSED_KEY], '1');
    writeSidebarCollapsed(storage, false);
    assert.equal(storage.data[SIDEBAR_COLLAPSED_KEY], '0');
  });

  it('swallows setItem errors', () => {
    const storage = {
      setItem() {
        throw new Error('denied');
      },
    };
    assert.doesNotThrow(() => writeSidebarCollapsed(storage, true));
  });
});