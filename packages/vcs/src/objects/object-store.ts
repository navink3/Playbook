/**
 * The object store of one repository: entry and tree objects, content-addressed. Objects are stored
 * per repository; a store reads and writes only its own repository's rows. The store never sets
 * published: the release service does.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Entry, EntryObject, TreeObject } from '@playbook/contracts';
import { PlaybookError } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { hashEntry, hashTree, isHash } from '../hashing/index.js';
import { Issues, isPlainRecord, notFound, pointerSegment } from './issues.js';
import type { RepositoryScope } from './repository-scope.js';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const ENTRY_KEYS = new Set(['id', 'typeId', 'typeVersion', 'data']);

export type ObjectKind = 'entry' | 'tree';

export interface ObjectStoreOptions {
  /**
   * Whether an entry's type is company-private (sharing class). The caller supplies it, usually
   * from the ontology registry. Required to store entries, so that no entry is ever recorded as
   * knowledge by default.
   */
  isCompanyPrivate?: (entry: Entry) => boolean | Promise<boolean>;
}

export interface ObjectStore {
  readonly repositoryId: string;
  /** Stores an entry object and returns its identity. Storing the same content again is a no-op. */
  putEntry(entry: Entry): Promise<string>;
  /** Stores a tree object and returns its identity. Every entry it names must already be stored. */
  putTree(tree: TreeObject): Promise<string>;
  /** Reads an entry object. NOT_FOUND when this repository does not hold it. */
  getEntry(hash: string): Promise<EntryObject>;
  /** Reads a tree object. NOT_FOUND when this repository does not hold it. */
  getTree(hash: string): Promise<TreeObject>;
  /** Reads several entry objects at once. NOT_FOUND when any is missing. */
  getEntries(hashes: readonly string[]): Promise<Map<string, EntryObject>>;
  /** True when this repository holds an object with this identity. */
  has(hash: string): Promise<boolean>;
}

/**
 * Adds an issue for anything PostgreSQL jsonb or RFC 8785 cannot hold exactly: non-JSON values,
 * non-finite numbers, lone surrogates and the NUL character.
 */
export function checkStorableJson(value: unknown, path: string, issues: Issues): void {
  switch (typeof value) {
    case 'string':
      if (value.includes('\u0000') || LONE_SURROGATE.test(value))
        issues.add(path, 'invalid', 'This text contains a character that cannot be stored.');
      return;
    case 'number':
      if (!Number.isFinite(value)) issues.add(path, 'wrong-type', 'This number is not valid.');
      return;
    case 'boolean':
      return;
    case 'object':
      if (value === null) return;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          if (!(i in value) || value[i] === undefined) issues.add(`${path}/${i}`, 'wrong-type');
          else checkStorableJson(value[i], `${path}/${i}`, issues);
        }
        return;
      }
      {
        const proto = Object.getPrototypeOf(value) as unknown;
        if (proto !== Object.prototype && proto !== null) {
          issues.add(path, 'wrong-type');
          return;
        }
      }
      for (const [key, member] of Object.entries(value)) {
        const memberPath = `${path}/${pointerSegment(key)}`;
        if (key.includes('\u0000') || LONE_SURROGATE.test(key))
          issues.add(
            memberPath,
            'invalid',
            'This name contains a character that cannot be stored.',
          );
        if (member !== undefined) checkStorableJson(member, memberPath, issues);
      }
      return;
    default:
      issues.add(path, 'wrong-type');
  }
}

/** Checks that a value is an entry object (Entry) that can be stored exactly. */
export function checkEntryObject(entry: unknown, path: string, issues: Issues): void {
  if (!isPlainRecord(entry)) {
    issues.add(path, 'wrong-type', 'An entry must be an object.');
    return;
  }
  for (const key of Object.keys(entry))
    if (!ENTRY_KEYS.has(key) && entry[key] !== undefined)
      issues.add(`${path}/${pointerSegment(key)}`, 'unknown-field');
  if (typeof entry.id !== 'string' || entry.id.length === 0) issues.add(`${path}/id`, 'required');
  if (typeof entry.typeId !== 'string' || entry.typeId.length === 0)
    issues.add(`${path}/typeId`, 'required');
  if (
    typeof entry.typeVersion !== 'number' ||
    !Number.isInteger(entry.typeVersion) ||
    entry.typeVersion < 1
  )
    issues.add(`${path}/typeVersion`, 'wrong-type', 'The type version must be a whole number.');
  if (!isPlainRecord(entry.data)) issues.add(`${path}/data`, 'wrong-type');
  checkStorableJson(entry, path, issues);
}

function toEntryObject(entry: Entry): EntryObject {
  return { id: entry.id, typeId: entry.typeId, typeVersion: entry.typeVersion, data: entry.data };
}

interface ObjectRow {
  hash: string;
  kind: ObjectKind;
  body: EntryObject | TreeObject;
  companyPrivate: boolean;
  published: boolean;
}

/** Reads object rows of one repository by identity. Missing objects are simply absent. */
export async function readObjectRows(
  tx: Transaction,
  repositoryId: string,
  hashes: readonly string[],
): Promise<Map<string, ObjectRow>> {
  const unique = [...new Set(hashes)];
  const out = new Map<string, ObjectRow>();
  if (unique.length === 0) return out;
  const o = schema.objects;
  const rows = await tx
    .select({
      hash: o.hash,
      kind: o.kind,
      body: o.body,
      companyPrivate: o.companyPrivate,
      published: o.published,
    })
    .from(o)
    .where(and(eq(o.repositoryId, repositoryId), inArray(o.hash, unique)));
  for (const row of rows) out.set(row.hash, row);
  return out;
}

/** Reads a tree object of one repository. NOT_FOUND when missing. */
export async function readTreeObject(
  tx: Transaction,
  repositoryId: string,
  hash: string,
): Promise<TreeObject> {
  const row = (await readObjectRows(tx, repositoryId, [hash])).get(hash);
  if (!row || row.kind !== 'tree') throw notFound();
  return row.body as TreeObject;
}

/** Reads entry objects of one repository. NOT_FOUND when any is missing. */
export async function readEntryObjects(
  tx: Transaction,
  repositoryId: string,
  hashes: readonly string[],
): Promise<Map<string, EntryObject>> {
  const rows = await readObjectRows(tx, repositoryId, hashes);
  const out = new Map<string, EntryObject>();
  for (const hash of hashes) {
    const row = rows.get(hash);
    if (!row || row.kind !== 'entry') throw notFound();
    out.set(hash, row.body as EntryObject);
  }
  return out;
}

/** Opens the object store of one repository in the caller's transaction. */
export function createObjectStore(
  tx: Transaction,
  scope: RepositoryScope,
  options: ObjectStoreOptions = {},
): ObjectStore {
  const { repositoryId, orgId } = scope;

  return {
    repositoryId,

    async putEntry(entry) {
      const issues = new Issues();
      checkEntryObject(entry, '', issues);
      issues.throwIfAny();
      if (!options.isCompanyPrivate)
        throw new PlaybookError('INTERNAL', {
          details: { reason: 'createObjectStore needs isCompanyPrivate to store entries.' },
        });
      const body = toEntryObject(entry);
      const hash = hashEntry(body);
      const companyPrivate = await options.isCompanyPrivate(body);
      if (typeof companyPrivate !== 'boolean')
        throw new PlaybookError('INTERNAL', {
          details: { reason: 'isCompanyPrivate must return true or false.' },
        });
      await tx
        .insert(schema.objects)
        .values({ repositoryId, orgId, hash, kind: 'entry', body, companyPrivate })
        .onConflictDoNothing();
      return hash;
    },

    async putTree(tree) {
      const issues = new Issues();
      if (!isPlainRecord(tree) || !isPlainRecord(tree.entries)) {
        issues.add('/entries', 'required');
        issues.throwIfAny();
      }
      for (const key of Object.keys(tree))
        if (key !== 'entries') issues.add(`/${pointerSegment(key)}`, 'unknown-field');
      const entries: Record<string, string> = {};
      for (const [entryId, hash] of Object.entries(tree.entries)) {
        const field = `/entries/${pointerSegment(entryId)}`;
        if (entryId.length === 0) issues.add(field, 'required');
        if (!isHash(hash)) issues.add(field, 'invalid-format');
        else entries[entryId] = hash;
      }
      checkStorableJson(tree, '', issues);
      issues.throwIfAny();

      const hashes = Object.values(entries);
      if (hashes.length > 0) {
        const o = schema.objects;
        const unique = [...new Set(hashes)];
        const found = await tx
          .select({ hash: o.hash, kind: o.kind, id: sql<string | null>`${o.body}->>'id'` })
          .from(o)
          .where(and(eq(o.repositoryId, repositoryId), inArray(o.hash, unique)));
        const byHash = new Map(found.map((r) => [r.hash, r]));
        for (const [entryId, hash] of Object.entries(entries)) {
          const row = byHash.get(hash);
          const field = `/entries/${pointerSegment(entryId)}`;
          if (!row || row.kind !== 'entry')
            issues.add(field, 'invalid-reference', 'This entry has not been stored.');
          else if (row.id !== entryId)
            issues.add(field, 'invalid-reference', 'This is a different entry.');
        }
        issues.throwIfAny();
      }

      const body: TreeObject = { entries };
      const hash = hashTree(body);
      await tx
        .insert(schema.objects)
        .values({ repositoryId, orgId, hash, kind: 'tree', body, companyPrivate: false })
        .onConflictDoNothing();
      return hash;
    },

    async getEntry(hash) {
      const map = await readEntryObjects(tx, repositoryId, [hash]);
      return map.get(hash) as EntryObject;
    },

    getTree(hash) {
      return readTreeObject(tx, repositoryId, hash);
    },

    getEntries(hashes) {
      return readEntryObjects(tx, repositoryId, hashes);
    },

    async has(hash) {
      return (await readObjectRows(tx, repositoryId, [hash])).has(hash);
    },
  };
}
