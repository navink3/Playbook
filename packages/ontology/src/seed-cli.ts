/** `npm run seed -w @playbook/ontology`: loads platform data into the database as hub_owner. */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createDatabase } from '@playbook/db';
import { seedPlatformData } from './database.js';

/** Loads the nearest .env above the working directory, as the app does; settings already set are kept. */
function loadEnvironmentFile(): void {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const file = join(dir, '.env');
    if (existsSync(file)) return process.loadEnvFile(file);
    if (dirname(dir) === dir) return;
  }
}

loadEnvironmentFile();
const url = process.env.DATABASE_MIGRATION_URL;
if (!url) {
  console.error(
    'DATABASE_MIGRATION_URL is not set. Run `npm run setup` or copy .env.example to .env.',
  );
  process.exit(1);
}

const { db, close } = createDatabase(url, { max: 1 });
try {
  const summary = await seedPlatformData(db);
  console.log(
    `Platform data loaded: ${summary.types} entry types, ${summary.units} units in ${summary.dimensions} dimensions, ${summary.industries} industries.`,
  );
} finally {
  await close();
}
