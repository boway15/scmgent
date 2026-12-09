import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import {
  applyProjectGroupFilter,
  classifyProjectGroupScopeValues,
  DATA_SCOPE_ALL,
  filterLogicalProjectGroupOptions,
  filterProjectGroupOptions,
  intersectCategoryKeysWithScope,
  composeForecastRouteProjectGroupScope,
  listScopedProjectGroupOptions,
  resolveLogicalProjectGroupCategoryFilter,
  resolveScopedProjectGroups,
  skuCategoryInProjectGroupScope,
  skuCategoryKeysOnAlias,
  skuInProjectGroupScope,
  skuProjectGroupScopeClause,
  type ProjectGroupScope,
} from './data-scope.js';

function renderScopeClause(clause: SQL) {
  return new PgDialect().sqlToQuery(clause);
}

const all: ProjectGroupScope = { mode: 'all' };
const restricted: ProjectGroupScope = {
  mode: 'restricted',
  groups: ['pg_g1'],
  categoryKeys: [
    'DJ02-家具事业1部/Amazon项目1组-第一曲线-US/卧室-床',
    'DJ02-家具事业1部/Amazon项目2组-第一曲线-EU/客厅-沙发',
  ],
  projectGroupKeys: ['Amazon项目1组-第一曲线-US', 'Amazon项目2组-第一曲线-EU'],
  sourceKeys: [
    'DJ02-家具事业1部/Amazon项目1组-第一曲线-US/卧室-床',
    'DJ02-家具事业1部/Amazon项目2组-第一曲线-EU/客厅-沙发',
  ],
};

describe('applyProjectGroupFilter', () => {
  it('returns requested filters unchanged when scope is all', () => {
    assert.deepEqual(applyProjectGroupFilter('A', all), ['A']);
    assert.deepEqual(applyProjectGroupFilter(['B', 'A', 'B'], all), ['B', 'A']);
    assert.deepEqual(applyProjectGroupFilter(null, all), []);
  });

  it('returns derived project group keys when restricted and no request filter', () => {
    assert.deepEqual(applyProjectGroupFilter(null, restricted), restricted.projectGroupKeys);
    assert.deepEqual(applyProjectGroupFilter([], restricted), restricted.projectGroupKeys);
  });

  it('intersects requested project groups with allowed derived keys', () => {
    assert.deepEqual(
      applyProjectGroupFilter(['Amazon项目1组-第一曲线-US', 'outside'], restricted),
      ['Amazon项目1组-第一曲线-US'],
    );
  });

  it('returns empty when intersection is empty', () => {
    assert.deepEqual(applyProjectGroupFilter(['outside'], restricted), []);
  });
});

describe('resolveScopedProjectGroups', () => {
  it('marks empty when restricted intersection is empty', () => {
    const result = resolveScopedProjectGroups({
      scope: restricted,
      projectGroup: 'outside',
    });
    assert.equal(result.empty, true);
    assert.deepEqual(result.groups, []);
    assert.ok(result.condition);
  });

  it('does not mark empty when all and no filter', () => {
    const result = resolveScopedProjectGroups({ scope: all });
    assert.equal(result.empty, false);
    assert.deepEqual(result.groups, []);
    assert.equal(result.condition, undefined);
  });

  it('uses category permission when restricted without request filter', () => {
    const result = resolveScopedProjectGroups({ scope: restricted });
    assert.equal(result.empty, false);
    assert.deepEqual(result.groups, restricted.projectGroupKeys);
    assert.ok(result.condition);
  });
});

describe('listScopedProjectGroupOptions', () => {
  it('returns null for an unrestricted user so the caller can search the catalog', () => {
    assert.equal(listScopedProjectGroupOptions(all, 'Amazon', 50), null);
  });

  it('lists the allowed project groups without depending on a global top-N', () => {
    assert.deepEqual(listScopedProjectGroupOptions(restricted, undefined, 50), [
      'Amazon项目1组-第一曲线-US',
      'Amazon项目2组-第一曲线-EU',
    ]);
  });

  it('filters the allowed keys by the search text', () => {
    assert.deepEqual(listScopedProjectGroupOptions(restricted, 'eu', 50), [
      'Amazon项目2组-第一曲线-EU',
    ]);
  });
});

describe('composeForecastRouteProjectGroupScope', () => {
  it('keeps category keys when a restricted user has no page filter', () => {
    const scoped = resolveScopedProjectGroups({ scope: restricted });
    const result = composeForecastRouteProjectGroupScope(restricted, scoped);
    assert.equal(result.empty, false);
    assert.equal(result.scope.mode, 'restricted');
    if (result.scope.mode !== 'restricted') return;
    assert.deepEqual(result.scope.categoryKeys, restricted.categoryKeys);
    assert.deepEqual(result.scope.groups, restricted.projectGroupKeys);
    assert.deepEqual(result.scope.projectGroupKeys, restricted.projectGroupKeys);
  });

  it('stays unrestricted when an all-scope user filters by project group', () => {
    const scoped = resolveScopedProjectGroups({
      scope: all,
      projectGroup: 'Amazon项目1组-第一曲线-US',
    });
    const result = composeForecastRouteProjectGroupScope(all, scoped);
    assert.equal(result.empty, false);
    assert.deepEqual(result.scope, all);
  });

  it('rejects a restricted filter that misses the allowed project groups', () => {
    const scoped = resolveScopedProjectGroups({
      scope: restricted,
      projectGroup: 'outside',
    });
    const result = composeForecastRouteProjectGroupScope(restricted, scoped);
    assert.equal(result.empty, true);
    assert.equal(result.scope.mode, 'restricted');
    if (result.scope.mode !== 'restricted') return;
    assert.deepEqual(result.scope.categoryKeys, []);
    assert.deepEqual(result.scope.groups, []);
  });
});

describe('skuCategoryInProjectGroupScope', () => {
  it('allows everything when scope is all', () => {
    assert.equal(skuCategoryInProjectGroupScope(null, all), true);
    assert.equal(skuCategoryInProjectGroupScope('anything', all), true);
  });

  it('hides missing category for restricted users', () => {
    assert.equal(skuCategoryInProjectGroupScope(null, restricted), false);
    assert.equal(skuCategoryInProjectGroupScope('  ', restricted), false);
  });

  it('allows only mapped categories (normalized)', () => {
    assert.equal(
      skuCategoryInProjectGroupScope(
        'DJ02-家具事业1部\\Amazon项目1组-第一曲线-US\\卧室-床',
        restricted,
      ),
      true,
    );
    assert.equal(skuCategoryInProjectGroupScope('outside/path/leaf', restricted), false);
  });
});

describe('skuInProjectGroupScope', () => {
  it('matches category or derived project group key', () => {
    assert.equal(
      skuInProjectGroupScope(
        'DJ02-家具事业1部/Amazon项目1组-第一曲线-US/卧室-床',
        restricted,
      ),
      true,
    );
    assert.equal(skuInProjectGroupScope('Amazon项目1组-第一曲线-US', restricted), true);
    assert.equal(skuInProjectGroupScope('outside', restricted), false);
  });
});

describe('filterProjectGroupOptions', () => {
  it('keeps only allowed derived project group keys when restricted', () => {
    assert.deepEqual(
      filterProjectGroupOptions(
        ['Amazon项目1组-第一曲线-US', 'outside', 'Amazon项目2组-第一曲线-EU'],
        restricted,
      ),
      ['Amazon项目1组-第一曲线-US', 'Amazon项目2组-第一曲线-EU'],
    );
  });
});

describe('intersectCategoryKeysWithScope', () => {
  it('returns normalized keys unchanged when scope is all', () => {
    assert.deepEqual(
      intersectCategoryKeysWithScope(
        ['DJ02-家具事业1部\\Amazon项目1组-第一曲线-US\\卧室-床', 'outside/path'],
        all,
      ),
      ['DJ02-家具事业1部/Amazon项目1组-第一曲线-US/卧室-床', 'outside/path'],
    );
  });

  it('returns empty for empty request', () => {
    assert.deepEqual(intersectCategoryKeysWithScope([], restricted), []);
    assert.deepEqual(intersectCategoryKeysWithScope(['', '  '], restricted), []);
  });

  it('keeps only allowed category keys when restricted', () => {
    assert.deepEqual(
      intersectCategoryKeysWithScope(
        [
          restricted.categoryKeys[0],
          'DJ02-家具事业1部/Amazon项目9组-第一曲线-US/卧室-床',
          restricted.categoryKeys[1],
        ],
        restricted,
      ),
      restricted.categoryKeys,
    );
  });

  it('drops unauthorized keys', () => {
    assert.deepEqual(
      intersectCategoryKeysWithScope(['outside/path/leaf', 'another/outside'], restricted),
      [],
    );
  });
});

describe('resolveLogicalProjectGroupCategoryFilter', () => {
  it('all + no codes → empty false, categoryKeys []', async () => {
    const r = await resolveLogicalProjectGroupCategoryFilter({ scope: all, logicalCodes: [] });
    assert.equal(r.empty, false);
    assert.deepEqual(r.categoryKeys, []);
  });

  it('all + null codes → empty false, categoryKeys []', async () => {
    const r = await resolveLogicalProjectGroupCategoryFilter({ scope: all, logicalCodes: null });
    assert.equal(r.empty, false);
    assert.deepEqual(r.categoryKeys, []);
  });
});

describe('filterLogicalProjectGroupOptions', () => {
  it('restricted keeps only scope.groups codes', () => {
    const opts = [
      { code: 'pg_g1', name: '一组' },
      { code: 'pg_other', name: '其他' },
    ];
    assert.deepEqual(
      filterLogicalProjectGroupOptions(opts, restricted).map((o) => o.code),
      ['pg_g1'],
    );
  });

  it('all keeps all', () => {
    const opts = [{ code: 'a', name: 'A' }];
    assert.equal(filterLogicalProjectGroupOptions(opts, all).length, 1);
  });
});

describe('skuProjectGroupScopeClause', () => {
  it('adds no predicate when scope is all or missing', () => {
    assert.equal(renderScopeClause(skuProjectGroupScopeClause(all, 's')).sql.trim(), '');
    assert.equal(renderScopeClause(skuProjectGroupScopeClause(undefined, 's')).sql.trim(), '');
  });

  it('is false when restricted scope has no categories', () => {
    const empty: ProjectGroupScope = {
      mode: 'restricted',
      groups: ['107'],
      categoryKeys: [],
      projectGroupKeys: [],
      sourceKeys: [],
    };
    const rendered = renderScopeClause(skuProjectGroupScopeClause(empty, 's'));
    assert.match(rendered.sql, /\bfalse\b/);
    assert.equal(rendered.params.includes('107'), false);
  });

  it('filters the sku alias by normalized category keys', () => {
    const rendered = renderScopeClause(skuProjectGroupScopeClause(restricted, 's'));
    assert.match(rendered.sql, /s\.category/);
    assert.match(rendered.sql, /replace/);
    assert.equal(rendered.sql.includes('project_group'), false);
    assert.equal(rendered.params.includes('pg_g1'), false);
    assert.equal(rendered.params.includes(restricted.categoryKeys[0]), true);
    assert.equal(rendered.params.includes(restricted.categoryKeys[1]), true);
  });
});

describe('classifyProjectGroupScopeValues', () => {
  it('treats no stored values as unset, not all', () => {
    assert.deepEqual(classifyProjectGroupScopeValues([]), {
      mode: 'unset',
      projectGroups: [],
    });
    assert.deepEqual(classifyProjectGroupScopeValues(['', '  ']), {
      mode: 'unset',
      projectGroups: [],
    });
  });

  it('treats the all marker as all and ignores other codes', () => {
    assert.equal(DATA_SCOPE_ALL, '*');
    assert.deepEqual(classifyProjectGroupScopeValues(['*']), {
      mode: 'all',
      projectGroups: [],
    });
    assert.deepEqual(classifyProjectGroupScopeValues(['107', '*', '108']), {
      mode: 'all',
      projectGroups: [],
    });
  });

  it('keeps logical codes when the assignment is restricted', () => {
    assert.deepEqual(classifyProjectGroupScopeValues([' 108 ', '107', '107']), {
      mode: 'restricted',
      projectGroups: ['108', '107'],
    });
  });
});

describe('skuCategoryKeysOnAlias', () => {
  it('filters the alias category instead of the skus table name', () => {
    const rendered = renderScopeClause(
      skuCategoryKeysOnAlias(['DJ02-家具事业1部/Amazon项目1组-第一曲线-US/卧室-床'], 's'),
    );
    assert.match(rendered.sql, /s\.category/);
    assert.equal(rendered.sql.includes('"skus"'), false);
    assert.equal(
      rendered.params.includes('DJ02-家具事业1部/Amazon项目1组-第一曲线-US/卧室-床'),
      true,
    );
  });
});
