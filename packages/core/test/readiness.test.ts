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
    const saved = {
      url: process.env.APP_URL,
      hops: process.env.TRUSTED_PROXY_HOPS,
      migration: process.env.DATABASE_MIGRATION_URL,
    };
    try {
      // Hosted, the running server holds no migration password (S-07; tested below).
      process.env.DATABASE_MIGRATION_URL = '';
      process.env.APP_URL = 'https://hub.example.com';
      process.env.TRUSTED_PROXY_HOPS = '0';
      expect(() => checkStartupSettings()).toThrow(/cannot start with these settings/);
      process.env.TRUSTED_PROXY_HOPS = '1';
      expect(() => checkStartupSettings()).not.toThrow();
    } finally {
      for (const [name, value] of [
        ['APP_URL', saved.url],
        ['TRUSTED_PROXY_HOPS', saved.hops],
        ['DATABASE_MIGRATION_URL', saved.migration],
      ] as const)
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });
});

describe('security review S-07: hosted servers hold no migration password, and the worker copies the audit log', () => {
  const hosted = { APP_URL: 'https://hub.example.com', TRUSTED_PROXY_HOPS: '1' };
  const migration = 'postgres://hub_owner:secret@db:5432/hub';
  const audit = 'postgres://hub_auditor:secret@db:5432/hub';

  it('a hosted web app or worker with DATABASE_MIGRATION_URL is refused, naming it', () => {
    for (const server of ['web', 'worker'] as const) {
      const problems = startupProblems(
        { ...hosted, DATABASE_MIGRATION_URL: migration, DATABASE_AUDIT_URL: audit },
        server,
      );
      expect(problems, server).toHaveLength(1);
      expect(problems[0]).toContain('DATABASE_MIGRATION_URL');
    }
  });

  it('a hosted worker without DATABASE_AUDIT_URL is refused; the web app does not need it', () => {
    const problems = startupProblems(hosted, 'worker');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('DATABASE_AUDIT_URL');
    expect(startupProblems(hosted, 'web')).toEqual([]);
    expect(startupProblems({ ...hosted, DATABASE_AUDIT_URL: audit }, 'worker')).toEqual([]);
  });

  it('on this machine (not https) both are allowed, as for development', () => {
    expect(
      startupProblems(
        { APP_URL: 'http://localhost:3000', DATABASE_MIGRATION_URL: migration },
        'worker',
      ),
    ).toEqual([]);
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
