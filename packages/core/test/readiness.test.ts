/**
 * Review after Wave 9, findings 9 and 11: a server refuses to start with settings that would make
 * every visitor one network address on a hosted copy, and can say whether its database answers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '@hub/db';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import { checkStartupSettings, databaseReady, startupProblems } from '../src/index.js';

describe('review finding 9: unsafe settings stop the server starting', () => {
  it('an https address with no trusted proxy is refused, naming the setting', () => {
    for (const hops of [undefined, '', '0', ' 0 ']) {
      const problems = startupProblems({
        APP_URL: 'https://hub.example.com',
        ...(hops === undefined ? {} : { TRUSTED_PROXY_HOPS: hops }),
      });
      expect(problems, String(hops)).toHaveLength(1);
      expect(problems[0]).toContain('TRUSTED_PROXY_HOPS');
      expect(problems[0]).toContain('docs/operations/hosting.md');
    }
  });

  it('an https address behind a named proxy, and this machine’s own address, are accepted', () => {
    expect(
      startupProblems({ APP_URL: 'https://hub.example.com', TRUSTED_PROXY_HOPS: '1' }),
    ).toEqual([]);
    expect(startupProblems({ APP_URL: 'http://localhost:3000', TRUSTED_PROXY_HOPS: '0' })).toEqual(
      [],
    );
    expect(startupProblems({ APP_URL: 'http://localhost:3000' })).toEqual([]);
    expect(startupProblems({})).toEqual([]);
  });

  it('checkStartupSettings throws one plain error listing the problems, or nothing', () => {
    const saved = { url: process.env.APP_URL, hops: process.env.TRUSTED_PROXY_HOPS };
    try {
      process.env.APP_URL = 'https://hub.example.com';
      process.env.TRUSTED_PROXY_HOPS = '0';
      expect(() => checkStartupSettings()).toThrow(/cannot start with these settings/);
      process.env.TRUSTED_PROXY_HOPS = '1';
      expect(() => checkStartupSettings()).not.toThrow();
    } finally {
      for (const [name, value] of [
        ['APP_URL', saved.url],
        ['TRUSTED_PROXY_HOPS', saved.hops],
      ] as const)
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });
});

describe('review finding 11: the server can say whether it can serve', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb?.drop();
  });

  it('ready when the database answers; not ready, without throwing, when it cannot be reached', async () => {
    const working = createDatabase(tdb.appUrl, { max: 1 });
    try {
      expect(await databaseReady(working.db)).toBe(true);
    } finally {
      await working.close();
    }
    // Nothing listens on port 1 of this machine.
    const unreachable = createDatabase('postgres://hub_app:hub_app@127.0.0.1:1/hub', { max: 1 });
    try {
      expect(await databaseReady(unreachable.db)).toBe(false);
    } finally {
      await unreachable.close();
    }
  });
});
