import { describe, expect, it } from 'vitest';
import { safeNext } from './form-state';

const ORIGIN = 'http://localhost:3000';

/** Where a browser would go if redirected to this value from the app. */
const lands = (value: string) => new URL(value, ORIGIN).origin;

describe('safeNext: only a path inside the app may follow sign-in', () => {
  it('keeps paths inside the app, with their query and fragment', () => {
    expect(safeNext('/settings/members')).toBe('/settings/members');
    expect(safeNext('/repositories/1?tab=history#top')).toBe('/repositories/1?tab=history#top');
  });

  it.each([
    ['//evil.example'],
    ['/\\evil.example'],
    ['/\t/evil.example'],
    ['/\n/evil.example'],
    ['/\r/evil.example'],
    ['/ /evil.example'.replace(' ', '\u0000')],
    ['https://evil.example'],
    ['evil.example'],
    ['javascript:alert(1)'],
    // Security review S-05: dot segments that leave "//" behind once parsed.
    ['/.//evil.example'],
    ['/..//evil.example'],
    ['/%2e//evil.example'],
    ['/%2e//evil.example/x'],
    ['/%2E%2E//evil.example'],
    ['/a/..//evil.example'],
  ])('refuses %j, which would leave the app', (value) => {
    const out = safeNext(value);
    expect(out).toBe('/');
    expect(lands(out)).toBe(ORIGIN);
  });

  it('never returns anything that leads to another site', () => {
    for (const ch of ['\t', '\n', '\r', '\\', '/', '\u000b', '\u000c', '\u0000', '\u007f']) {
      const out = safeNext(`/${ch}/evil.example`, '/fallback');
      expect(lands(out)).toBe(ORIGIN);
    }
    for (const dots of ['.', '..', '%2e', '%2E', '%2e%2e', '.%2e', 'a/..', 'a/../.'])
      for (const slashes of ['//', '///', '/./'])
        expect(lands(safeNext(`/${dots}${slashes}evil.example`, '/fallback'))).toBe(ORIGIN);
  });

  it('uses the fallback for anything that is not text', () => {
    expect(safeNext(undefined, '/organisations/new')).toBe('/organisations/new');
    expect(safeNext(42)).toBe('/');
  });
});
