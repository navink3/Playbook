// Finishes a change of the credentials encryption key (security review S-11). See
// docs/operations/hosting.md, "Changing the credentials encryption key".
//
//   npm run reencrypt-credentials -- [--by "<your name>"]
//
// With the new key in CREDENTIALS_ENCRYPTION_KEY and the old one in
// CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS, it re-encrypts every organisation's stored app credentials
// with the new key, each organisation as its own system actor ("reencrypt-credentials") through
// row-level security, as DATABASE_URL (hub_app). Each organisation's audit log gets a row with
// its count. DATABASE_MIGRATION_URL (hub_owner) is used only to find which organisations hold
// credentials written with another key (ids only) and to write one platform-level audit row with
// the totals and who ran it. Settings come from the environment or .env.
//
// It ends by saying whether any stored credential still uses another key. When none does, the
// old keys can be removed from CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS. Running it again is harmless.
import { hostname, userInfo } from 'node:os';
import { URL } from 'node:url';
import { fail, loadEnvironment, parseArguments } from './lib/operations.mjs';

const HELP = `Re-encrypts every organisation's stored app credentials with the current key.

  npm run reencrypt-credentials -- [--by "<your name>"]

  --by    Who is running it, for the platform audit log. The computer's user and name are
          always recorded too.`;

const options = parseArguments(process.argv.slice(2), { by: 'value', help: 'flag' });
if (options.help) {
  console.log(HELP);
  process.exit(0);
}

loadEnvironment();
for (const name of ['DATABASE_URL', 'DATABASE_MIGRATION_URL', 'CREDENTIALS_ENCRYPTION_KEY'])
  if (!process.env[name]) fail(`${name} is not set. Run \`npm run setup\`, or set it.`);

const { register } = await import('tsx/esm/api');
register();
const { keyringFromEnvironment, rotateCredentialKeys } = await import('@hub/connectors');
const { createDatabase } = await import('@hub/db');

let account = 'unknown';
try {
  account = userInfo().username;
} catch {
  // Some systems have no user name for the process; the --by name and host are still recorded.
}
const runBy = [options.by?.trim(), `${account}@${hostname()}`].filter(Boolean).join(' / ');
const keyring = keyringFromEnvironment();
const app = createDatabase(process.env.DATABASE_URL, { max: 1 });
const owner = createDatabase(process.env.DATABASE_MIGRATION_URL, { max: 1 });
const database = new URL(process.env.DATABASE_MIGRATION_URL).pathname.slice(1);
try {
  const result = await rotateCredentialKeys({
    appDb: app.db,
    ownerDb: owner.db,
    keyring,
    runBy,
  });
  const lines = [
    `Database ${database}. Current key ${result.currentKeyId}.`,
    `  ${result.reencrypted} stored credential(s) re-encrypted in ${result.organisations.length} organisation(s).`,
  ];
  for (const o of result.organisations.filter((x) => x.failed))
    lines.push(`  Organisation ${o.orgId} could not be finished: ${o.failed}`);
  const left = Object.entries(result.remaining);
  if (result.done)
    lines.push(
      '  No stored credential uses an old key. The old keys can be removed from CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS.',
    );
  else {
    lines.push('  Still written with another key, so keep the old keys for now:');
    for (const [keyId, n] of left)
      lines.push(
        `    ${n} with key ${keyId}${keyring.keyIds.includes(keyId) ? '' : ' (not in the settings: that key is needed to read them)'}`,
      );
  }
  lines.push(`  Platform audit row ${result.auditId} added (by ${runBy}).`);
  console.log(lines.join('\n'));
  if (result.organisations.some((o) => o.failed)) process.exitCode = 1;
} catch (error) {
  console.error(`Stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await app.close();
  await owner.close();
}
