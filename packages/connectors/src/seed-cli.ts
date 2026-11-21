/** `npm run seed -w @hub/connectors`: loads the connector catalogue into the database as hub_owner. */
import { createDatabase } from '@hub/db';
import { seedCatalogue } from './catalogue/catalogue.js';

const url = process.env.DATABASE_MIGRATION_URL;
if (!url) {
  console.error(
    'DATABASE_MIGRATION_URL is not set. Run `npm run setup` or copy .env.example to .env.',
  );
  process.exit(1);
}

const { db, close } = createDatabase(url, { max: 1 });
try {
  const summary = await seedCatalogue(db);
  console.log(
    `Connector catalogue loaded: ${summary.definitions} definitions, ${summary.added} new.`,
  );
} finally {
  await close();
}
