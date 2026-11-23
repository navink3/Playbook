/** `npm run seed -w @hub/connectors` reads .env like the app, without overriding settings (S-20). */
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import { runCli, UNREACHABLE_ENV } from '../../db/test/cli-environment.js';

const CLI = resolve(import.meta.dirname, '../src/seed-cli.ts');
let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.drop();
});

describe('connector catalogue seed command settings', () => {
  it('S-20: reads DATABASE_MIGRATION_URL from .env, and a setting already set wins', async () => {
    const fromFile = await runCli(CLI, UNREACHABLE_ENV);
    expect(fromFile.stderr).not.toMatch(/is not set/);
    expect(fromFile.code).not.toBe(0);
    const fromEnvironment = await runCli(CLI, UNREACHABLE_ENV, {
      DATABASE_MIGRATION_URL: db.ownerUrl,
    });
    expect(fromEnvironment.stdout).toContain('Connector catalogue loaded');
    expect(fromEnvironment.code).toBe(0);
  });
});
