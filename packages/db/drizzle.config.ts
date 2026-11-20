import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations/schema',
  dbCredentials: {
    url: process.env.DATABASE_MIGRATION_URL ?? 'postgres://hub_owner:hub_owner@localhost:5432/hub',
  },
  strict: true,
});
