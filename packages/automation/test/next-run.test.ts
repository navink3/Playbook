/**
 * When a schedule next starts a run (change request 042): in the schedule's own time zone, across
 * daylight saving changes, with cron's day rules.
 */
import { describe, expect, it } from 'vitest';
import { nextScheduledTime } from '../src/validate/validate.js';

const next = (cron: string, timezone: string, after: string) =>
  nextScheduledTime(cron, timezone, new Date(after))?.toISOString();

describe('nextScheduledTime', () => {
  it('finds the next quarter past the hour, never the minute it is asked at', () => {
    expect(next('15 * * * *', 'UTC', '2026-11-25T10:15:00.000Z')).toBe('2026-11-25T11:15:00.000Z');
    expect(next('15 * * * *', 'UTC', '2026-11-25T10:14:30.000Z')).toBe('2026-11-25T10:15:00.000Z');
  });

  it('keeps 9 o’clock in London across the change to summer time', () => {
    expect(next('0 9 * * *', 'Europe/London', '2026-03-28T10:00:00.000Z')).toBe(
      '2026-03-29T08:00:00.000Z',
    );
    expect(next('0 9 * * *', 'Europe/London', '2026-03-27T10:00:00.000Z')).toBe(
      '2026-03-28T09:00:00.000Z',
    );
  });

  it('does not jump past midnight on a 23-hour day', () => {
    // Sunday 29 March 2026 has 23 hours in London; the next Monday midnight is 23:00 UTC.
    expect(next('0 0 * * 1', 'Europe/London', '2026-03-29T00:30:00.000Z')).toBe(
      '2026-03-29T23:00:00.000Z',
    );
  });

  it('works in a time zone half an hour off the hour', () => {
    expect(next('0 9 * * *', 'Asia/Kolkata', '2026-01-01T00:00:00.000Z')).toBe(
      '2026-01-01T03:30:00.000Z',
    );
  });

  it('runs on a matching date or weekday when both are given, as cron does', () => {
    // The 1st of the month, or any Monday: after Sunday 1 November 2026, Monday the 2nd.
    expect(next('0 6 1 * 1', 'UTC', '2026-11-01T07:00:00.000Z')).toBe('2026-11-02T06:00:00.000Z');
  });

  it('finds a schedule that runs once a year', () => {
    expect(next('30 8 1 1 *', 'UTC', '2026-11-25T00:00:00.000Z')).toBe('2027-01-01T08:30:00.000Z');
  });

  it('gives nothing for a schedule that cannot be read, never fires, or a time zone that does not exist', () => {
    expect(next('every day', 'UTC', '2026-11-25T00:00:00.000Z')).toBeUndefined();
    expect(next('0 9 30 2 *', 'UTC', '2026-11-25T00:00:00.000Z')).toBeUndefined();
    expect(next('0 9 * * *', 'Mars/Olympus', '2026-11-25T00:00:00.000Z')).toBeUndefined();
  });
});
