import {
  db,
  exceptionPushRules,
  exceptionPushLogs,
  exceptionPushSettings,
} from '@scm/db';
import { desc, eq, gte } from 'drizzle-orm';
import { isRuleDue } from './server/lib/exception-push/schedule.ts';

const now = new Date();
console.log('now UTC', now.toISOString());
console.log(
  'Shanghai',
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'full',
    timeStyle: 'medium',
  }).format(now),
);

const [settings] = await db.select().from(exceptionPushSettings).limit(1);
console.log('globalTestMode', settings?.globalTestMode);

const [rule] = await db
  .select()
  .from(exceptionPushRules)
  .where(eq(exceptionPushRules.code, 'neg_margin_by_team'))
  .limit(1);

console.log('rule', {
  runMode: rule.runMode,
  scheduleType: rule.scheduleType,
  scheduleConfig: rule.scheduleConfig,
  cooldownHours: rule.cooldownHours,
  lastRunAt: rule.lastRunAt?.toISOString?.(),
  routingMode: rule.routingMode,
});

for (const [label, utc] of [
  ['16:45', '2026-12-04T08:45:00Z'],
  ['17:00', '2026-12-04T09:00:00Z'],
  ['17:00 w/ lastRun', '2026-12-04T09:00:00Z'],
  ['now', now.toISOString()],
]) {
  const due = isRuleDue({
    scheduleType: rule.scheduleType,
    scheduleConfig: rule.scheduleConfig,
    lastRunAt:
      label.includes('lastRun') || label === 'now'
        ? rule.lastRunAt
        : null,
    now: new Date(utc === now.toISOString() ? now : utc),
  });
  // better construct
}

const probes = [
  { label: '17:00 lastRun=null', now: new Date('2026-12-04T09:00:05Z'), last: null },
  {
    label: '17:00 lastRun=actual',
    now: new Date('2026-12-04T09:00:05Z'),
    last: rule.lastRunAt,
  },
  {
    label: '17:00 lastRun=16:45',
    now: new Date('2026-12-04T09:00:05Z'),
    last: new Date('2026-12-04T08:45:00Z'),
  },
  {
    label: '17:00 lastRun=16:44 manual',
    now: new Date('2026-12-04T09:00:05Z'),
    last: new Date('2026-12-04T08:44:57Z'),
  },
];

for (const p of probes) {
  console.log(
    p.label,
    'due=',
    isRuleDue({
      scheduleType: rule.scheduleType,
      scheduleConfig: rule.scheduleConfig,
      lastRunAt: p.last,
      now: p.now,
    }),
  );
}

const since = new Date('2026-12-04T08:40:00Z');
const logs = await db
  .select()
  .from(exceptionPushLogs)
  .where(gte(exceptionPushLogs.createdAt, since))
  .orderBy(desc(exceptionPushLogs.createdAt))
  .limit(40);

console.log('\nlogs since 16:40 Shanghai:');
for (const l of logs) {
  console.log({
    at: l.createdAt?.toISOString?.(),
    code: l.ruleCode,
    trigger: l.triggerMode,
    test: l.isTestPush,
    orders: l.orderCount,
    formal: l.formalTargetName,
    status: l.status,
  });
}

process.exit(0);
