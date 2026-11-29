/**
 * Test fixtures for connectors. People, organisations, memberships and agents are created with the
 * owner connection; platform data and the connector catalogue are seeded as hub_owner, as
 * `npm run setup` does. Everything under test runs as hub_app through the services and runtime.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import type {
  Actor,
  BuiltinToolHandler,
  ConnectorDefinition,
  PlaybookError,
  OrgRole,
} from '@playbook/contracts';
import { createDatabase, type Database } from '@playbook/db';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import { seedPlatformData } from '@playbook/ontology';
import { expect } from 'vitest';
import {
  createConnectionServices,
  createConnectorEnvironment,
  createConnectorRuntime,
  createPlaybookTestApp,
  createKeyring,
  seedCatalogue,
  type AddressLookup,
  type ConnectionServices,
  type ConnectorEnvironment,
  type ConnectorEnvironmentOptions,
  type HttpTransport,
  type PlaybookConnectorRuntime,
  type PlaybookTestApp,
  type Keyring,
} from '../src/index.js';

export interface AuditRow {
  org_id: string | null;
  actor_id: string;
  action: string;
  resource_kind: string;
  resource_id: string | null;
  result: string;
  details: Record<string, unknown>;
}

export interface Harness {
  tdb: TestDatabase;
  owner: pg.Pool;
  ownerDb: Database;
  db: Database;
  keyring: Keyring;
  app: PlaybookTestApp;
  env: ConnectorEnvironment;
  services: ConnectionServices;
  createOrganisation(): Promise<string>;
  createMember(orgId: string, role: OrgRole): Promise<Actor & { kind: 'user' }>;
  createAgent(orgId: string, person: Actor, roleCeiling: OrgRole): Promise<Actor>;
  runtime(actor: Actor): PlaybookConnectorRuntime;
  /** Adds connector definitions as data, as an operator or the catalogue seed would. */
  addDefinitions(definitions: ConnectorDefinition[]): Promise<void>;
  auditRows(where?: { action?: string; resourceId?: string }): Promise<AuditRow[]>;
  close(): Promise<void>;
}

export interface HarnessOptions extends Omit<ConnectorEnvironmentOptions, 'keyring' | 'handlers'> {
  handlers?: BuiltinToolHandler[];
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const tdb = await createTestDatabase();
  const owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  const ownerConnection = createDatabase(tdb.ownerUrl, { max: 2 });
  await seedPlatformData(ownerConnection.db);
  await seedCatalogue(ownerConnection.db);
  const appConnection = createDatabase(tdb.appUrl, { max: 4 });

  const keyring = createKeyring(randomBytes(32).toString('base64'));
  const app = createPlaybookTestApp();
  const env = createConnectorEnvironment({
    redirectUri: 'http://localhost:3000/api/v1/connections/oauth/callback',
    settings: {},
    ...options,
    keyring,
    handlers: [...app.handlers, ...(options.handlers ?? [])],
  });

  const harness: Harness = {
    tdb,
    owner,
    ownerDb: ownerConnection.db,
    db: appConnection.db,
    keyring,
    app,
    env,
    services: createConnectionServices(env),

    async createOrganisation() {
      const orgId = randomUUID();
      await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
        orgId,
        `Organisation ${orgId.slice(0, 8)}`,
        `org-${orgId}`,
      ]);
      return orgId;
    },

    async createMember(orgId, role) {
      const userId = randomUUID();
      await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
        userId,
        `Person (${role})`,
        `${userId}@example.test`,
      ]);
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

    runtime: (actor) => createConnectorRuntime({ db: appConnection.db, actor, environment: env }),

    async addDefinitions(definitions) {
      await seedCatalogue(ownerConnection.db, definitions);
    },

    async auditRows(where = {}) {
      const result = await owner.query<AuditRow>(
        `select org_id, actor_id, action, resource_kind, resource_id, result, details
           from audit_log
          where ($1::text is null or action = $1) and ($2::text is null or resource_id = $2)
          order by id`,
        [where.action ?? null, where.resourceId ?? null],
      );
      return result.rows;
    },

    async close() {
      await appConnection.close();
      await ownerConnection.close();
      await owner.end();
      // A closed connection's server process can take a moment to exit on a busy machine; dropping
      // the database meanwhile fails, so try again briefly.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await tdb.drop();
          return;
        } catch (error) {
          if (attempt >= 10) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    },
  };
  return harness;
}

/** Asserts a promise rejects with a PlaybookError of the given code, and returns the error. */
export async function expectPlaybookError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => {
      throw new Error(`Expected ${code}, but it succeeded`);
    },
    (e: unknown) => e,
  );
  expect(error).toMatchObject({ name: 'PlaybookError', code });
  return error as PlaybookError;
}

/** A lookup that resolves the given names (and nothing else) to the given addresses. */
export function fixedLookup(addresses: Record<string, string>): AddressLookup {
  return async (hostname) => {
    const address = addresses[hostname];
    if (!address) throw new Error(`No address for ${hostname}`);
    return [{ address, family: address.includes(':') ? 6 : 4 }];
  };
}

// ------------------------------------------------------------------ fake OAuth app

/** A public address the fake app's names resolve to in tests. */
export const FAKE_PUBLIC_ADDRESS = '93.184.215.14';
export const FAKE_AUTH_HOST = 'auth.fake-app.example';
export const FAKE_API_HOST = 'api.fake-app.example';
export const FAKE_CLIENT_ID = 'fake-client-id';
export const FAKE_CLIENT_SECRET = 'fake-client-secret-value';

/** A connector definition signed in to with OAuth, whose one tool asks the fake app who you are. */
export const FAKE_OAUTH_DEFINITION: ConnectorDefinition = {
  id: 'fake-oauth-app',
  version: 1,
  name: 'Fake OAuth app',
  category: 'other',
  description: 'An app used only in tests, signed in to with OAuth 2.',
  status: 'available',
  auth: {
    kind: 'oauth2',
    authorizeUrl: `https://${FAKE_AUTH_HOST}/authorize`,
    tokenUrl: `https://${FAKE_AUTH_HOST}/token`,
    scopes: ['profile.read'],
    clientIdSetting: 'CONNECTOR_FAKE_OAUTH_APP_CLIENT_ID',
    clientSecretSetting: 'CONNECTOR_FAKE_OAUTH_APP_CLIENT_SECRET',
  },
  baseUrl: `https://${FAKE_API_HOST}`,
  tools: [
    {
      id: 'who-am-i',
      name: 'Who am I',
      description: 'The signed-in person.',
      risk: 'read',
      input: { fields: [] },
      output: { fields: [{ key: 'name', label: 'Name', kind: 'text', required: true }] },
      operation: { kind: 'http', method: 'GET', path: '/me' },
    },
  ],
};

export const FAKE_OAUTH_SETTINGS = {
  CONNECTOR_FAKE_OAUTH_APP_CLIENT_ID: FAKE_CLIENT_ID,
  CONNECTOR_FAKE_OAUTH_APP_CLIENT_SECRET: FAKE_CLIENT_SECRET,
};

export interface FakeAuthorisationServer {
  origin: string;
  /** Rewrites requests for the fake app's https hosts to this local server. */
  transport: HttpTransport;
  lookup: AddressLookup;
  /** Plays the person signing in: follows the authorise address, returns the code and state. */
  signIn(authorizeUrl: string): Promise<{ code: string; state: string }>;
  tokenRequests: URLSearchParams[];
  accessTokens: string[];
  close(): Promise<void>;
}

/** A local OAuth 2 authorisation server with PKCE (S256) checks, on a random free port. */
export async function startFakeAuthorisationServer(): Promise<FakeAuthorisationServer> {
  const codes = new Map<string, { challenge?: string; redirectUri: string; clientId: string }>();
  const tokenRequests: URLSearchParams[] = [];
  const accessTokens: string[] = [];
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      if (req.method === 'GET' && url.pathname === '/authorize') {
        const params = url.searchParams;
        if (params.get('response_type') !== 'code' || params.get('client_id') !== FAKE_CLIENT_ID)
          return json(res, 400, { error: 'invalid_request' });
        const code = randomBytes(16).toString('hex');
        codes.set(code, {
          ...(params.get('code_challenge') ? { challenge: params.get('code_challenge')! } : {}),
          redirectUri: params.get('redirect_uri') ?? '',
          clientId: params.get('client_id') ?? '',
        });
        const back = new URL(params.get('redirect_uri')!);
        back.searchParams.set('code', code);
        back.searchParams.set('state', params.get('state') ?? '');
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        const form = new URLSearchParams(body);
        tokenRequests.push(form);
        const issued = codes.get(form.get('code') ?? '');
        if (!issued) return json(res, 400, { error: 'invalid_grant' });
        codes.delete(form.get('code')!);
        const verifier = form.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (
          form.get('grant_type') !== 'authorization_code' ||
          form.get('client_id') !== FAKE_CLIENT_ID ||
          form.get('client_secret') !== FAKE_CLIENT_SECRET ||
          form.get('redirect_uri') !== issued.redirectUri ||
          !issued.challenge ||
          challenge !== issued.challenge
        )
          return json(res, 400, { error: 'invalid_grant' });
        const token = `access-${randomBytes(12).toString('hex')}`;
        accessTokens.push(token);
        return json(res, 200, {
          access_token: token,
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: `refresh-${randomBytes(12).toString('hex')}`,
          scope: 'profile.read',
        });
      }
      if (req.method === 'GET' && url.pathname === '/me') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        if (!accessTokens.includes(token)) return json(res, 401, { error: 'unauthorised' });
        return json(res, 200, { name: 'Fake person' });
      }
      json(res, 404, { error: 'not_found' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  const transport: HttpTransport = async (request) => {
    if (![FAKE_AUTH_HOST, FAKE_API_HOST].includes(request.url.hostname))
      throw new Error(`Unexpected host ${request.url.hostname}`);
    const target = new URL(`${request.url.pathname}${request.url.search}`, origin);
    const response = await fetch(target, {
      method: request.method,
      headers: request.headers,
      ...(request.body !== undefined ? { body: request.body } : {}),
      redirect: 'manual',
      signal: request.signal,
    });
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: await response.text(),
    };
  };

  return {
    origin,
    transport,
    lookup: fixedLookup({
      [FAKE_AUTH_HOST]: FAKE_PUBLIC_ADDRESS,
      [FAKE_API_HOST]: FAKE_PUBLIC_ADDRESS,
    }),
    async signIn(authorizeUrl) {
      const url = new URL(authorizeUrl);
      expect(url.hostname).toBe(FAKE_AUTH_HOST);
      const response = await fetch(new URL(`${url.pathname}${url.search}`, origin), {
        redirect: 'manual',
      });
      expect(response.status).toBe(302);
      const back = new URL(response.headers.get('location')!);
      return { code: back.searchParams.get('code')!, state: back.searchParams.get('state')! };
    },
    tokenRequests,
    accessTokens,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
