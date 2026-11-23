/**
 * Security review S-11: `npm run reencrypt-credentials` finishes a change of the credentials
 * encryption key, on a test database of its own.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CONNECTOR_ID } from '@hub/contracts';
import { createCredentialStore, createKeyring } from '@hub/connectors';
import { withActor } from '@hub/db';
import { createHarness, type Harness } from '../../packages/connectors/test/fixtures.js';

const SCRIPT = resolve(import.meta.dirname, '../reencrypt-credentials.mjs');
const oldKey = randomBytes(32).toString('base64');
const newKey = randomBytes(32).toString('base64');
let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h?.close();
});

function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) =>
    execFile(
      process.execPath,
      [SCRIPT, ...args],
      {
        env: {
          ...process.env,
          DATABASE_URL: h.tdb.appUrl,
          DATABASE_MIGRATION_URL: h.tdb.ownerUrl,
          CREDENTIALS_ENCRYPTION_KEY: newKey,
          CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS: oldKey,
        },
        timeout: 120_000,
      },
      (error, stdout, stderr) =>
        done({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    ),
  );
}

describe('reencrypt-credentials command', () => {
  it('S-11: re-encrypts stored credentials with the new key and says the old key can go', async () => {
    const orgId = await h.createOrganisation();
    const owner = await h.createMember(orgId, 'owner');
    const { connection } = await h.services.createConnection(h.db, owner, {
      connectorId: TEST_CONNECTOR_ID,
      name: 'Written with the old key',
    });
    await withActor(h.db, owner, (tx) =>
      createCredentialStore(tx, createKeyring(oldKey)).put(orgId, connection.id, {
        kind: 'api-key',
        values: { apiKey: 'old-key-credential' },
      }),
    );

    const result = await run(['--by', 'Test operator']);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('1 stored credential(s) re-encrypted in 1 organisation(s).');
    expect(result.stdout).toContain('No stored credential uses an old key.');
    const { rows } = await h.owner.query<{ key_id: string }>(
      `select credential_key_id as key_id from connections where id = $1`,
      [connection.id],
    );
    expect(rows[0]!.key_id).toBe(createKeyring(newKey).currentKeyId);
    const audit = await h.owner.query<{ details: { runBy: string } }>(
      `select details from audit_log where org_id is null and action = 'connection.reencrypt-credentials'`,
    );
    expect(audit.rows[0]!.details.runBy).toMatch(/^Test operator \/ .+@.+$/);
  });
});
