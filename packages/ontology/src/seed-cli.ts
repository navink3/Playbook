/** `npm run seed -w @hub/ontology`: loads platform data into the database as hub_owner. */
import { createDatabase } from '@hub/db';
import { seedPlatformData } from './database.js';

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
