/** `npm run db:migrate` reads .env (S-20) and warns about development passwords elsewhere (S-03). */
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';
import { runCli, UNREACHABLE_ENV } from './cli-environment.js';

const CLI = resolve(import.meta.dirname, '../src/migrate-cli.ts');
let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.drop();
});

describe('migrate command settings', () => {
  it('S-20: reads DATABASE_MIGRATION_URL from .env when it is not set', async () => {
    const result = await runCli(CLI, UNREACHABLE_ENV);
    expect(result.stderr).not.toMatch(/is not set/);
    // It tried the database named in .env, which is not there.
    expect(result.code).not.toBe(0);
  });

  it('S-20: a setting already set wins over .env', async () => {
    const result = await runCli(CLI, UNREACHABLE_ENV, { DATABASE_MIGRATION_URL: db.ownerUrl });
    expect(result.stdout).toContain('Database is up to date.');
    expect(result.code).toBe(0);
  });

  it('S-03: warns when a development password is used against another machine', async () => {
    const remote = await runCli(
      CLI,
      'DATABASE_MIGRATION_URL=postgres://hub_owner:hub_owner@db.hub.invalid:5432/hub\n' +
        'DATABASE_URL=postgres://hub_app:hub_app@db.hub.invalid:5432/hub\n' +
        'DATABASE_AUTH_URL=postgres://hub_auth:generated-password@db.hub.invalid:5432/hub\n',
    );
    expect(remote.stderr).toMatch(/DATABASE_MIGRATION_URL uses a development password/);
    expect(remote.stderr).toMatch(/DATABASE_URL uses a development password/);
    expect(remote.stderr).not.toMatch(/DATABASE_AUTH_URL uses/);
    // Locally the development passwords are expected, so nothing is said.
    const local = await runCli(CLI, '', { DATABASE_MIGRATION_URL: db.ownerUrl });
    expect(local.stderr).not.toMatch(/development password/);
    expect(local.code).toBe(0);
  });
});
