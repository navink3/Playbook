/**
 * When a schedule next starts a run (change request 042: progress shows the next scheduled run).
 * Works in the schedule's own time zone, minute by minute only where it has to: a day that does
 * not match is skipped whole, an hour that does not match is skipped whole. Daylight saving is
 * handled by reading the local time again after every jump.
 */
import { parseSchedule, type Schedule } from './schedule.js';

const MINUTE = 60_000;

/** Looked ahead at most this far; a schedule that never fires in that time (30 February) has none. */
const HORIZON_DAYS = 400;

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

interface LocalTime {
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
}

function localReader(timezone: string): (at: number) => LocalTime {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hourCycle: 'h23',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
  });
  return (at) => {
    const parts: Record<string, string> = {};
    for (const p of format.formatToParts(new Date(at))) parts[p.type] = p.value;
    return {
      month: Number(parts.month),
      day: Number(parts.day),
      weekday: WEEKDAYS[parts.weekday ?? ''] ?? 0,
      hour: Number(parts.hour),
      minute: Number(parts.minute),
    };
  };
}

/** Cron's day rule: with both day fields restricted, either may match. */
function dayMatches(s: Schedule, t: LocalTime): boolean {
  if (!s.anyMonth && !s.months.includes(t.month)) return false;
  const byDate = s.daysOfMonth.includes(t.day);
  const byWeekday = s.daysOfWeek.includes(t.weekday);
  if (!s.anyDayOfMonth && !s.anyDayOfWeek) return byDate || byWeekday;
  return byDate && byWeekday;
}

/**
 * The first time after `after` (to the minute) that a five-field schedule fires in its time
 * zone, or undefined when the schedule cannot be read or does not fire within about a year.
 */
export function nextScheduledTime(cron: string, timezone: string, after: Date): Date | undefined {
  const schedule = parseSchedule(cron);
  if ('problem' in schedule) return undefined;
  let read: (at: number) => LocalTime;
  try {
    read = localReader(timezone);
  } catch {
    return undefined;
  }
  let at = Math.floor(after.getTime() / MINUTE) * MINUTE + MINUTE;
  const end = at + HORIZON_DAYS * 24 * 60 * MINUTE;
  while (at < end) {
    const t = read(at);
    if (!dayMatches(schedule, t)) {
      // To the next local midnight, less an hour so a 23-hour day is never jumped past.
      const toMidnight = (24 - t.hour) * 60 - t.minute;
      at += Math.max(toMidnight - 60, 60 - t.minute) * MINUTE;
      continue;
    }
    if (!schedule.hours.includes(t.hour)) {
      at += (60 - t.minute) * MINUTE;
      continue;
    }
    if (!schedule.minutes.includes(t.minute)) {
      const next = schedule.minutes.find((m) => m > t.minute);
      at += ((next ?? 60) - t.minute) * MINUTE;
      continue;
    }
    return new Date(at);
  }
  return undefined;
}
