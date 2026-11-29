/**
 * Encryption keys for credentials at rest: AES-256-GCM, with a key id stored beside every
 * ciphertext so keys can rotate. New ciphertext always uses the current key; older keys are kept
 * only to read (and re-encrypt) what they wrote.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { PlaybookError } from '@playbook/contracts';

/** Ciphertext layout: format byte, 12-byte IV, 16-byte authentication tag, then the ciphertext. */
const FORMAT = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;

export interface EncryptedValue {
  ciphertext: Buffer;
  keyId: string;
}

export interface Keyring {
  /** Id of the key new ciphertext is written with. */
  readonly currentKeyId: string;
  /** Every key id this keyring can read. */
  readonly keyIds: readonly string[];
  /** Encrypts plaintext with the current key. `context` is bound in and must match on decrypt. */
  encrypt(plaintext: Buffer, context: string): EncryptedValue;
  /** Decrypts with the key the value names. Throws INTERNAL, never revealing the content. */
  decrypt(value: EncryptedValue, context: string): Buffer;
}

function keyError(message: string): PlaybookError {
  return new PlaybookError('INTERNAL', { message });
}

/** Decodes a base64 key and checks it is 32 bytes. */
export function parseEncryptionKey(encoded: string): Buffer {
  const key = Buffer.from(encoded.trim(), 'base64');
  if (key.length !== KEY_LENGTH)
    throw keyError(
      'The credentials encryption key must be 32 bytes, base64 encoded. Run `npm run setup` to create one.',
    );
  return key;
}

/** The key id: derived from the key itself, so it needs no separate configuration. */
export function keyIdOf(key: Buffer): string {
  return `k1-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

/**
 * A keyring from the current key and any previous keys (each 32 bytes, base64). Previous keys
 * decrypt only.
 */
export function createKeyring(current: string, previous: readonly string[] = []): Keyring {
  const currentKey = parseEncryptionKey(current);
  const currentKeyId = keyIdOf(currentKey);
  const keys = new Map<string, Buffer>([[currentKeyId, currentKey]]);
  for (const encoded of previous) {
    const key = parseEncryptionKey(encoded);
    keys.set(keyIdOf(key), key);
  }

  return {
    currentKeyId,
    keyIds: [...keys.keys()],
    encrypt(plaintext, context) {
      const iv = randomBytes(IV_LENGTH);
      const cipher = createCipheriv('aes-256-gcm', currentKey, iv, { authTagLength: TAG_LENGTH });
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      return {
        ciphertext: Buffer.concat([Buffer.from([FORMAT]), iv, tag, body]),
        keyId: currentKeyId,
      };
    },
    decrypt(value, context) {
      const key = keys.get(value.keyId);
      if (!key)
        throw keyError('Stored credentials were encrypted with a key this Playbook no longer has.');
      const data = value.ciphertext;
      if (data.length < 1 + IV_LENGTH + TAG_LENGTH || data[0] !== FORMAT)
        throw keyError('Stored credentials are not in a format this Playbook can read.');
      const iv = data.subarray(1, 1 + IV_LENGTH);
      const tag = data.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH);
      const body = data.subarray(1 + IV_LENGTH + TAG_LENGTH);
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
        decipher.setAAD(Buffer.from(context, 'utf8'));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]);
      } catch {
        throw keyError('Stored credentials could not be read.');
      }
    },
  };
}

/**
 * Encrypts into one self-describing value, for columns with no key id beside them (the OAuth code
 * verifier): a length byte, the key id, then the ciphertext.
 */
export function seal(keyring: Keyring, plaintext: Buffer, context: string): Buffer {
  const { ciphertext, keyId } = keyring.encrypt(plaintext, context);
  const id = Buffer.from(keyId, 'utf8');
  return Buffer.concat([Buffer.from([id.length]), id, ciphertext]);
}

/** Decrypts a value written by seal. */
export function unseal(keyring: Keyring, sealed: Buffer, context: string): Buffer {
  const length = sealed[0] ?? 0;
  if (sealed.length < 1 + length) throw keyError('Stored value could not be read.');
  const keyId = sealed.subarray(1, 1 + length).toString('utf8');
  return keyring.decrypt({ keyId, ciphertext: sealed.subarray(1 + length) }, context);
}

/**
 * The keyring from the environment: CREDENTIALS_ENCRYPTION_KEY (current) and, when rotating,
 * CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS (comma-separated, decrypt only).
 */
export function keyringFromEnvironment(env: NodeJS.ProcessEnv = process.env): Keyring {
  const current = env.CREDENTIALS_ENCRYPTION_KEY;
  if (!current)
    throw keyError(
      'CREDENTIALS_ENCRYPTION_KEY is not set. Run `npm run setup` or copy .env.example to .env.',
    );
  const previous = (env.CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  return createKeyring(current, previous);
}
