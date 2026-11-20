import { migrate } from './migrate.js';

const url = process.env.DATABASE_MIGRATION_URL;
if (!url) {
  console.error(
    'DATABASE_MIGRATION_URL is not set. Run `npm run setup` or copy .env.example to .env.',
  );
  process.exit(1);
}
await migrate(url);
console.log('Database is up to date.');
