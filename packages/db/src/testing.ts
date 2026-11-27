/**
 * Test helper: a fresh, fully migrated database per test file, dropped afterwards.
 * Uses DATABASE_MIGRATION_URL (hub_owner, which may create databases).
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { migrate } from './migrate.js';

export interface TestDatabase {
  /** hub_owner connection string. */
  ownerUrl: string;
  /** hub_app connection string: what the application uses, subject to row-level security. */
  appUrl: string;
  /** hub_auth connection string: the sign-in library only. */
  authUrl: string;
  /** hub_auditor connection string: the audit log copy and its check only (S-07). */
  auditUrl: string;
  name: string;
  drop(): Promise<void>;
}

const DEFAULT_OWNER_URL = 'postgres://hub_owner:hub_owner@localhost:5432/hub';

function withDatabase(
  url: string,
  database: string,
  user?: { name: string; password: string },
): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const base = process.env.DATABASE_MIGRATION_URL ?? DEFAULT_OWNER_URL;
  const name = `hub_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const ownerUrl = withDatabase(base, name);
  await migrate(ownerUrl);
  const appUrl = withDatabase(
    process.env.DATABASE_URL ?? base,
    name,
    process.env.DATABASE_URL ? undefined : { name: 'hub_app', password: 'hub_app' },
  );
  const authUrl = withDatabase(base, name, { name: 'hub_auth', password: 'hub_auth' });
  const auditUrl = withDatabase(base, name, { name: 'hub_auditor', password: 'hub_auditor' });
  return {
    ownerUrl,
    appUrl,
    authUrl,
    auditUrl,
    name,
    async drop() {
      const c = new pg.Client({ connectionString: base });
      await c.connect();
      try {
        // A connection that is still closing belongs to another role (hub_app or hub_auth), and
        // FORCE cannot terminate it ("permission denied to terminate process"). Wait and retry.
        for (let attempt = 1; ; attempt++) {
          try {
            await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
            return;
          } catch (error) {
            const code = (error as { code?: string }).code;
            const retryable = code === '42501' || code === '55006';
            if (!retryable || attempt >= 20) throw error;
            await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
          }
        }
      } finally {
        await c.end();
      }
    },
  };
}
