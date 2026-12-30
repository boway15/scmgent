function parseHm(hm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

type ShanghaiParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0=Sun..6=Sat
  minutes: number;
  ymd: string;
  hm: string;
};

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function shanghaiParts(now: Date): ShanghaiParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = Object.fromEntries(
    fmt
      .formatToParts(now)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour === '24' ? '0' : parts.hour);
  const minute = Number(parts.minute);
  const weekday = WEEKDAY_MAP[parts.weekday] ?? 1;
  return {
    year,
    month,
    day,
    hour,
    minute,
    weekday,
    minutes: hour * 60 + minute,
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

function matchCronField(expr: string, value: number, min: number, max: number): boolean {
  const trimmed = expr.trim();
  if (!trimmed || trimmed === '*') return true;
  for (const part of trimmed.split(',')) {
    const seg = part.trim();
    if (!seg) continue;
    const [rangePart, stepPart] = seg.split('/');
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isFinite(step) || step <= 0) continue;

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }
    if (rangePart.includes('-')) {
      const [aStr, bStr] = rangePart.split('-');
      const a = Number(aStr);
      const b = Number(bStr);
      if (Number.isFinite(a) && Number.isFinite(b) && value >= a && value <= b) {
        if ((value - a) % step === 0) return true;
      }
      continue;
    }
    const exact = Number(rangePart);
    if (Number.isFinite(exact) && exact >= min && exact <= max && value === exact) {
      return true;
    }
  }
  return false;
}

export function matchSimpleCron(cronExpr: string, parts: ShanghaiParts): boolean {
  const tokens = cronExpr.trim().split(/\s+/);
  if (tokens.length !== 5) return false;
  const [minExpr, hourExpr, domExpr, monExpr, dowExpr] = tokens;
  // cron 中 7 也表示周日
  const dowMatch =
    matchCronField(dowExpr, parts.weekday, 0, 7) ||
    (parts.weekday === 0 && matchCronField(dowExpr, 7, 0, 7));
  return (
    matchCronField(minExpr, parts.minute, 0, 59) &&
    matchCronField(hourExpr, parts.hour, 0, 23) &&
    matchCronField(domExpr, parts.day, 1, 31) &&
    matchCronField(monExpr, parts.month, 1, 12) &&
    dowMatch
  );
}

export function isRuleDue(params: {
  scheduleType: string;
  scheduleConfig: Record<string, unknown> | null | undefined;
  lastRunAt: Date | null | undefined;
  now?: Date;
}): boolean {
  const now = params.now ?? new Date();
  const cfg = params.scheduleConfig ?? {};
  const parts = shanghaiParts(now);

  // 仅工作日（周一~周五）
  if (cfg.weekdaysOnly === true && (parts.weekday === 0 || parts.weekday === 6)) {
    return false;
  }

  if (params.scheduleType === 'cron') {
    const expr = String(cfg.cron ?? '').trim();
    if (!expr) return false;
    // 在 15 分钟 cron 轮询下，检查当前分钟及过去 14 分钟内是否命中
    const last = params.lastRunAt ? shanghaiParts(params.lastRunAt) : null;
    for (let delta = 0; delta < 15; delta += 1) {
      const probe = new Date(now.getTime() - delta * 60_000);
      const p = shanghaiParts(probe);
      if (matchSimpleCron(expr, p)) {
        if (last && last.ymd === p.ymd && last.minutes >= p.minutes) {
          return false;
        }
        return true;
      }
    }
    return false;
  }

  if (params.scheduleType === 'daily_times') {
    const times = Array.isArray(cfg.times) ? cfg.times.map(String) : [];
    const last = params.lastRunAt ? shanghaiParts(params.lastRunAt) : null;
    for (const t of times) {
      const targetMin = parseHm(t);
      if (targetMin == null) continue;
      // 支持在目标时刻起 15 分钟窗口内触发一次（适配 */15 cron；含 +15 分档以兜住 16:15:00 略晚启动）
      if (parts.minutes >= targetMin && parts.minutes <= targetMin + 15) {
        if (last && last.ymd === parts.ymd && last.minutes >= targetMin) {
          continue;
        }
        return true;
      }
    }
    return false;
  }

  // interval
  const intervalMinutes = Number(cfg.minutes ?? 30);
  const active = cfg.activeHours as { start?: string; end?: string } | undefined;
  if (active?.start && active?.end) {
    const start = parseHm(active.start);
    const end = parseHm(active.end);
    if (start != null && end != null) {
      if (start <= end) {
        if (parts.minutes < start || parts.minutes > end) return false;
      } else if (parts.minutes < start && parts.minutes > end) {
        return false;
      }
    }
  }

  if (!params.lastRunAt) return true;
  const elapsedMs = now.getTime() - params.lastRunAt.getTime();
  return elapsedMs >= Math.max(1, intervalMinutes) * 60_000;
}

export function isLedgerInCooldown(params: {
  lastPushedAt: Date | null | undefined;
  cooldownHours: number;
  now?: Date;
}): boolean {
  if (!params.lastPushedAt) return false;
  const hours = Number(params.cooldownHours);
  if (!Number.isFinite(hours)) return true;
  // -1（或任意负数）＝不冷却，每次命中都推
  if (hours < 0) return false;
  // 0＝仅推一次：有过推送记录后永久视为冷却中
  if (hours === 0) return true;
  const now = params.now ?? new Date();
  return now.getTime() - params.lastPushedAt.getTime() < hours * 3600_000;
}
