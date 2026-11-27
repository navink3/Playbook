/**
 * Worker entry point (`npm run worker`): reads .env from the repository root without overriding
 * what is already set, starts the worker, and stops it cleanly on SIGINT or SIGTERM.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkStartupSettings } from '@hub/core';
import { startWorker } from './worker.js';

function loadEnvironment(): void {
  const file = join(import.meta.dirname, '..', '..', '..', '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] && m[2] !== undefined && process.env[m[1]] === undefined)
      process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}

loadEnvironment();
// Refuses unsafe settings before taking any job (change request 047), naming what to change.
try {
  checkStartupSettings('worker');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const worker = await startWorker();
console.log('Hub worker: working the automation queues.');

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`Hub worker: ${signal}, finishing the jobs under way.`);
  await worker.stop({ timeout: 30_000 });
  console.log('Hub worker: stopped.');
  process.exit(0);
}
process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
