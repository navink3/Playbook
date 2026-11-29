/**
 * Test fixtures. Organisations, people, memberships and repositories are created with the owner
 * connection (the application role cannot write them); all versioning work then runs as a member
 * through withActor on the application connection, so the tests hold once row-level security is in
 * place. markReleased stands in for the release service.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type {
  Actor,
  Commit,
  Entry,
  EntryProvenance,
  PlaybookError,
  TreeObject,
  Visibility,
} from '@playbook/contracts';
import { createDatabase, withActor, type Database, type Transaction } from '@playbook/db';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import { expect } from 'vitest';
import {
  changedEntryIds,
  createCommit,
  createObjectStore,
  hashTree,
  readTreeAt,
  type RepositoryScope,
} from '../src/index.js';

export interface Member {
  orgId: string;
  userId: string;
  actor: Actor & { kind: 'user' };
}

export interface Harness {
  tdb: TestDatabase;
  owner: pg.Pool;
  app: { db: Database; close(): Promise<void> };
  as<T>(member: Member, fn: (tx: Transaction) => Promise<T>): Promise<T>;
  createMember(): Promise<Member>;
  createRepository(
    member: Member,
    opts?: { visibility?: Visibility; kind?: 'knowledge' | 'brain' | 'industry' },
  ): Promise<string>;
  markReleased(repositoryId: string, commitId: string, version?: string): Promise<void>;
  close(): Promise<void>;
}

export async function createHarness(): Promise<Harness> {
  const tdb = await createTestDatabase();
  const owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  const app = createDatabase(tdb.appUrl, { max: 4 });

  return {
    tdb,
    owner,
    app,
    as: (member, fn) => withActor(app.db, member.actor, fn),

    async createMember() {
      const orgId = randomUUID();
      const userId = randomUUID();
      await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
        orgId,
        `Organisation ${orgId.slice(0, 8)}`,
        `org-${orgId}`,
      ]);
      await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
        userId,
        'Test Person',
        `${userId}@example.test`,
      ]);
      await owner.query(
        `insert into member (organization_id, user_id, role) values ($1, $2, 'owner')`,
        [orgId, userId],
      );
      return { orgId, userId, actor: { kind: 'user', id: userId, orgId } };
    },

    async createRepository(member, opts = {}) {
      const id = randomUUID();
      await owner.query(
        `insert into repositories (id, org_id, kind, slug, name, visibility, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          member.orgId,
          opts.kind ?? 'knowledge',
          `repo-${id}`,
          'Test repository',
          opts.visibility ?? 'private',
          member.userId,
        ],
      );
      return id;
    },

    async markReleased(repositoryId, commitId, version = '1.0') {
      const commit = await owner.query<{ tree_hash: string; org_id: string }>(
        `update commits set published = true where repository_id = $1 and id = $2
         returning tree_hash, org_id`,
        [repositoryId, commitId],
      );
      const row = commit.rows[0];
      if (!row) throw new Error('No such commit');
      const tree = await owner.query<{ body: { entries: Record<string, string> } }>(
        `update objects set published = true where repository_id = $1 and hash = $2 returning body`,
        [repositoryId, row.tree_hash],
      );
      const hashes = Object.values(tree.rows[0]!.body.entries);
      await owner.query(
        `update objects set published = true
          where repository_id = $1 and hash = any($2) and company_private = false`,
        [repositoryId, hashes],
      );
      const [major, minor, patch = '0'] = version.split('.');
      const creator = await owner.query<{ created_by: string }>(
        `select created_by from repositories where id = $1`,
        [repositoryId],
      );
      await owner.query(
        `insert into releases (repository_id, org_id, version, major, minor, patch, commit_id, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          repositoryId,
          row.org_id,
          version,
          Number(major),
          Number(minor),
          Number(patch),
          commitId,
          creator.rows[0]!.created_by,
        ],
      );
    },

    async close() {
      await app.close();
      await owner.end();
      await tdb.drop();
    },
  };
}

export const PRIVATE_TYPE = 'brain.note';
/** Stands in for the ontology's sharing class lookup. */
export const isCompanyPrivate = (entry: Entry): boolean => entry.typeId === PRIVATE_TYPE;

export function entry(data: Record<string, unknown> = {}, typeId = 'playbook.principle'): Entry {
  return { id: randomUUID(), typeId, typeVersion: 1, data };
}

export function provenanceFor(entryId: string): EntryProvenance {
  return { entryId, basis: 'expert-knowledge', sources: [], ai: 'none' };
}

export const draftName = () => `draft/${randomUUID()}`;

/** Asserts a promise rejects with a PlaybookError of the given code. */
export async function expectPlaybookError(
  promise: Promise<unknown>,
  code: string,
): Promise<PlaybookError> {
  const error = await promise.then(
    () => {
      throw new Error(`Expected ${code}, but it succeeded`);
    },
    (e: unknown) => e,
  );
  expect(error).toMatchObject({ name: 'PlaybookError', code });
  return error as PlaybookError;
}

export const EMPTY_TREE_HASH = hashTree({ entries: {} });

/** Writes a commit whose version holds exactly `entries`, with provenance for each change. */
export async function commitState(
  tx: Transaction,
  scope: RepositoryScope,
  author: Actor,
  entries: Entry[],
  parents: string[] = [],
  message = 'A version',
): Promise<Commit> {
  const store = createObjectStore(tx, scope, { isCompanyPrivate });
  const tree: TreeObject = { entries: {} };
  for (const e of entries) tree.entries[e.id] = await store.putEntry(e);
  const treeHash = await store.putTree(tree);
  const parentTree = parents[0] ? await readTreeAt(tx, scope.repositoryId, parents[0]) : null;
  return createCommit(tx, scope, {
    tree: treeHash,
    parents,
    author,
    message,
    kind: parents.length === 0 ? 'initial' : parents.length > 1 ? 'merge' : 'edit',
    provenance: changedEntryIds(tree, parentTree).map(provenanceFor),
  });
}
