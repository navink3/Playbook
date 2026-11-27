import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// The browser tests use their own database, one per working copy (hub_e2e_ plus a code from the
// folder's path), never the shared `hub` database people use by hand. The app, the test helpers
// and the seed scripts all read these settings before .env, which fills in the rest. Workers
// load this file again and inherit the settings, so the database is prepared only once.
if (!process.env.E2E_DATABASE_READY) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const root = resolve('.');
  const name =
    process.env.E2E_DATABASE ??
    `hub_e2e_${createHash('sha256').update(root).digest('hex').slice(0, 10)}`;
  const owner =
    process.env.DATABASE_MIGRATION_URL ?? 'postgres://hub_owner:hub_owner@localhost:5432/hub';
  const inDatabase = (url: string): string => {
    const u = new URL(url);
    u.pathname = `/${name}`;
    return u.toString();
  };
  process.env.E2E_ADMIN_URL = owner;
  process.env.DATABASE_MIGRATION_URL = inDatabase(owner);
  process.env.DATABASE_URL = inDatabase(
    process.env.DATABASE_URL ?? 'postgres://hub_app:hub_app@localhost:5432/hub',
  );
  // The worker's hourly audit log copy (security review S-07) copies this database's log.
  process.env.DATABASE_AUDIT_URL = inDatabase(
    process.env.DATABASE_AUDIT_URL ?? 'postgres://hub_auditor:hub_auditor@localhost:5432/hub',
  );
  process.env.DATABASE_AUTH_URL = inDatabase(
    process.env.DATABASE_AUTH_URL ?? 'postgres://hub_auth:hub_auth@localhost:5432/hub',
  );
  // Uploaded files go to their own folder too.
  process.env.STORAGE_LOCAL_ROOT = './storage/e2e';
  execFileSync('node', ['scripts/e2e-database.mjs'], { stdio: 'inherit', env: process.env });
  process.env.E2E_DATABASE_READY = name;
}

// E2E_PORT lets several working copies run their browser tests side by side, each against its
// own server. Default 3100, so the tests never use a server someone started by hand on 3000.
const port = process.env.E2E_PORT ?? '3100';
const appUrl = `http://localhost:${port}`;
// E2E_SERVER=dev runs the tests against the development server instead of a production build.
// The development server builds each screen on first visit and reloads open pages while it does,
// which can interrupt a test mid-step, so the default is a production build.
const useDevServer = process.env.E2E_SERVER === 'dev';

export default defineConfig({
  testDir: './tests/e2e',
  // The development server compiles each screen on its first visit, which can take many seconds.
  timeout: 90_000,
  fullyParallel: false,
  // One test at a time: the development server rebuilds and reloads open pages when another test
  // opens a screen for the first time, which breaks a test in the middle of a step.
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: appUrl, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: useDevServer
      ? 'npm run dev'
      : 'npm run build -w @hub/web && npm run start -w @hub/web',
    url: `${appUrl}/api/health`,
    // Every browser test signs up from this machine's one address, so the hourly limit on new
    // accounts from one address (SIGN_UPS_PER_HOUR, 10 by default) is raised for them.
    env: { PORT: port, APP_URL: appUrl, SIGN_UPS_PER_HOUR: '1000' },
    // A server already on this port may be using another database, so it is never reused unless
    // E2E_REUSE_SERVER=1 says it was started for these tests.
    reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
    timeout: useDevServer ? 120_000 : 300_000,
  },
});
