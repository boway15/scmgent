/**
 * Keep packages/db/drizzle/meta/_journal.json aligned with numbered SQL files.
 *
 * drizzle-orm 0.30 applies a migration only when its `when` is greater than the
 * latest created_at already stored in drizzle.__drizzle_migrations. Existing
 * timestamps must stay unchanged: raising them would replay later migrations
 * on the production database. Missing files are inserted in filename order and
 * given timestamps strictly inside the gap between their neighbors, so an
 * already-migrated database skips them and an empty database runs them in order.
 *
 * patch_*.sql is a one-off data script and is intentionally not a migration.
 *
 * Usage:
 *   node packages/db/scripts/rebuild-journal.mjs
 *   node packages/db/scripts/rebuild-journal.mjs --check
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const drizzleDir = join(dirname(fileURLToPath(import.meta.url)), '../drizzle');
const journalPath = join(drizzleDir, 'meta/_journal.json');
const checkOnly = process.argv.includes('--check');

const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
const sqlTags = readdirSync(drizzleDir)
  .filter((name) => /^\d{4}_.+\.sql$/.test(name))
  .map((name) => name.slice(0, -'.sql'.length));

const known = new Set(sqlTags);
const extras = journal.entries.filter((entry) => !known.has(entry.tag)).map((entry) => entry.tag);
if (extras.length > 0) {
  console.error(`journal tags without SQL: ${extras.join(', ')}`);
  process.exit(1);
}

function compareTags(left, right) {
  return left.localeCompare(right, 'en', { numeric: true });
}

const present = new Set(journal.entries.map((entry) => entry.tag));
const missing = sqlTags.filter((tag) => !present.has(tag)).sort(compareTags);
const originalWhen = new Map(journal.entries.map((entry) => [entry.tag, entry.when]));
const originalMaxWhen = Math.max(...journal.entries.map((entry) => entry.when));

const entries = journal.entries.map((entry) => ({ ...entry }));
for (const tag of missing) {
  const insertAt = entries.findIndex((entry) => compareTags(entry.tag, tag) > 0);
  if (insertAt <= 0) {
    console.error(`refusing to place ${tag} outside existing migration history`);
    process.exit(1);
  }
  entries.splice(insertAt, 0, {
    version: '6',
    when: null,
    tag,
    breakpoints: true,
    isNew: true,
  });
}

for (let index = 0; index < entries.length; index += 1) {
  if (!entries[index].isNew) continue;
  const start = index;
  while (index < entries.length && entries[index].isNew) index += 1;
  const previous = entries[start - 1];
  const next = entries[index];
  if (!previous || !next || !(previous.when < next.when)) {
    console.error(`no timestamp gap for ${entries[start].tag}`);
    process.exit(1);
  }
  const count = index - start;
  const step = Math.floor((next.when - previous.when) / (count + 1));
  if (step < 1) {
    console.error(`timestamp gap before ${next.tag} cannot fit ${count} migration(s)`);
    process.exit(1);
  }
  for (let offset = 0; offset < count; offset += 1) {
    const when = previous.when + step * (offset + 1);
    if (when <= previous.when || when >= next.when) {
      console.error(`timestamp for ${entries[start + offset].tag} escaped its gap`);
      process.exit(1);
    }
    entries[start + offset].when = when;
  }
  index -= 1;
}

const seenWhen = new Set();
entries.forEach((entry, index) => {
  delete entry.isNew;
  entry.idx = index;
  entry.version = '6';
  entry.breakpoints = true;
  if (seenWhen.has(entry.when)) {
    console.error(`duplicate when ${entry.when} at ${entry.tag}`);
    process.exit(1);
  }
  seenWhen.add(entry.when);
  if (index > 0 && entry.when <= entries[index - 1].when) {
    console.error(`when is not increasing at ${entry.tag}`);
    process.exit(1);
  }
  if (originalWhen.has(entry.tag) && originalWhen.get(entry.tag) !== entry.when) {
    console.error(`refusing to change when for applied migration ${entry.tag}`);
    process.exit(1);
  }
});

const nextMaxWhen = entries[entries.length - 1].when;
if (nextMaxWhen !== originalMaxWhen) {
  console.error(`refusing to change latest when from ${originalMaxWhen} to ${nextMaxWhen}`);
  process.exit(1);
}

const nextJournal = {
  version: journal.version,
  dialect: journal.dialect,
  entries,
};
const rendered = `${JSON.stringify(nextJournal, null, 2)}\n`;
const current = readFileSync(journalPath, 'utf8');

if (missing.length === 0 && rendered === current) {
  console.log(`journal ok (${entries.length} entries)`);
  process.exit(0);
}

if (checkOnly) {
  console.error(`journal out of date, missing ${missing.length}: ${missing.join(', ')}`);
  process.exit(1);
}

writeFileSync(journalPath, rendered);
console.log(`inserted ${missing.length} migration(s):`);
for (const tag of missing) console.log(`  ${tag}`);
console.log(`journal now has ${entries.length} entries; latest when unchanged (${originalMaxWhen})`);
