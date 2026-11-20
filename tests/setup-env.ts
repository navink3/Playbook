/** Loads .env for tests, without overriding variables already set. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const file = join(import.meta.dirname, '..', '.env');
if (existsSync(file)) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] && m[2] !== undefined && process.env[m[1]] === undefined)
      process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}
