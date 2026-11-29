/**
 * Test fixtures for the access layer. People, organisations, memberships and agent accounts are
 * created with the owner connection (the application role cannot write them, and acting as
 * someone who is not a real member sees nothing). Everything under test then runs as hub_app.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Actor, PlaybookError, OrgRole, Visibility } from '@playbook/contracts';
import { createDatabase, type Database } from '@playbook/db';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import { expect } from 'vitest';

export interface Harness {
  tdb: TestDatabase;
  owner: pg.Pool;
  db: Database;
  createOrganisation(opts?: { operator?: boolean; name?: string }): Promise<string>;
  createUser(name?: string): Promise<string>;
  addMember(orgId: string, userId: string, role: OrgRole): Promise<void>;
  /** A new person who is a member of the organisation with the role, as an actor. */
  createMember(orgId: string, role: OrgRole): Promise<Actor & { kind: 'user' }>;
  createAgent(
    orgId: string,
    createdBy: string,
    roleCeiling: OrgRole,
    opts?: { disabled?: boolean },
  ): Promise<string>;
  createRepository(
    orgId: string,
    createdBy: string,
    opts?: { visibility?: Visibility; kind?: 'knowledge' | 'brain' | 'industry' },
  ): Promise<string>;
  /** Rows of the audit log, read as the owner (no row-level security). */
  auditRows(where?: { action?: string; actorId?: string }): Promise<AuditRow[]>;
  close(): Promise<void>;
}

export interface AuditRow {
  id: string;
  org_id: string | null;
  actor_kind: string;
  actor_id: string;
  on_behalf_of: string | null;
  action: string;
  resource_kind: string;
  resource_id: string | null;
  result: string;
  details: Record<string, unknown>;
}

export async function createHarness(): Promise<Harness> {
  const tdb = await createTestDatabase();
  const owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  const app = createDatabase(tdb.appUrl, { max: 4 });

  const harness: Harness = {
    tdb,
    owner,
    db: app.db,

    async createOrganisation(opts = {}) {
      const orgId = randomUUID();
      await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
        orgId,
        opts.name ?? `Organisation ${orgId.slice(0, 8)}`,
        `org-${orgId}`,
      ]);
      if (opts.operator)
        await owner.query(
          `insert into organization_platform (org_id, is_operator) values ($1, true)`,
          [orgId],
        );
      return orgId;
    },

    async createUser(name = 'Test Person') {
      const userId = randomUUID();
      await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
        userId,
        name,
        `${userId}@example.test`,
      ]);
      return userId;
    },

    async addMember(orgId, userId, role) {
      await owner.query(`insert into member (organization_id, user_id, role) values ($1, $2, $3)`, [
        orgId,
        userId,
        role,
      ]);
    },

    async createMember(orgId, role) {
      const userId = await harness.createUser(`Person (${role})`);
      await harness.addMember(orgId, userId, role);
      return { kind: 'user', id: userId, orgId };
    },

    async createAgent(orgId, createdBy, roleCeiling, opts = {}) {
      const id = randomUUID();
      await owner.query(
        `insert into agent_accounts (id, org_id, name, role_ceiling, created_by, disabled_at)
         values ($1, $2, 'Agent', $3, $4, $5)`,
        [id, orgId, roleCeiling, createdBy, opts.disabled ? new Date().toISOString() : null],
      );
      return id;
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
          'Pricing playbook',
          opts.visibility ?? 'private',
          createdBy,
        ],
      );
      return id;
    },

    async auditRows(where = {}) {
      const result = await owner.query<AuditRow>(
        `select id::text, org_id, actor_kind, actor_id, on_behalf_of, action, resource_kind,
                resource_id, result, details
           from audit_log
          where ($1::text is null or action = $1) and ($2::text is null or actor_id = $2)
          order by id`,
        [where.action ?? null, where.actorId ?? null],
      );
      return result.rows;
    },

    async close() {
      await app.close();
      await owner.end();
      await tdb.drop();
    },
  };
  return harness;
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
