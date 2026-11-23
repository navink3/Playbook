/**
 * When a schedule was last due: the latest minute at or before a time that a five-field cron
 * matches, in the schedule's time zone. A scheduled run is for that minute (RunTrigger.scheduledFor),
 * which is what makes a schedule fire once per period however often its job is delivered.
 */
import { parseSchedule, type Schedule } from '../validate/schedule.js';

const MINUTE = 60_000;
/** How far back to look: a schedule that fires at least once a year is found. */
const LOOK_BACK_MINUTES = 400 * 24 * 60;

interface WallTime {
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function wallTime(at: number, timezone: string): WallTime {
  let format = formatters.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
      hourCycle: 'h23',
    });
    formatters.set(timezone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
  return {
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday ?? ''] ?? 0,
  };
}

function dayMatches(schedule: Schedule, wall: WallTime): boolean {
  const byMonthDay = schedule.daysOfMonth.includes(wall.day);
  const byWeekday = schedule.daysOfWeek.some((d) => d % 7 === wall.weekday);
  // Cron: when both are restricted, either may match.
  if (schedule.anyDayOfMonth && schedule.anyDayOfWeek) return true;
  if (schedule.anyDayOfMonth) return byWeekday;
  if (schedule.anyDayOfWeek) return byMonthDay;
  return byMonthDay || byWeekday;
}

/**
 * The latest time at or before `at` (to the minute) when the schedule was due, or null when it was
 * not due in the last 400 days or cannot be read.
 */
export function previousFiring(cron: string, timezone: string, at: Date): Date | null {
  const schedule = parseSchedule(cron);
  if ('problem' in schedule) return null;
  const months = new Set(schedule.months);
  const hours = new Set(schedule.hours);
  const minutes = new Set(schedule.minutes);
  let t = Math.floor(at.getTime() / MINUTE) * MINUTE;
  const stop = t - LOOK_BACK_MINUTES * MINUTE;
  while (t >= stop) {
    const wall = wallTime(t, timezone);
    // Jumps land up to an hour short of the boundary, so a change of clocks never skips a match.
    if (!months.has(wall.month)) {
      t -= Math.max(1, (wall.day - 1) * 1440 + wall.hour * 60 + wall.minute + 1 - 60) * MINUTE;
    } else if (!dayMatches(schedule, wall)) {
      t -= Math.max(1, wall.hour * 60 + wall.minute + 1 - 60) * MINUTE;
    } else if (!hours.has(wall.hour)) {
      t -= (wall.minute + 1) * MINUTE;
    } else if (!minutes.has(wall.minute)) {
      const earlier = schedule.minutes.filter((m) => m < wall.minute);
      t -= (earlier.length > 0 ? wall.minute - Math.max(...earlier) : wall.minute + 1) * MINUTE;
    } else {
      return new Date(t);
    }
  }
  return null;
}
