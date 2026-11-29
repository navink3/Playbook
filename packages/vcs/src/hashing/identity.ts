/**
 * Content identity (HASH_DOMAINS): SHA-256 over the domain tag, a newline and the RFC 8785
 * canonical JSON of the object, written as 64 lower-case hex characters.
 */
import { createHash } from 'node:crypto';
import {
  HASH_DOMAINS,
  HASH_PATTERN,
  type CommitBody,
  type EntryObject,
  type TreeObject,
} from '@playbook/contracts';
import { canonicalize } from './canonical-json.js';

export type HashDomain = keyof typeof HASH_DOMAINS;

const HASH_REGEX = new RegExp(HASH_PATTERN);

/** The exact bytes that are hashed: domain tag, newline, canonical JSON. */
export function identityPreimage(domain: HashDomain, value: unknown): string {
  return `${HASH_DOMAINS[domain]}\n${canonicalize(value)}`;
}

/** SHA-256 identity of a value in one of the versioning hash domains. */
export function hashObject(domain: HashDomain, value: unknown): string {
  return createHash('sha256').update(identityPreimage(domain, value), 'utf8').digest('hex');
}

/** Identity of an entry object. */
export function hashEntry(entry: EntryObject): string {
  return hashObject('entry', entry);
}

/** Identity of a tree object. */
export function hashTree(tree: TreeObject): string {
  return hashObject('tree', tree);
}

/** Identity of a commit: the hash of its body. */
export function hashCommit(body: CommitBody): string {
  return hashObject('commit', body);
}

/** True when the value is a well-formed identity (HASH_PATTERN). */
export function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_REGEX.test(value);
}
