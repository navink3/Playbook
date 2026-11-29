// Backs up one Playbook database and its uploaded files into a new folder.
//
//   node scripts/backup.mjs --out <folder> [--database <name>] [--storage <folder>] [--no-files]
//
// The database is dumped with pg_dump inside the project's PostgreSQL container (docker compose),
// as the superuser, in PostgreSQL's own compressed format. Uploaded files (STORAGE_LOCAL_ROOT) go
// into one archive beside it. A manifest records what was taken, with checksums and row counts
// that scripts/restore.mjs checks. Nothing in the database is changed.
//
// A backup holds everything: password hashes, sessions, every organisation's content and the
// encrypted app credentials. Keep it as carefully as the database itself, and keep the encryption
// key (CREDENTIALS_ENCRYPTION_KEY) somewhere else.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  checkDatabaseName,
  composeStream,
  databaseExists,
  databaseOf,
  fail,
  gitCommit,
  loadEnvironment,
  parseArguments,
  POSTGRES_SUPERUSER,
  requirePostgres,
  serverVersion,
  sha256Of,
  storageRoot,
  tableCounts,
} from './lib/operations.mjs';

const HELP = `Backs up a Playbook database and its uploaded files.

  node scripts/backup.mjs --out <folder> [--database <name>] [--storage <folder>] [--no-files]

  --out       Folder the backup is written into (a new dated folder is made inside it).
  --database  Database to back up. Default: the one DATABASE_URL names.
  --storage   Uploaded files folder. Default: STORAGE_LOCAL_ROOT, as Playbook reads it.
  --no-files  Back up the database only.`;

const options = parseArguments(process.argv.slice(2), {
  out: 'value',
  database: 'value',
  storage: 'value',
  'no-files': 'flag',
  help: 'flag',
});
if (options.help) {
  console.log(HELP);
  process.exit(0);
}
loadEnvironment();
if (!options.out) fail(`Say where the backup goes with --out <folder>.\n\n${HELP}`);

const database = checkDatabaseName(
  options.database ??
    (process.env.DATABASE_URL ? databaseOf(process.env.DATABASE_URL) : undefined) ??
    fail('Name the database with --database, or set DATABASE_URL.'),
);

requirePostgres();
if (!databaseExists(database)) fail(`There is no database called "${database}".`);

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
const folder = join(resolve(options.out), `hub-backup-${database}-${stamp}`);
if (existsSync(folder)) fail(`${folder} already exists. Wait a second and try again.`);
mkdirSync(folder, { recursive: true, mode: 0o700 });
chmodSync(folder, 0o700);

console.log(`Backing up the database "${database}" into ${folder}`);
const countsBefore = tableCounts(database);

// 1. The database, in pg_dump's custom format (compressed; pg_restore can restore it table by
//    table). Ownership and grants are kept, so a restore has the same roles and row-level security.
const dumpFile = join(folder, 'database.dump');
const dump = await composeStream(
  [
    'pg_dump',
    '--username',
    POSTGRES_SUPERUSER,
    '--no-password',
    '--format=custom',
    '--compress=6',
    '--dbname',
    database,
  ],
  { stdoutStream: createWriteStream(dumpFile, { mode: 0o600 }) },
);
if (dump.code !== 0) fail(`pg_dump did not finish: ${dump.errors || `exit code ${dump.code}`}`);
if (statSync(dumpFile).size === 0) fail('pg_dump wrote nothing. The backup is not usable.');

// 2. Uploaded files: one archive of the storage folder, if there is one.
let files = { included: false, reason: 'not asked for (--no-files)' };
if (!options['no-files']) {
  const root = storageRoot(options.storage);
  if (!existsSync(root) || readdirSync(root).length === 0) {
    files = { included: false, root, reason: 'the storage folder is empty or missing' };
  } else {
    const archive = join(folder, 'files.tar.gz');
    const tar = spawnSync('tar', ['-czf', archive, '-C', root, '.'], { encoding: 'utf8' });
    if (tar.status !== 0) fail(`The uploaded files could not be archived: ${tar.stderr.trim()}`);
    chmodSync(archive, 0o600);
    const list = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8', maxBuffer: 1 << 28 });
    const count = list.stdout.split('\n').filter((l) => l && !l.endsWith('/')).length;
    files = { included: true, root, archive: 'files.tar.gz', fileCount: count };
  }
}

// 3. The manifest: what was taken, checksums and row counts.
const countsAfter = tableCounts(database);
const manifest = {
  format: 1,
  kind: 'hub-backup',
  createdAt: new Date().toISOString(),
  database,
  postgresVersion: serverVersion(),
  playbookCommit: gitCommit(),
  // The dump is consistent in itself; counts are taken just before and after it. If they differ,
  // someone was using Playbook during the backup, and the restore check compares with "after".
  tableCounts: countsAfter,
  changedDuringBackup: JSON.stringify(countsBefore) !== JSON.stringify(countsAfter),
  files,
  checksums: {
    'database.dump': await sha256Of(dumpFile),
    ...(files.included ? { 'files.tar.gz': await sha256Of(join(folder, 'files.tar.gz')) } : {}),
  },
  notes: [
    'Database roles and their passwords are not in the backup: the server needs docker/postgres/roles.sql (or the hosted equivalent) before a restore.',
    'Connector credentials are encrypted with CREDENTIALS_ENCRYPTION_KEY, which is not in the backup. Without that key they cannot be read after a restore.',
  ],
};
await writeFile(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
  mode: 0o600,
});

const size = (statSync(dumpFile).size / 1024 / 1024).toFixed(1);
console.log(`Done. Database dump ${size} MB; uploaded files: ${
  files.included ? `${files.fileCount} file(s)` : `none (${files.reason})`
}.
Backup: ${folder}
Restore it into a new database with:
  node scripts/restore.mjs --from "${folder}" --database <new name> --storage <new folder>`);
if (manifest.changedDuringBackup)
  console.log('Note: Playbook was in use during the backup; the dump is still consistent.');
