/**
 * Test fixtures. Organisations, people, memberships, repositories and versions are created with
 * the owner connection (the application role cannot write them, and acting as someone who is not
 * a real member sees nothing). Everything under test then runs as hub_app.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Actor, Entry, PlaybookError, OrgRole, Visibility } from '@playbook/contracts';
import { createDatabase, type Database } from '@playbook/db';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import { expect } from 'vitest';

export interface AiCallRow {
  id: string;
  org_id: string;
  actor_kind: string;
  actor_id: string;
  on_behalf_of: string | null;
  purpose: string;
  provider: string;
  model: string | null;
  sources: unknown[];
  input_tokens: number;
  output_tokens: number;
  cost_usd: string;
  status: string;
  error_code: string | null;
}

export interface Harness {
  tdb: TestDatabase;
  owner: pg.Pool;
  db: Database;
  createOrganisation(name?: string): Promise<string>;
  createMember(orgId: string, role: OrgRole, name?: string): Promise<Actor & { kind: 'user' }>;
  createAgent(orgId: string, person: Actor, roleCeiling: OrgRole): Promise<Actor>;
  createRepository(
    orgId: string,
    createdBy: string,
    opts?: { visibility?: Visibility; kind?: 'knowledge' | 'brain' | 'industry'; name?: string },
  ): Promise<string>;
  /** Stores one version holding the entries, as the owner. Returns the version's id. */
  createVersion(
    repositoryId: string,
    orgId: string,
    author: Actor,
    entries: Entry[],
    opts?: { published?: boolean; companyPrivate?: string[] },
  ): Promise<string>;
  createFile(orgId: string, createdBy: string, name: string, text: string): Promise<string>;
  setLimit(orgId: string, usd: number | null): Promise<void>;
  /** An earlier call's cost, as an ai_calls row written by the owner. */
  addSpend(actor: Actor, costUsd: number, createdAt?: Date): Promise<void>;
  aiCalls(orgId: string): Promise<AiCallRow[]>;
  auditRows(
    actorId: string,
  ): Promise<{ action: string; result: string; details: Record<string, unknown> }[]>;
  close(): Promise<void>;
}

const hash = () => randomBytes(32).toString('hex');

export async function createHarness(): Promise<Harness> {
  const tdb = await createTestDatabase();
  const owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  const app = createDatabase(tdb.appUrl, { max: 4 });

  const createUser = async (name: string) => {
    const userId = randomUUID();
    await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
      userId,
      name,
      `${userId}@example.test`,
    ]);
    return userId;
  };

  const insertObject = async (
    repositoryId: string,
    orgId: string,
    kind: 'entry' | 'tree',
    body: unknown,
    published: boolean,
    companyPrivate = false,
  ) => {
    const objectHash = hash();
    await owner.query(
      `insert into objects (repository_id, org_id, hash, kind, body, published, company_private)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [repositoryId, orgId, objectHash, kind, JSON.stringify(body), published, companyPrivate],
    );
    return objectHash;
  };

  return {
    tdb,
    owner,
    db: app.db,

    async createOrganisation(name) {
      const orgId = randomUUID();
      await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
        orgId,
        name ?? `Organisation ${orgId.slice(0, 8)}`,
        `org-${orgId}`,
      ]);
      return orgId;
    },

    async createMember(orgId, role, name) {
      const userId = await createUser(name ?? `Person (${role})`);
      await owner.query(`insert into member (organization_id, user_id, role) values ($1, $2, $3)`, [
        orgId,
        userId,
        role,
      ]);
      return { kind: 'user', id: userId, orgId };
    },

    async createAgent(orgId, person, roleCeiling) {
      const id = randomUUID();
      await owner.query(
        `insert into agent_accounts (id, org_id, name, role_ceiling, created_by)
         values ($1, $2, 'Agent', $3, $4)`,
        [id, orgId, roleCeiling, person.id],
      );
      return { kind: 'agent', id, orgId, onBehalfOf: person.id };
    },

    async createRepository(orgId, createdBy, opts = {}) {
      const id = randomUUID();
      await owner.query(
        `insert into repositories (id, org_id, kind, slug, name, visibility, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          orgId,
          opts.kind ?? 'knowledge',
          `repository-${id}`,
          opts.name ?? 'Pricing playbook',
          opts.visibility ?? 'private',
          createdBy,
        ],
      );
      return id;
    },

    async createVersion(repositoryId, orgId, author, entries, opts = {}) {
      const published = opts.published ?? false;
      const tree: Record<string, string> = {};
      for (const entry of entries) {
        const isPrivate = opts.companyPrivate?.includes(entry.id) ?? false;
        tree[entry.id] = await insertObject(
          repositoryId,
          orgId,
          'entry',
          entry,
          published && !isPrivate,
          isPrivate,
        );
      }
      const treeHash = await insertObject(
        repositoryId,
        orgId,
        'tree',
        { entries: tree },
        published,
      );
      const id = hash();
      const createdAt = new Date().toISOString();
      const body = {
        tree: treeHash,
        parents: [],
        author,
        message: 'A version',
        createdAt,
        kind: 'edit',
        provenance: [],
      };
      await owner.query(
        `insert into commits (repository_id, org_id, id, tree_hash, parents, author_kind, author_id,
           on_behalf_of, message, kind, body, published, committed_at)
         values ($1, $2, $3, $4, '{}', $5, $6, $7, $8, 'edit', $9, $10, $11)`,
        [
          repositoryId,
          orgId,
          id,
          treeHash,
          author.kind,
          author.id,
          author.onBehalfOf ?? null,
          body.message,
          JSON.stringify(body),
          published,
          createdAt,
        ],
      );
      if (published)
        await owner.query(
          `insert into releases (repository_id, org_id, version, major, minor, commit_id, created_by)
           values ($1, $2, '1.0', 1, 0, $3, $4)`,
          [repositoryId, orgId, id, author.id],
        );
      return id;
    },

    async createFile(orgId, createdBy, name, text) {
      const id = randomUUID();
      await owner.query(
        `insert into files (id, org_id, name, media_type, size_bytes, sha256, storage_key, uploaded_by)
         values ($1, $2, $3, 'text/plain', $4, $5, $6, $7)`,
        [id, orgId, name, text.length, hash(), `files/${id}`, createdBy],
      );
      await owner.query(`insert into file_texts (file_id, org_id, text) values ($1, $2, $3)`, [
        id,
        orgId,
        text,
      ]);
      return id;
    },

    async setLimit(orgId, usd) {
      await owner.query(
        `insert into organization_limits (org_id, ai_monthly_limit_usd) values ($1, $2)
         on conflict (org_id) do update set ai_monthly_limit_usd = excluded.ai_monthly_limit_usd`,
        [orgId, usd],
      );
    },

    async addSpend(actor, costUsd, createdAt = new Date()) {
      await owner.query(
        `insert into ai_calls (org_id, actor_kind, actor_id, purpose, provider, model, sources,
           input_tokens, output_tokens, cost_usd, status, created_at)
         values ($1, $2, $3, 'earlier.call', 'scripted', 'scripted', '[]', 0, 0, $4, 'succeeded', $5)`,
        [actor.orgId, actor.kind, actor.id, costUsd, createdAt.toISOString()],
      );
    },

    async aiCalls(orgId) {
      const result = await owner.query<AiCallRow>(
        `select id, org_id, actor_kind, actor_id, on_behalf_of, purpose, provider, model, sources,
                input_tokens, output_tokens, cost_usd::text, status, error_code
           from ai_calls where org_id = $1 and purpose <> 'earlier.call' order by created_at, id`,
        [orgId],
      );
      return result.rows;
    },

    async auditRows(actorId) {
      const result = await owner.query<{
        action: string;
        result: string;
        details: Record<string, unknown>;
      }>(`select action, result, details from audit_log where actor_id = $1 order by id`, [
        actorId,
      ]);
      return result.rows;
    },

    async close() {
      await app.close();
      await owner.end();
      await tdb.drop();
    },
  };
}

/** An entry object. */
export function entry(data: Record<string, unknown>, typeId = 'playbook.principle'): Entry {
  return { id: randomUUID(), typeId, typeVersion: 1, data };
}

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
