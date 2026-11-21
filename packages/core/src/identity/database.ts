/**
 * The application's database handle (DATABASE_URL, hub_app). Screens, routes and the API pass it
 * to core services; they never import @hub/db themselves.
 */
import { createDatabase, type Database } from '@hub/db';
import { requiredSetting } from './environment.js';

let current: Database | undefined;

/** The shared hub_app database, created on first use from DATABASE_URL. */
export function appDatabase(): Database {
  if (!current) current = createDatabase(requiredSetting('DATABASE_URL')).db;
  return current;
}
