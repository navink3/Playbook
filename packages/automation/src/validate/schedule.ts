/**
 * Schedules: five-field cron (minute hour day-of-month month day-of-week), read into the sets of
 * values each field allows, checked against DEFAULT_LIMITS.minScheduleIntervalMinutes and
 * described in plain language.
 */
import { DEFAULT_LIMITS, type IssueCode } from '@playbook/contracts';

export interface Schedule {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  /** 0 is Sunday. */
  daysOfWeek: number[];
  /** Which of day-of-month and day-of-week were left as "*". */
  anyDayOfMonth: boolean;
  anyDayOfWeek: boolean;
  anyMonth: boolean;
}

const MONTH_NAMES = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

interface FieldSpec {
  name: string;
  min: number;
  max: number;
  names?: string[];
  /** The value names start at (1 for months, 0 for days). */
  namesFrom?: number;
}

const FIELDS: FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of the month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTH_NAMES, namesFrom: 1 },
  { name: 'day of the week', min: 0, max: 7, names: DAY_NAMES, namesFrom: 0 },
];

function parseValue(text: string, field: FieldSpec): number | undefined {
  if (/^\d+$/.test(text)) return Number(text);
  const index = field.names?.indexOf(text.toUpperCase()) ?? -1;
  return index >= 0 ? index + (field.namesFrom ?? 0) : undefined;
}

function parseField(text: string, field: FieldSpec): number[] | string {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined || range === undefined || range === '')
      return `The ${field.name} part "${part}" is not in a form that can be read.`;
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1)
        return `The ${field.name} part "${part}" has a step that is not a whole number above 0.`;
      step = Number(stepText);
    }
    let from: number | undefined;
    let to: number | undefined;
    if (range === '*') {
      from = field.min;
      to = field.max;
    } else {
      const [a, b, more] = range.split('-');
      if (more !== undefined || a === undefined)
        return `The ${field.name} part "${part}" is not in a form that can be read.`;
      from = parseValue(a, field);
      to = b === undefined ? (stepText !== undefined ? field.max : from) : parseValue(b, field);
    }
    if (from === undefined || to === undefined)
      return `The ${field.name} part "${part}" is not a number or a name that can be read.`;
    if (from < field.min || to > field.max || from > to)
      return `The ${field.name} part "${part}" is outside ${field.min} to ${field.max}.`;
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return [...values].sort((x, y) => x - y);
}

/** Reads a five-field cron schedule, or says what is wrong with it. */
export function parseSchedule(cron: string): Schedule | { problem: string } {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5)
    return {
      problem:
        'A schedule has five parts: minute, hour, day of the month, month and day of the week.',
    };
  const sets: number[][] = [];
  for (const [i, field] of FIELDS.entries()) {
    const parsed = parseField(parts[i]!, field);
    if (typeof parsed === 'string') return { problem: parsed };
    sets.push(parsed);
  }
  const weekdays = [...new Set(sets[4]!.map((d) => d % 7))].sort((x, y) => x - y);
  return {
    minutes: sets[0]!,
    hours: sets[1]!,
    daysOfMonth: sets[2]!,
    months: sets[3]!,
    daysOfWeek: weekdays,
    anyDayOfMonth: parts[2] === '*',
    anyDayOfWeek: parts[4] === '*',
    anyMonth: parts[3] === '*',
  };
}

/** Whether a time zone name is one the runner can use. */
export function isKnownTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export interface ScheduleProblem {
  part: 'cron' | 'timezone';
  code: IssueCode;
  hint: string;
}

/**
 * The shortest time between two firings, in minutes, over the times of day it fires (and from the
 * last of one day to the first of the next, as consecutive days may both fire).
 */
export function shortestGapMinutes(schedule: Schedule): number {
  const times = schedule.hours
    .flatMap((h) => schedule.minutes.map((m) => h * 60 + m))
    .sort((a, b) => a - b);
  let shortest = 24 * 60;
  for (let i = 1; i < times.length; i++) shortest = Math.min(shortest, times[i]! - times[i - 1]!);
  if (times.length > 1) shortest = Math.min(shortest, times[0]! + 24 * 60 - times.at(-1)!);
  return shortest;
}

/**
 * Problems with a schedule: a cron that cannot be read, one that fires more often than
 * DEFAULT_LIMITS.minScheduleIntervalMinutes, and an unknown time zone.
 */
export function checkSchedule(cron: string, timezone: string): ScheduleProblem[] {
  const problems: ScheduleProblem[] = [];
  const parsed = parseSchedule(cron);
  if ('problem' in parsed)
    problems.push({ part: 'cron', code: 'invalid-format', hint: parsed.problem });
  else if (shortestGapMinutes(parsed) < DEFAULT_LIMITS.minScheduleIntervalMinutes)
    problems.push({
      part: 'cron',
      code: 'out-of-range',
      hint: `It would run more than once an hour. Automations may run at most once every ${DEFAULT_LIMITS.minScheduleIntervalMinutes} minutes: choose one minute of the hour, such as "0 9 * * 1" for 09:00 every Monday.`,
    });
  if (!isKnownTimeZone(timezone))
    problems.push({
      part: 'timezone',
      code: 'not-an-option',
      hint: 'Use a time zone name such as Europe/London.',
    });
  return problems;
}

const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_LABELS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${s}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A schedule in plain language: "every Monday at 09:00 (Europe/London time)". */
export function describeSchedule(cron: string, timezone: string): string {
  const parsed = parseSchedule(cron);
  if ('problem' in parsed) return `on the schedule "${cron}" (${timezone} time)`;
  const minute = parsed.minutes.length === 1 ? parsed.minutes[0]! : undefined;
  let time: string;
  if (minute !== undefined && parsed.hours.length === 24)
    time = minute === 0 ? 'every hour, on the hour' : `every hour at ${minute} minutes past`;
  else if (minute !== undefined && parsed.hours.length <= 6)
    time = `at ${list(parsed.hours.map((h) => `${pad(h)}:${pad(minute)}`))}`;
  else if (minute !== undefined)
    time = `at ${minute} minutes past ${parsed.hours.length} chosen hours`;
  else time = `at minutes ${list(parsed.minutes.map(String))} past the hour`;

  let days: string;
  if (parsed.anyDayOfMonth && parsed.anyDayOfWeek) days = 'every day';
  else if (parsed.anyDayOfMonth)
    days = `every ${list(parsed.daysOfWeek.map((d) => DAY_LABELS[d]!))}`;
  else if (parsed.anyDayOfWeek)
    days = `on the ${list(parsed.daysOfMonth.map(ordinal))} of the month`;
  else
    days = `on the ${list(parsed.daysOfMonth.map(ordinal))} of the month and every ${list(parsed.daysOfWeek.map((d) => DAY_LABELS[d]!))}`;
  const months = parsed.anyMonth
    ? ''
    : ` in ${list(parsed.months.map((m) => MONTH_LABELS[m - 1]!))}`;
  return `${days}${months}, ${time} (${timezone} time)`;
}
