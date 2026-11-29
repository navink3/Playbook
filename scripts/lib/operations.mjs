// Shared helpers for the operations scripts (backup, restore, evaluate). Plain Node, no packages
// of Playbook, so backup and restore work even when the application cannot start.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';

/** Playbook's own folder (the npm workspace root), whatever folder the script was started from. */
export const HUB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The PostgreSQL service in docker-compose.yml, and the superuser inside it. */
export const POSTGRES_SERVICE = 'postgres';
export const POSTGRES_SUPERUSER = 'postgres';

/** The roles every Playbook database needs on its server (docker/postgres/roles.sql). */
export const HUB_ROLES = ['hub_owner', 'hub_app', 'hub_auth', 'hub_rls', 'hub_auditor'];

/** Databases no script here may ever restore into or drop. */
export const PROTECTED_DATABASES = ['hub', 'postgres', 'template0', 'template1'];

/** A plain PostgreSQL database name: lower-case letters, digits and underscores. */
export const DATABASE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** Loads .env from Playbook's folder without overriding settings already made. */
export function loadEnvironment() {
  const file = join(HUB_ROOT, '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}

/** Stops the script with a plain message and a failing exit code. */
export function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

/**
 * Reads --name value and --flag arguments. Every option must be one the script knows, so a typing
 * mistake never runs against the wrong database.
 */
export function parseArguments(argv, known) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!m || !(m[1] in known))
      fail(`Unknown option "${arg}". Run with --help to see the options.`);
    const name = m[1];
    if (known[name] === 'flag') {
      options[name] = true;
      continue;
    }
    const value = m[2] ?? argv[(i += 1)];
    if (value === undefined || value.startsWith('--')) fail(`--${name} needs a value.`);
    options[name] = value;
  }
  return options;
}

/** The database a connection string names. */
export function databaseOf(url) {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

/** Throws unless the name is a plain database name. */
export function checkDatabaseName(name, what = 'database') {
  if (typeof name !== 'string' || !DATABASE_NAME.test(name))
    fail(
      `"${name}" is not a usable ${what} name. Use lower-case letters, digits and underscores only.`,
    );
  return name;
}

/**
 * The uploaded files folder, as Playbook resolves it (packages/core/src/files/storage.ts): an
 * absolute STORAGE_LOCAL_ROOT as it is, a relative one from Playbook's own folder.
 */
export function storageRoot(value = process.env.STORAGE_LOCAL_ROOT) {
  const root = value?.trim() || './storage';
  return isAbsolute(root) ? root : resolve(HUB_ROOT, root);
}

function compose(args, options = {}) {
  return spawnSync('docker', ['compose', ...args], {
    cwd: HUB_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

/** Stops unless the project's PostgreSQL container is running. */
export function requirePostgres() {
  const result = compose(['ps', '--status', 'running', '--services']);
  if (result.error) fail('Docker is not available. Start Docker Desktop, then try again.');
  if (result.status !== 0 || !result.stdout.split('\n').includes(POSTGRES_SERVICE))
    fail('The Playbook database is not running. Start it with `npm run db:up`, then try again.');
}

/** Runs one SQL statement as the superuser inside the container and returns its text output. */
export function psql(database, sql) {
  const result = compose([
    'exec',
    '-T',
    POSTGRES_SERVICE,
    'psql',
    '-X',
    '-q',
    '-t',
    '-A',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    POSTGRES_SUPERUSER,
    '-d',
    database,
    '-c',
    sql,
  ]);
  if (result.status !== 0)
    throw new Error(`The database refused a query: ${result.stderr.trim() || 'no reason given'}`);
  return result.stdout.trim();
}

/** Whether a database of this name exists on the server. */
export function databaseExists(name) {
  checkDatabaseName(name);
  return psql('postgres', `SELECT 1 FROM pg_database WHERE datname = '${name}'`) === '1';
}

/** Playbook roles missing on the server. */
export function missingRoles() {
  const list = HUB_ROLES.map((r) => `'${r}'`).join(', ');
  const found = psql('postgres', `SELECT rolname FROM pg_roles WHERE rolname IN (${list})`)
    .split('\n')
    .filter(Boolean);
  return HUB_ROLES.filter((r) => !found.includes(r));
}

/** The server's version, for the backup's manifest. */
export function serverVersion() {
  return psql('postgres', 'SHOW server_version');
}

/**
 * Row counts of the tables that matter most, so a restore can be checked against its backup.
 * The names are fixed here; nothing comes from the command line.
 */
export const COUNTED_TABLES = [
  'organization',
  'user',
  'member',
  'repositories',
  'objects',
  'commits',
  'refs',
  'releases',
  'provenance',
  'files',
  'datasets',
  'dataset_rows',
  'connections',
  'automations',
  'automation_runs',
  'automation_run_steps',
  'automation_approvals',
  'notifications',
  'audit_log',
];

export function tableCounts(database) {
  const parts = COUNTED_TABLES.map(
    (t) => `'${t}', (SELECT count(*) FROM public.${t === 'user' ? '"user"' : t})`,
  );
  return JSON.parse(psql(database, `SELECT json_build_object(${parts.join(', ')})::text`));
}

/**
 * Runs a command inside the PostgreSQL container, streaming a file into or out of it. Resolves
 * with the exit code and whatever the command wrote as errors.
 */
export function composeStream(args, { stdinFile, stdoutStream } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('docker', ['compose', 'exec', '-T', POSTGRES_SERVICE, ...args], {
      cwd: HUB_ROOT,
      stdio: [stdinFile ? 'pipe' : 'ignore', stdoutStream ? 'pipe' : 'inherit', 'pipe'],
    });
    let errors = '';
    child.stderr.on('data', (chunk) => (errors += chunk));
    child.on('error', reject);
    if (stdoutStream) child.stdout.pipe(stdoutStream);
    if (stdinFile) createReadStream(stdinFile).pipe(child.stdin);
    child.on('close', (code) => {
      const finish = () => resolvePromise({ code, errors: errors.trim() });
      if (stdoutStream && !stdoutStream.closed) stdoutStream.end(finish);
      else finish();
    });
  });
}

/** SHA-256 of a file, as hex. */
export function sha256Of(file) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolvePromise(hash.digest('hex')))
      .on('error', reject);
  });
}

/** The commit Playbook's folder is at, or null outside git. */
export function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: HUB_ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}
