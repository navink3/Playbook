// Prepares the browser tests' own database (named in DATABASE_MIGRATION_URL, set by
// playwright.config.ts): creates it if missing, then migrates it and loads platform data. The
// shared `hub` database, which people use by hand, is never touched.
import { execSync } from 'node:child_process';
import { URL } from 'node:url';
import pg from 'pg';

const adminUrl = process.env.E2E_ADMIN_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
if (!adminUrl || !ownerUrl) {
  console.error('Run this through `npm run test:e2e`.');
  process.exit(1);
}
const name = new URL(ownerUrl).pathname.slice(1);
if (!/^hub_e2e_[a-z0-9_]+$/.test(name)) {
  console.error(`Refusing to prepare "${name}": browser-test databases are named hub_e2e_*.`);
  process.exit(1);
}

const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
try {
  const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (found.rowCount === 0) {
    await admin.query(`CREATE DATABASE ${name}`);
    console.log(`Created the browser-test database ${name}.`);
  }
} finally {
  await admin.end();
}

const run = (cmd) => execSync(cmd, { stdio: 'inherit', env: process.env });
run('npm run --silent db:migrate');
run('npm run --silent seed --workspaces --if-present');
