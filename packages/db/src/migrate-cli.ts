/**
 * `npm run db:migrate`: applies the migrations as hub_owner. Reads the nearest .env above the
 * working directory as the app does, without overriding settings already set (security review
 * S-20), and warns when a development password is used against a database on another machine
 * (S-03).
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { migrate } from './migrate.js';

/** Loads the nearest .env above the working directory; settings already set are kept. */
function loadEnvironmentFile(): void {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const file = join(dir, '.env');
    if (existsSync(file)) return process.loadEnvFile(file);
    if (dirname(dir) === dir) return;
  }
}

/** The passwords docker/postgres/roles.sql and docker-compose.yml give for local development. */
const DEVELOPMENT_PASSWORDS = new Set(['hub_owner', 'hub_app', 'hub_auth', 'postgres']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** A warning for each database setting that uses a development password on another machine. */
function developmentPasswordWarnings(): string[] {
  const warnings: string[] = [];
  for (const name of ['DATABASE_MIGRATION_URL', 'DATABASE_URL', 'DATABASE_AUTH_URL']) {
    const value = process.env[name];
    if (!value) continue;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      continue;
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!LOCAL_HOSTS.has(host) && DEVELOPMENT_PASSWORDS.has(decodeURIComponent(url.password)))
      warnings.push(
        `Warning: ${name} uses a development password on ${host}. Anyone who has read this ` +
          'project knows it. Create the roles with generated passwords (docs/operations/hosting.md).',
      );
  }
  return warnings;
}

loadEnvironmentFile();
const url = process.env.DATABASE_MIGRATION_URL;
if (!url) {
  console.error(
    'DATABASE_MIGRATION_URL is not set. Run `npm run setup` or copy .env.example to .env.',
  );
  process.exit(1);
}
for (const warning of developmentPasswordWarnings()) console.warn(warning);
await migrate(url);
console.log('Database is up to date.');
