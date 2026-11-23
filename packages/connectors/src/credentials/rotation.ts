/**
 * Finishing a change of CREDENTIALS_ENCRYPTION_KEY (security review S-11). After the key changes,
 * the old key stays in CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS so stored credentials can still be
 * read. This re-encrypts every organisation's stored credentials with the current key, each as
 * that organisation's own system actor through row-level security (so nothing crosses between
 * organisations), records each organisation's count in its audit log and the totals in the
 * platform audit log, and reports how many stored credentials still use any other key. When that
 * is none, the old keys can be removed from the settings.
 *
 * Run by the operator command `npm run reencrypt-credentials` (scripts/reencrypt-credentials.mjs).
 * The owner connection (hub_owner, the migration settings) is used for two things only, as
 * grant-operator does: finding which organisations hold credentials written with another key (ids
 * only), and the platform audit row with the final count.
 */
import { and, isNotNull, ne, sql } from 'drizzle-orm';
import type { Actor } from '@hub/contracts';
import { recordAudit } from '@hub/core';
import { schema, withActor, type Database } from '@hub/db';
import type { Keyring } from './keyring.js';
import { reencryptCredentials } from './store.js';

/** The system actor the re-encryption runs as, in each organisation. */
export const REENCRYPT_ACTOR_ID = 'reencrypt-credentials';
/** The audit action, in each organisation and in the platform audit log. */
export const REENCRYPT_AUDIT_ACTION = 'connection.reencrypt-credentials';

export interface CredentialRotationResult {
  /** The key every stored credential should now use. */
  currentKeyId: string;
  /** Each organisation that held credentials written with another key, and how many were redone. */
  organisations: { orgId: string; reencrypted: number; failed?: string }[];
  reencrypted: number;
  /** Stored credentials still written with another key afterwards, by key id. */
  remaining: Record<string, number>;
  /** True when no stored credential uses any key but the current one. */
  done: boolean;
  /** The platform audit row recording the run. */
  auditId: number;
}

async function staleByKey(ownerDb: Database, currentKeyId: string) {
  const c = schema.connections;
  return ownerDb
    .select({ orgId: c.orgId, keyId: c.credentialKeyId, n: sql<number>`count(*)::int` })
    .from(c)
    .where(and(isNotNull(c.credentialCiphertext), ne(c.credentialKeyId, currentKeyId)))
    .groupBy(c.orgId, c.credentialKeyId);
}

/**
 * Re-encrypts every organisation's stored credentials with the keyring's current key. `appDb`
 * connects as hub_app (each organisation's work runs there as its system actor); `ownerDb` as
 * hub_owner. `runBy` names who ran it, for the platform audit row.
 */
export async function rotateCredentialKeys(options: {
  appDb: Database;
  ownerDb: Database;
  keyring: Keyring;
  runBy: string;
}): Promise<CredentialRotationResult> {
  const { appDb, ownerDb, keyring, runBy } = options;
  const before = await staleByKey(ownerDb, keyring.currentKeyId);
  const orgIds = [...new Set(before.map((row) => row.orgId))].sort();

  const organisations: CredentialRotationResult['organisations'] = [];
  for (const orgId of orgIds) {
    const actor: Actor = { kind: 'system', id: REENCRYPT_ACTOR_ID, orgId };
    try {
      const reencrypted = await withActor(appDb, actor, async (tx) => {
        const count = await reencryptCredentials(tx, keyring);
        await recordAudit(tx, {
          actor,
          action: REENCRYPT_AUDIT_ACTION,
          resourceKind: 'connection',
          result: 'allowed',
          details: { reencrypted: count, keyId: keyring.currentKeyId },
        });
        return count;
      });
      organisations.push({ orgId, reencrypted });
    } catch (error) {
      // One organisation's unreadable credential does not stop the others; it is reported.
      organisations.push({
        orgId,
        reencrypted: 0,
        failed: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const remaining: Record<string, number> = {};
  for (const row of await staleByKey(ownerDb, keyring.currentKeyId)) {
    const keyId = row.keyId ?? 'none';
    remaining[keyId] = (remaining[keyId] ?? 0) + Number(row.n);
  }
  const reencrypted = organisations.reduce((sum, o) => sum + o.reencrypted, 0);
  const failed = organisations.filter((o) => o.failed).map((o) => o.orgId);
  const done = Object.keys(remaining).length === 0;
  const [audit] = await ownerDb
    .insert(schema.auditLog)
    .values({
      orgId: null,
      actorKind: 'system',
      actorId: REENCRYPT_ACTOR_ID,
      action: REENCRYPT_AUDIT_ACTION,
      resourceKind: 'connection',
      resourceId: null,
      result: failed.length > 0 ? 'failed' : 'allowed',
      details: {
        runBy,
        keyId: keyring.currentKeyId,
        organisations: organisations.length,
        reencrypted,
        failedOrganisations: failed,
        remaining,
        done,
      },
    })
    .returning({ id: schema.auditLog.id });
  return {
    currentKeyId: keyring.currentKeyId,
    organisations,
    reencrypted,
    remaining,
    done,
    auditId: audit!.id,
  };
}
