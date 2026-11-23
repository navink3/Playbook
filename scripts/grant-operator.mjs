// Makes one organisation a Hub operator organisation, or with --revoke stops it being one
// (change request 035). This is the owner's command-line step: there is no screen for it.
//
//   npm run grant-operator -- <organisation web address> --by "<your name>" [--reason "<why>"]
//   npm run grant-operator -- <organisation web address> --by "<your name>" --revoke
//
// Runs as DATABASE_MIGRATION_URL (hub_owner), from the environment or .env. In one transaction it
// changes that one organisation's organization_platform row and writes one platform-level audit
// row (no organisation, readable by operators): actor system "grant-operator", action
// operator.grant, with who ran it in its details (security review S-21): the name given with
// --by, the computer's user and its name, and the reason if one is given. Nothing else is read or
// written. Nothing is written when there is nothing to change. See docs/operations/operators.md.
import { existsSync, readFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { URL } from 'node:url';
import pg from 'pg';

const USAGE =
  'Usage: npm run grant-operator -- <organisation web address> --by "<your name>" [--reason "<why>"] [--revoke]';
const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
let revoke = false;
const values = { by: undefined, reason: undefined };
const slugs = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  const option = /^--(by|reason)(?:=(.*))?$/.exec(arg);
  if (arg === '--revoke') revoke = true;
  else if (option) {
    const value = option[2] ?? args[(i += 1)];
    if (value === undefined || value.startsWith('--'))
      fail(`--${option[1]} needs a value.\n${USAGE}`);
    values[option[1]] = value;
  } else if (arg.startsWith('-')) fail(`Unknown option ${arg}.\n${USAGE}`);
  else slugs.push(arg);
}
if (slugs.length !== 1)
  fail(
    `${slugs.length === 0 ? 'Give the web address of one organisation, such as acme-ltd.' : 'Give one organisation only.'}\n${USAGE}`,
  );
const slug = slugs[0];
if (!SLUG.test(slug))
  fail(`"${slug}" is not an organisation web address (lower-case letters, digits and hyphens).`);
const by = values.by?.trim();
if (!by) fail(`Say who is running this with --by "<your name>", for the audit log.\n${USAGE}`);
if (by.length > 200) fail('--by is too long: give a name, at most 200 characters.');
const reason = values.reason?.trim() || undefined;
if (reason && reason.length > 1000) fail('--reason is too long: at most 1,000 characters.');
let account = 'unknown';
try {
  account = userInfo().username;
} catch {
  // Some systems have no user name for the process; the --by name and the host are still kept.
}
const ranBy = { by, account, host: hostname(), ...(reason ? { reason } : {}) };

if (existsSync('.env'))
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
const url = process.env.DATABASE_MIGRATION_URL;
if (!url) fail('DATABASE_MIGRATION_URL is not set. Run `npm run setup`, or set it.');

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query('BEGIN');
  const found = await client.query(
    `SELECT o.id, o.name, coalesce(p.is_operator, false) AS is_operator
       FROM public.organization o
       LEFT JOIN public.organization_platform p ON p.org_id = o.id
      WHERE o.slug = $1`,
    [slug],
  );
  const organisation = found.rows[0];
  if (!organisation) {
    await client.query('ROLLBACK');
    fail(`No organisation has the web address "${slug}". Nothing was changed.`);
  }
  const target = !revoke;
  const database = new URL(url).pathname.slice(1);
  if (organisation.is_operator === target) {
    await client.query('ROLLBACK');
    console.log(
      `${organisation.name} (${slug}, ${organisation.id}) ${target ? 'is already' : 'is not'} a Hub operator organisation in database ${database}. Nothing was changed.`,
    );
  } else {
    const platform = await client.query(
      `INSERT INTO public.organization_platform (org_id, is_operator) VALUES ($1, $2)
       ON CONFLICT (org_id) DO UPDATE SET is_operator = EXCLUDED.is_operator, updated_at = now()
       RETURNING (xmax = 0) AS inserted`,
      [organisation.id, target],
    );
    const audit = await client.query(
      `INSERT INTO public.audit_log
         (org_id, actor_kind, actor_id, action, resource_kind, resource_id, result, details)
       VALUES (NULL, 'system', 'grant-operator', 'operator.grant', 'organisation', $1, 'allowed',
               jsonb_build_object('orgId', $1::text, 'isOperator', $2::boolean,
                                  'previous', $3::boolean) || $4::jsonb)
       RETURNING id`,
      [organisation.id, target, organisation.is_operator, JSON.stringify(ranBy)],
    );
    await client.query('COMMIT');
    console.log(
      [
        `${organisation.name} (${slug}, ${organisation.id}) ${target ? 'is now' : 'is no longer'} a Hub operator organisation, in database ${database}.`,
        `  organization_platform: ${platform.rows[0].inserted ? 'row added' : 'row updated'}, is_operator ${organisation.is_operator} to ${target}.`,
        `  audit_log: platform-level row ${audit.rows[0].id} added (operator.grant, by grant-operator, run by ${by} as ${account}@${ranBy.host}).`,
      ].join('\n'),
    );
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error(`Nothing was changed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
