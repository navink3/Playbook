/**
 * The CredentialStore: credentials are encrypted with AES-256-GCM into the connection's own row,
 * with the key id beside them. The ciphertext is bound to its organisation and connection, so it
 * cannot be copied onto another row. Decrypted credentials exist only in memory, for the call that
 * needs them.
 */
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { PlaybookError, type CredentialStore, type Credentials } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { Keyring } from './keyring.js';

function contextFor(orgId: string, connectionId: string): string {
  return `hub.connection-credentials:${orgId}:${connectionId}`;
}

function parseCredentials(plaintext: Buffer): Credentials {
  const value = JSON.parse(plaintext.toString('utf8')) as Credentials;
  if (!value || typeof value !== 'object' || !('kind' in value))
    throw new PlaybookError('INTERNAL', { message: 'Stored credentials could not be read.' });
  return value;
}

/**
 * A CredentialStore that reads and writes through the caller's transaction, so row-level security
 * confines it to the actor's organisation. A connection the actor cannot see is NOT_FOUND.
 */
export function createCredentialStore(tx: Transaction, keyring: Keyring): CredentialStore {
  const row = (orgId: string, connectionId: string) =>
    and(eq(schema.connections.id, connectionId), eq(schema.connections.orgId, orgId));

  return {
    async put(orgId, connectionId, credentials) {
      const encrypted = keyring.encrypt(
        Buffer.from(JSON.stringify(credentials), 'utf8'),
        contextFor(orgId, connectionId),
      );
      const updated = await tx
        .update(schema.connections)
        .set({
          credentialCiphertext: encrypted.ciphertext,
          credentialKeyId: encrypted.keyId,
          updatedAt: new Date().toISOString(),
        })
        .where(row(orgId, connectionId))
        .returning({ id: schema.connections.id });
      if (updated.length === 0) throw new PlaybookError('NOT_FOUND');
    },

    async get(orgId, connectionId) {
      const [found] = await tx
        .select({
          ciphertext: schema.connections.credentialCiphertext,
          keyId: schema.connections.credentialKeyId,
        })
        .from(schema.connections)
        .where(row(orgId, connectionId));
      if (!found?.ciphertext || !found.keyId) return null;
      return parseCredentials(
        keyring.decrypt(
          { ciphertext: found.ciphertext, keyId: found.keyId },
          contextFor(orgId, connectionId),
        ),
      );
    },

    async delete(orgId, connectionId) {
      await tx
        .update(schema.connections)
        .set({
          credentialCiphertext: null,
          credentialKeyId: null,
          updatedAt: new Date().toISOString(),
        })
        .where(row(orgId, connectionId));
    },
  };
}

/**
 * Re-encrypts, with the current key, every stored credential in the actor's organisation that one
 * of the keyring's previous keys wrote. Returns how many were re-encrypted. Used when rotating
 * keys.
 */
export async function reencryptCredentials(tx: Transaction, keyring: Keyring): Promise<number> {
  if (keyring.keyIds.length < 2) return 0;
  const stale = await tx
    .select({ id: schema.connections.id, orgId: schema.connections.orgId })
    .from(schema.connections)
    .where(
      and(
        isNotNull(schema.connections.credentialCiphertext),
        inArray(
          schema.connections.credentialKeyId,
          keyring.keyIds.filter((id) => id !== keyring.currentKeyId),
        ),
      ),
    );
  const store = createCredentialStore(tx, keyring);
  for (const connection of stale) {
    const credentials = await store.get(connection.orgId, connection.id);
    if (credentials) await store.put(connection.orgId, connection.id, credentials);
  }
  return stale.length;
}
