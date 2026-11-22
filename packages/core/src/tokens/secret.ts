/**
 * Access token secrets. A secret is 32 random bytes, shown once to the person who creates it.
 * Only its SHA-256 is stored (C8 access_tokens.token_hash), with its first characters as a prefix
 * so people can recognise it in a list.
 */
import { createHash, randomBytes } from 'node:crypto';

/** What every access token secret starts with, so it is easy to spot in a configuration file. */
export const TOKEN_SECRET_PREFIX = 'hub_';
/** Characters of the secret kept as its recognisable prefix. */
export const TOKEN_PREFIX_LENGTH = 12;

const SECRET_PATTERN = /^hub_[A-Za-z0-9_-]{43}$/;

/** A new secret: hub_ followed by 32 random bytes in base64url. */
export function newTokenSecret(): string {
  return `${TOKEN_SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** The stored form of a secret: its SHA-256, in hex. */
export function hashTokenSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** The first characters of a secret, stored to help people recognise it. */
export function tokenPrefixOf(secret: string): string {
  return secret.slice(0, TOKEN_PREFIX_LENGTH);
}

/** Whether a string has the form of a secret this module issues. */
export function looksLikeTokenSecret(value: string): boolean {
  return SECRET_PATTERN.test(value);
}
