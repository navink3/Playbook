/** Credentials at rest: encryption, key rotation, and keeping secrets out of logs and errors. */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PlaybookError,
  TEST_CONNECTOR_ID,
  type Actor,
  type BuiltinToolHandler,
  type ConnectorDefinition,
} from '@playbook/contracts';
import { withActor } from '@playbook/db';
import {
  createCredentialStore,
  createKeyring,
  keyIdOf,
  parseEncryptionKey,
  reencryptCredentials,
  safeError,
} from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness } from './fixtures.js';

const SECRET = `hub-test-secret-${randomUUID()}`;

const leakyHandlers: BuiltinToolHandler[] = [
  {
    handler: 'leaky-app.echo-key',
    async call(_input, ctx) {
      const key = ctx.credentials.kind === 'api-key' ? ctx.credentials.values.apiKey : '';
      throw new PlaybookError('CONNECTION_FAILED', {
        message: `The app rejected key ${key}`,
        details: { sentKey: key, nested: { header: `Bearer ${key}` } },
        cause: new Error(`cause with ${key}`),
      });
    },
  },
  {
    handler: 'leaky-app.crash',
    async call(_input, ctx) {
      const key = ctx.credentials.kind === 'api-key' ? ctx.credentials.values.apiKey : '';
      throw new Error(`Unexpected failure while using ${key}`);
    },
  },
];

const LEAKY_DEFINITION: ConnectorDefinition = {
  id: 'leaky-app',
  version: 1,
  name: 'Leaky app',
  category: 'other',
  description: 'An app that puts its key in every error, used to prove the key never escapes.',
  status: 'available',
  auth: { kind: 'api-key', fields: [{ key: 'apiKey', label: 'Key', secret: true }] },
  tools: [
    {
      id: 'echo-key',
      name: 'Echo key',
      description: 'Fails, quoting the key.',
      risk: 'read',
      input: { fields: [] },
      output: { fields: [] },
      operation: { kind: 'builtin', handler: 'leaky-app.echo-key' },
    },
    {
      id: 'crash',
      name: 'Crash',
      description: 'Fails with an unexpected error quoting the key.',
      risk: 'read',
      input: { fields: [] },
      output: { fields: [] },
      operation: { kind: 'builtin', handler: 'leaky-app.crash' },
    },
  ],
};

let h: Harness;
let orgId: string;
let owner: Actor;

beforeAll(async () => {
  h = await createHarness({ handlers: leakyHandlers });
  await h.addDefinitions([LEAKY_DEFINITION]);
  orgId = await h.createOrganisation();
  owner = await h.createMember(orgId, 'owner');
});

afterAll(async () => {
  await h?.close();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function everything(value: unknown): string {
  if (value instanceof Error) {
    const parts = [value.message, value.stack ?? '', JSON.stringify(value)];
    if (value.cause !== undefined) parts.push(everything(value.cause));
    return parts.join('\n');
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

describe('credentials', () => {
  it('Stored credentials are unreadable in the database and absent from logs and errors', async () => {
    const logged: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const)
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(...args);
      });

    // Connect the test app and the leaky app with the secret.
    const created = await h.services.createConnection(h.db, owner, {
      connectorId: TEST_CONNECTOR_ID,
      name: 'Test app',
      credentials: { apiKey: SECRET },
    });
    const leaky = await h.services.createConnection(h.db, owner, {
      connectorId: 'leaky-app',
      name: 'Leaky app',
      credentials: { apiKey: SECRET },
    });
    await h.services.grantTools(h.db, owner, {
      connectionId: leaky.connection.id,
      toolIds: ['echo-key', 'crash'],
    });

    // Unreadable in the database: no column of any connection, OAuth state or audit row holds it,
    // in plain text, base64 or hex.
    const encodings = [
      SECRET,
      Buffer.from(SECRET).toString('base64'),
      Buffer.from(SECRET).toString('hex'),
    ];
    for (const table of ['connections', 'oauth_states', 'audit_log']) {
      const dump = await h.owner.query<{ row: string }>(`select t::text as row from ${table} t`);
      const text = dump.rows.map((r) => r.row).join('\n');
      for (const encoded of encodings) expect(text).not.toContain(encoded);
    }
    const raw = await h.owner.query<{ ciphertext: Buffer; key_id: string }>(
      `select credential_ciphertext as ciphertext, credential_key_id as key_id
         from connections where id = $1`,
      [created.connection.id],
    );
    expect(raw.rows[0]!.ciphertext.length).toBeGreaterThan(SECRET.length);
    expect(raw.rows[0]!.ciphertext.includes(Buffer.from(SECRET))).toBe(false);
    expect(raw.rows[0]!.key_id).toBe(h.keyring.currentKeyId);
    // ...but the runtime can read them back with the key, and nothing else can.
    const stored = await withActor(h.db, owner, (tx) =>
      createCredentialStore(tx, h.keyring).get(orgId, created.connection.id),
    );
    expect(stored).toEqual({ kind: 'api-key', values: { apiKey: SECRET } });
    const otherKeyring = createKeyring(randomBytes(32).toString('base64'));
    const wrongKey = await expectPlaybookError(
      withActor(h.db, owner, (tx) =>
        createCredentialStore(tx, otherKeyring).get(orgId, created.connection.id),
      ),
      'INTERNAL',
    );
    expect(everything(wrongKey)).not.toContain(SECRET);
    // Ciphertext moved onto another connection's row cannot be read there.
    await h.owner.query(
      `update connections set credential_ciphertext = $1, credential_key_id = $2 where id = $3`,
      [raw.rows[0]!.ciphertext, raw.rows[0]!.key_id, leaky.connection.id],
    );
    await expectPlaybookError(
      withActor(h.db, owner, (tx) =>
        createCredentialStore(tx, h.keyring).get(orgId, leaky.connection.id),
      ),
      'INTERNAL',
    );
    await withActor(h.db, owner, (tx) =>
      createCredentialStore(tx, h.keyring).put(orgId, leaky.connection.id, {
        kind: 'api-key',
        values: { apiKey: SECRET },
      }),
    );

    // Absent from what services return.
    const returned = [
      created,
      leaky,
      await h.services.getConnection(h.db, owner, { connectionId: created.connection.id }),
      await h.services.listConnections(h.db, owner, {}),
      await h.services.testConnection(h.db, owner, { connectionId: created.connection.id }),
    ];
    for (const value of returned) expect(JSON.stringify(value)).not.toContain(SECRET);

    // Absent from errors: an app that quotes the key in its error, and one that crashes with it.
    const runtime = h.runtime(owner);
    const quoted = await expectPlaybookError(
      runtime.callTool(orgId, leaky.connection.id, 'echo-key', {}),
      'CONNECTION_FAILED',
    );
    expect(quoted.message).toContain('[hidden]');
    const crashed = await expectPlaybookError(
      runtime.callTool(orgId, leaky.connection.id, 'crash', {}),
      'CONNECTION_FAILED',
    );
    for (const error of [quoted, crashed]) {
      expect(everything(error)).not.toContain(SECRET);
      expect(JSON.stringify(error.toJSON())).not.toContain(SECRET);
      expect(error.cause).toBeUndefined();
    }
    // A failed connection test records a message without the key.
    await withActor(h.db, owner, (tx) =>
      createCredentialStore(tx, h.keyring).put(orgId, created.connection.id, {
        kind: 'api-key',
        values: { apiKey: 'short' },
      }),
    );
    const failedTest = await h.services.testConnection(h.db, owner, {
      connectionId: created.connection.id,
    });
    expect(failedTest.ok).toBe(false);
    expect(JSON.stringify(failedTest)).not.toContain('short"');

    // Absent from the audit log written by every call above, and from anything logged.
    const audit = await h.auditRows();
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain(SECRET);
    expect(logged.map(everything).join('\n')).not.toContain(SECRET);
  });

  it('safeError hides secrets and drops causes', () => {
    const error = safeError(
      new PlaybookError('VALIDATION_FAILED', {
        message: `bad ${SECRET}`,
        field: `/${SECRET}`,
        details: { issues: [{ field: '/a', code: 'invalid', message: SECRET }] },
        cause: SECRET,
      }),
      [SECRET],
    );
    expect(everything(error)).not.toContain(SECRET);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(safeError(new Error(SECRET), [SECRET]).code).toBe('CONNECTION_FAILED');
  });
});

describe('keys', () => {
  it('rotates: old ciphertext still reads, and re-encryption moves it to the current key', async () => {
    const oldKey = randomBytes(32).toString('base64');
    const newKey = randomBytes(32).toString('base64');
    const oldRing = createKeyring(oldKey);
    const newRing = createKeyring(newKey, [oldKey]);
    expect(newRing.keyIds).toEqual([keyIdOf(parseEncryptionKey(newKey)), oldRing.currentKeyId]);

    const { connection } = await h.services.createConnection(h.db, owner, {
      connectorId: TEST_CONNECTOR_ID,
      name: 'Rotation',
    });
    await withActor(h.db, owner, (tx) =>
      createCredentialStore(tx, oldRing).put(orgId, connection.id, {
        kind: 'api-key',
        values: { apiKey: 'rotating-key' },
      }),
    );
    const read = await withActor(h.db, owner, (tx) =>
      createCredentialStore(tx, newRing).get(orgId, connection.id),
    );
    expect(read).toEqual({ kind: 'api-key', values: { apiKey: 'rotating-key' } });

    const moved = await withActor(h.db, owner, (tx) => reencryptCredentials(tx, newRing));
    expect(moved).toBeGreaterThanOrEqual(1);
    const row = await h.owner.query<{ key_id: string }>(
      `select credential_key_id as key_id from connections where id = $1`,
      [connection.id],
    );
    expect(row.rows[0]!.key_id).toBe(newRing.currentKeyId);
    await expectPlaybookError(
      withActor(h.db, owner, (tx) => createCredentialStore(tx, oldRing).get(orgId, connection.id)),
      'INTERNAL',
    );
  });

  it('refuses keys that are not 32 bytes, and tampered ciphertext', () => {
    expect(() => createKeyring(randomBytes(16).toString('base64'))).toThrow(PlaybookError);
    const ring = createKeyring(randomBytes(32).toString('base64'));
    const sealed = ring.encrypt(Buffer.from('value'), 'context');
    expect(ring.decrypt(sealed, 'context').toString()).toBe('value');
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[tampered.length - 1]! ^= 1;
    expect(() => ring.decrypt({ ...sealed, ciphertext: tampered }, 'context')).toThrow(
      PlaybookError,
    );
    expect(() => ring.decrypt(sealed, 'other context')).toThrow(PlaybookError);
  });
});
