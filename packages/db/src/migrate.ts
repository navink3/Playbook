/**
 * Applies, in order: migrations/bootstrap.sql, the Drizzle schema migrations, migrations/grants.sql,
 * then every migrations/rls/*.sql file. Must run as hub_owner (DATABASE_MIGRATION_URL).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export async function migrate(url: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await pool.query(readFileSync(join(MIGRATIONS, 'bootstrap.sql'), 'utf8'));
    await drizzleMigrate(drizzle(pool), { migrationsFolder: join(MIGRATIONS, 'schema') });
    await pool.query(readFileSync(join(MIGRATIONS, 'grants.sql'), 'utf8'));
    const rlsDir = join(MIGRATIONS, 'rls');
    for (const file of readdirSync(rlsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      await pool.query(readFileSync(join(rlsDir, file), 'utf8'));
    }
  } finally {
    await pool.end();
  }
}
