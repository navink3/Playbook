/**
 * Test support for the REST API: a fresh database with the platform data and the app catalogue
 * seeded, organisations with one member per role, and a `call` that sends a Request through
 * handleApiRequest exactly as the route does. People, organisations and memberships are written
 * with the owner connection (as the core tests do); everything under test runs as hub_app.
 * Only tests import this file.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Actor, OrgRole, TokenScope } from '@playbook/contracts';
import { seedCatalogue } from '@playbook/connectors';
import {
  closeIdentity,
  configureFileStorage,
  configureIdentity,
  createAgent,
  createLocalFileStorage,
  createToken,
  resetApiRateLimits,
  type Identity,
} from '@playbook/core';
import { createDatabase, type Database } from '@playbook/db';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import { seedPlatformData } from '@playbook/ontology';
import { handleApiRequest } from '../handler';
import type { ApiDatabase } from '../types';

export type Person = Actor & { kind: 'user'; name: string; email: string };

export interface Organisation {
  id: string;
  slug: string;
  name: string;
  owner: Person;
  admin: Person;
  approver: Person;
  editor: Person;
  viewer: Person;
}

export interface CallOptions {
  /** A bearer token secret. */
  token?: string;
  /** A session Cookie header. */
  cookie?: string;
  /** A JSON body. */
  body?: unknown;
  /** A multipart body. */
  form?: FormData;
  headers?: Record<string, string>;
}

export interface ApiResult {
  status: number;
  body: unknown;
  headers: Headers;
  text: string;
}

export interface ApiHarness {
  tdb: TestDatabase;
  owner: pg.Pool;
  db: Database;
  identity: Identity;
  organisation(opts?: { operator?: boolean; name?: string }): Promise<Organisation>;
  member(orgId: string, role: OrgRole, name?: string): Promise<Person>;
  /** A token secret for the person, through core/tokens. */
  token(person: Actor, scopes?: TokenScope[], agentId?: string): Promise<string>;
  /** A new AI agent in the organisation, created by its owner. */
  agent(organisation: Organisation, ceiling?: 'editor' | 'viewer'): Promise<string>;
  /** Signs a person up through Better Auth, makes them a member, and returns their session cookie. */
  sessionFor(orgId: string, role: OrgRole): Promise<{ person: Person; cookie: string }>;
  call(method: string, path: string, options?: CallOptions): Promise<ApiResult>;
  close(): Promise<void>;
}

const run = randomBytes(3).toString('hex');
let counter = 0;

export const TEST_APP_URL = 'http://localhost:3000';

export async function createApiHarness(): Promise<ApiHarness> {
  const tdb = await createTestDatabase();
  const owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  const app = createDatabase(tdb.appUrl, { max: 6 });
  const seeder = createDatabase(tdb.ownerUrl, { max: 1 });
  try {
    await seedPlatformData(seeder.db);
    await seedCatalogue(seeder.db);
  } finally {
    await seeder.close();
  }
  const identity = configureIdentity({
    authUrl: tdb.authUrl,
    appUrl: TEST_APP_URL,
    secret: randomBytes(32).toString('base64'),
  });
  const storageRoot = await mkdtemp(join(tmpdir(), 'hub-api-test-'));
  configureFileStorage(createLocalFileStorage(storageRoot));
  await resetApiRateLimits();

  const harness: ApiHarness = {
    tdb,
    owner,
    db: app.db,
    identity,

    async member(orgId, role, name = `Person (${role})`) {
      counter += 1;
      const id = randomUUID();
      const email = `wp21-${run}-${counter}@example.test`;
      await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
        id,
        name,
        email,
      ]);
      await owner.query(`insert into member (organization_id, user_id, role) values ($1, $2, $3)`, [
        orgId,
        id,
        role,
      ]);
      return { kind: 'user', id, orgId, name, email };
    },

    async organisation(opts = {}) {
      const id = randomUUID();
      const slug = `org-${run}-${randomBytes(4).toString('hex')}`;
      const name = opts.name ?? `Organisation ${slug}`;
      await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
        id,
        name,
        slug,
      ]);
      if (opts.operator)
        await owner.query(
          `insert into organization_platform (org_id, is_operator) values ($1, true)`,
          [id],
        );
      return {
        id,
        slug,
        name,
        owner: await harness.member(id, 'owner', 'Olivia Owner'),
        admin: await harness.member(id, 'admin', 'Adam Admin'),
        approver: await harness.member(id, 'approver', 'Aisha Approver'),
        editor: await harness.member(id, 'editor', 'Ed Editor'),
        viewer: await harness.member(id, 'viewer', 'Vera Viewer'),
      };
    },

    async token(person, scopes = ['read', 'write', 'automations', 'admin'], agentId) {
      const created = await createToken(app.db, person, {
        organizationId: person.orgId,
        name: `Test token ${(counter += 1)}`,
        scopes,
        ...(agentId ? { agentId } : {}),
      });
      return created.secret;
    },

    async agent(organisation, ceiling = 'editor') {
      const agent = await createAgent(app.db, organisation.owner, {
        organizationId: organisation.id,
        name: `Agent ${(counter += 1)}`,
        roleCeiling: ceiling,
      });
      return agent.id;
    },

    async sessionFor(orgId, role) {
      counter += 1;
      const email = `wp21-session-${run}-${counter}@example.test`;
      const name = `Session person (${role})`;
      const result = await identity.auth.api.signUpEmail({
        body: { name, email, password: 'a long test password' },
        returnHeaders: true,
      });
      const cookie = (result.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      const id = result.response.user.id;
      await owner.query(`insert into member (organization_id, user_id, role) values ($1, $2, $3)`, [
        orgId,
        id,
        role,
      ]);
      await owner.query(`update session set active_organization_id = $1 where user_id = $2`, [
        orgId,
        id,
      ]);
      return { person: { kind: 'user', id, orgId, name, email }, cookie };
    },

    async call(method, path, options = {}) {
      const headers = new Headers(options.headers);
      if (options.token) headers.set('authorization', `Bearer ${options.token}`);
      if (options.cookie) headers.set('cookie', options.cookie);
      // A browser sends the page's Origin with every request that changes something; tests that
      // are about that header set their own (an empty one for none).
      if (options.cookie && !headers.has('origin')) headers.set('origin', TEST_APP_URL);
      let body: BodyInit | undefined;
      if (options.form) body = options.form;
      else if (options.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(options.body);
      }
      const request = new Request(`${TEST_APP_URL}/api/v1${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
      });
      const response = await handleApiRequest(request, { db: app.db as ApiDatabase });
      const text = await response.text();
      let parsed: unknown = text;
      if ((response.headers.get('content-type') ?? '').includes('application/json'))
        parsed = text ? JSON.parse(text) : undefined;
      return { status: response.status, body: parsed, headers: response.headers, text };
    },

    async close() {
      configureFileStorage(null);
      await closeIdentity();
      await app.close();
      await owner.end();
      await rm(storageRoot, { recursive: true, force: true });
      await tdb.drop();
    },
  };
  return harness;
}

/** A text file as a multipart upload. */
export function textUpload(name: string, content: string, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.set('file', new File([content], name, { type: 'text/plain' }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}
