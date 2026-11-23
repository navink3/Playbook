/**
 * Runs a command-line entry point (migrate or seed) in a folder of its own holding the given
 * .env, with none of the database settings in its environment unless they are passed. For the
 * S-20 and S-03 tests of each command.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TSX = resolve(import.meta.dirname, '../../../node_modules/.bin/tsx');
const DATABASE_SETTINGS = ['DATABASE_MIGRATION_URL', 'DATABASE_URL', 'DATABASE_AUTH_URL'];

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function runCli(
  script: string,
  dotEnv: string,
  settings: Record<string, string> = {},
): Promise<CliResult> {
  const folder = mkdtempSync(join(tmpdir(), 'hub-cli-'));
  writeFileSync(join(folder, '.env'), dotEnv);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of DATABASE_SETTINGS) delete env[name];
  Object.assign(env, settings);
  try {
    return await new Promise((done) =>
      execFile(TSX, [script], { cwd: folder, env, timeout: 60_000 }, (error, stdout, stderr) =>
        done({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout,
          stderr,
        }),
      ),
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A .env naming a database nobody can reach, so a command that reads it fails to connect. */
export const UNREACHABLE_ENV = 'DATABASE_MIGRATION_URL=postgres://hub_owner:x@127.0.0.1:1/none\n';
