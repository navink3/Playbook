// Restores a backup made by scripts/backup.mjs into a NEW, empty database.
//
//   node scripts/restore.mjs --from <backup folder> --database <new name> --storage <new folder>
//
// It never restores over anything: it refuses a database that already exists, refuses the shared
// `hub` database and PostgreSQL's own, and refuses a files folder that is not empty. It checks the
// backup's checksums first, creates the database (owned by hub_owner), restores into it in one
// transaction, unpacks the uploaded files, and compares row counts with the backup's manifest.
// If the restore fails, it drops only the database it created in this run.
//
// To bring Playbook up on the restored copy, point DATABASE_URL, DATABASE_MIGRATION_URL and
// DATABASE_AUTH_URL at the new database and STORAGE_LOCAL_ROOT at the new folder (hosting.md).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  checkDatabaseName,
  composeStream,
  databaseExists,
  fail,
  loadEnvironment,
  missingRoles,
  parseArguments,
  POSTGRES_SUPERUSER,
  PROTECTED_DATABASES,
  psql,
  requirePostgres,
  sha256Of,
  storageRoot,
  tableCounts,
} from './lib/operations.mjs';

const HELP = `Restores a Playbook backup into a new, empty database.

  node scripts/restore.mjs --from <backup folder> --database <new name> --storage <new folder>

  --from        The backup folder (it holds manifest.json and database.dump).
  --database    Name for the new database. It must not exist yet, and cannot be "hub".
  --storage     New, empty folder for the uploaded files. Needed when the backup has files.
  --skip-files  Restore the database only, leaving the uploaded files out.`;

const options = parseArguments(process.argv.slice(2), {
  from: 'value',
  database: 'value',
  storage: 'value',
  'skip-files': 'flag',
  help: 'flag',
});
if (options.help) {
  console.log(HELP);
  process.exit(0);
}
loadEnvironment();
if (!options.from) fail(`Say which backup to restore with --from <folder>.\n\n${HELP}`);
if (!options.database) fail(`Name the new database with --database <name>.\n\n${HELP}`);

const target = checkDatabaseName(options.database);
if (PROTECTED_DATABASES.includes(target))
  fail(
    `Refusing to restore into "${target}". A restore only ever goes into a new database; choose another name.`,
  );

// ------------------------------------------------------------ the backup itself
const folder = resolve(options.from);
const manifestFile = join(folder, 'manifest.json');
if (!existsSync(manifestFile)) fail(`${folder} is not a Playbook backup: it has no manifest.json.`);
let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
} catch {
  fail(`${manifestFile} could not be read.`);
}
if (manifest.kind !== 'hub-backup' || manifest.format !== 1)
  fail(`${folder} is not a backup this script can restore (format ${manifest.format}).`);
for (const [name, expected] of Object.entries(manifest.checksums ?? {})) {
  const file = join(folder, name);
  if (!existsSync(file)) fail(`The backup is incomplete: ${name} is missing.`);
  if ((await sha256Of(file)) !== expected)
    fail(`The backup is damaged: ${name} does not match its checksum. Nothing was restored.`);
}
if (!manifest.checksums?.['database.dump']) fail('The backup has no database dump.');

// ------------------------------------------------------------ where it goes
const hasFiles = manifest.files?.included === true;
let filesTarget;
if (hasFiles && !options['skip-files']) {
  if (!options.storage)
    fail(
      'This backup has uploaded files. Give a new, empty folder for them with --storage <folder>, or leave them out with --skip-files.',
    );
  filesTarget = storageRoot(options.storage);
  if (existsSync(filesTarget) && readdirSync(filesTarget).length > 0)
    fail(`${filesTarget} is not empty. Files are only restored into a new or empty folder.`);
}

requirePostgres();
if (databaseExists(target))
  fail(
    `A database called "${target}" already exists. A restore never goes over an existing database; choose a new name.`,
  );
const missing = missingRoles();
if (missing.length > 0)
  fail(
    `The database server is missing Playbook's roles (${missing.join(', ')}). Create them first: docker compose exec -T postgres psql -U postgres -d postgres -f /hub/roles.sql`,
  );

// ------------------------------------------------------------ restore
console.log(`Restoring ${folder}\n  into the new database "${target}"`);
psql('postgres', `CREATE DATABASE ${target} OWNER hub_owner`);
let created = true;

function dropCreated(reason) {
  if (!created) return;
  try {
    // Only the database this run created, by its exact name.
    psql('postgres', `DROP DATABASE IF EXISTS ${target} WITH (FORCE)`);
    created = false;
  } catch (error) {
    console.error(`Could not remove the half-restored database "${target}": ${error.message}`);
  }
  fail(reason);
}

const restored = await composeStream(
  [
    'pg_restore',
    '--username',
    POSTGRES_SUPERUSER,
    '--no-password',
    '--exit-on-error',
    '--single-transaction',
    '--dbname',
    target,
  ],
  { stdinFile: join(folder, 'database.dump') },
);
if (restored.code !== 0)
  dropCreated(
    `The restore failed, so the new database was removed. ${restored.errors || `Exit code ${restored.code}.`}`,
  );

// The database keeps the backup's owner and grants; make sure the new database itself is owned
// by hub_owner too, as the shared database is (docker/postgres/init.sql).
psql('postgres', `ALTER DATABASE ${target} OWNER TO hub_owner`);

// ------------------------------------------------------------ uploaded files
if (filesTarget) {
  mkdirSync(filesTarget, { recursive: true, mode: 0o700 });
  const tar = spawnSync('tar', ['-xzf', join(folder, 'files.tar.gz'), '-C', filesTarget], {
    encoding: 'utf8',
  });
  if (tar.status !== 0)
    fail(
      `The database was restored, but the uploaded files could not be unpacked: ${tar.stderr.trim()}`,
    );
}

// ------------------------------------------------------------ check
const counts = tableCounts(target);
const differences = Object.entries(manifest.tableCounts ?? {}).filter(
  ([table, count]) => counts[table] !== count,
);
const rls = psql(
  target,
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity",
);
const triggers = psql(
  target,
  "SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.audit_log'::regclass AND NOT tgisinternal",
);

console.log(`Restored. ${Object.entries(counts)
  .filter(([, n]) => n > 0)
  .map(([t, n]) => `${t} ${n}`)
  .join(', ')}.
Row-level security is on for ${rls} tables; the audit log has ${triggers} append-only guards.`);
if (filesTarget) console.log(`Uploaded files: ${filesTarget}`);
else if (hasFiles) console.log('Uploaded files were left out (--skip-files).');

if (differences.length > 0) {
  const lines = differences.map(([t, n]) => `  ${t}: backup ${n}, restored ${counts[t]}`);
  if (manifest.changedDuringBackup)
    console.log(
      `Some counts differ from the manifest, which is expected: Playbook was in use during the backup.\n${lines.join('\n')}`,
    );
  else
    fail(
      `The restored database does not match the backup. It was kept as "${target}" for you to look at.\n${lines.join('\n')}`,
    );
}
console.log(`
To use it, set in .env (or the host's settings):
  DATABASE_URL=postgres://hub_app:<password>@<host>:5432/${target}
  DATABASE_MIGRATION_URL=postgres://hub_owner:<password>@<host>:5432/${target}
  DATABASE_AUTH_URL=postgres://hub_auth:<password>@<host>:5432/${target}${
    filesTarget ? `\n  STORAGE_LOCAL_ROOT=${filesTarget}` : ''
  }
and use the same CREDENTIALS_ENCRYPTION_KEY as Playbook the backup came from.`);
