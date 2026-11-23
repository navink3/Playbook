/** Security review S-11: finishing a change of the credentials encryption key. */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CONNECTOR_ID, type Actor } from '@hub/contracts';
import { withActor } from '@hub/db';
import {
  REENCRYPT_ACTOR_ID,
  REENCRYPT_AUDIT_ACTION,
  createCredentialStore,
  createKeyring,
  rotateCredentialKeys,
} from '../src/index.js';
import { createHarness, type Harness } from './fixtures.js';

let h: Harness;
const oldKey = randomBytes(32).toString('base64');
const newKey = randomBytes(32).toString('base64');
const lostKey = randomBytes(32).toString('base64');
const oldRing = createKeyring(oldKey);
const newRing = createKeyring(newKey, [oldKey]);

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h?.close();
});

async function storedWith(owner: Actor, ring: typeof oldRing, apiKey: string) {
  const { connection } = await h.services.createConnection(h.db, owner, {
    connectorId: TEST_CONNECTOR_ID,
    name: `Rotation ${apiKey}`,
  });
  await withActor(h.db, owner, (tx) =>
    createCredentialStore(tx, ring).put(owner.orgId, connection.id, {
      kind: 'api-key',
      values: { apiKey },
    }),
  );
  return connection.id;
}

const keyIdOf = async (connectionId: string) =>
  (
    await h.owner.query<{ key_id: string }>(
      `select credential_key_id as key_id from connections where id = $1`,
      [connectionId],
    )
  ).rows[0]!.key_id;

describe('S-11 credentials key rotation', () => {
  it('S-11: re-encrypts every organisation as its system actor, audits it, and says when no old key is used', async () => {
    const orgA = await h.createOrganisation();
    const orgB = await h.createOrganisation();
    const ownerA = await h.createMember(orgA, 'owner');
    const ownerB = await h.createMember(orgB, 'owner');
    const a = await storedWith(ownerA, oldRing, 'key-of-a-1234');
    const b = await storedWith(ownerB, oldRing, 'key-of-b-1234');
    const already = await storedWith(ownerB, newRing, 'key-of-b-5678');

    const result = await rotateCredentialKeys({
      appDb: h.db,
      ownerDb: h.ownerDb,
      keyring: newRing,
      runBy: 'Test operator',
    });
    expect(result.organisations).toEqual(
      expect.arrayContaining([
        { orgId: orgA, reencrypted: 1 },
        { orgId: orgB, reencrypted: 1 },
      ]),
    );
    expect(result.done).toBe(true);
    expect(result.remaining).toEqual({});
    for (const id of [a, b, already]) expect(await keyIdOf(id)).toBe(newRing.currentKeyId);
    // The new key alone reads them; the old key no longer does.
    const read = await withActor(h.db, ownerA, (tx) =>
      createCredentialStore(tx, createKeyring(newKey)).get(orgA, a),
    );
    expect(read).toEqual({ kind: 'api-key', values: { apiKey: 'key-of-a-1234' } });

    // Each organisation's own audit log, and one platform row with the totals and who ran it.
    const { rows } = await h.owner.query<{
      org_id: string | null;
      actor_kind: string;
      actor_id: string;
      details: Record<string, unknown>;
    }>(
      `select org_id, actor_kind, actor_id, details from audit_log where action = $1 order by id`,
      [REENCRYPT_AUDIT_ACTION],
    );
    expect(rows.filter((r) => r.org_id === orgA)).toEqual([
      expect.objectContaining({
        actor_kind: 'system',
        actor_id: REENCRYPT_ACTOR_ID,
        details: expect.objectContaining({ reencrypted: 1 }),
      }),
    ]);
    const platform = rows.filter((r) => r.org_id === null);
    expect(platform.at(-1)?.details).toMatchObject({
      runBy: 'Test operator',
      reencrypted: result.reencrypted,
      done: true,
      remaining: {},
    });

    // Running again changes nothing.
    const again = await rotateCredentialKeys({
      appDb: h.db,
      ownerDb: h.ownerDb,
      keyring: newRing,
      runBy: 'Test operator',
    });
    expect(again).toMatchObject({ reencrypted: 0, done: true, organisations: [] });
  });

  it('S-11: reports credentials written with a key it does not have, so the old key is kept', async () => {
    const orgId = await h.createOrganisation();
    const owner = await h.createMember(orgId, 'owner');
    const lostRing = createKeyring(lostKey);
    const id = await storedWith(owner, lostRing, 'key-of-lost-1234');
    const result = await rotateCredentialKeys({
      appDb: h.db,
      ownerDb: h.ownerDb,
      keyring: newRing,
      runBy: 'Test operator',
    });
    expect(result.done).toBe(false);
    expect(result.remaining).toEqual({ [lostRing.currentKeyId]: 1 });
    expect(await keyIdOf(id)).toBe(lostRing.currentKeyId);
    // Clean up this run's row only, so later tests see a finished rotation.
    await h.owner.query(`delete from connections where id = $1`, [id]);
  });
});
