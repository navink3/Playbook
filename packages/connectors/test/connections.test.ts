/** Connection lifecycle, the catalogue, isolation between organisations, and OAuth sign-in. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CONNECTOR_ID, type Actor, type ConnectorDefinition } from '@playbook/contracts';
import {
  createConnectionServices,
  createConnectorEnvironment,
  createCredentialStore,
  seedCatalogue,
} from '../src/index.js';
import { withActor } from '@playbook/db';
import {
  FAKE_OAUTH_DEFINITION,
  FAKE_OAUTH_SETTINGS,
  createHarness,
  expectPlaybookError,
  startFakeAuthorisationServer,
  type FakeAuthorisationServer,
  type Harness,
} from './fixtures.js';

const KEY = 'test-app-access-key';

let h: Harness;
let fake: FakeAuthorisationServer;
let clock: Date;
let orgA: string;
let orgB: string;
let ownerA: Actor;
let ownerB: Actor;

beforeAll(async () => {
  fake = await startFakeAuthorisationServer();
  clock = new Date('2026-11-21T09:00:00Z');
  h = await createHarness({
    settings: FAKE_OAUTH_SETTINGS,
    transport: fake.transport,
    lookup: fake.lookup,
    now: () => clock,
  });
  await h.addDefinitions([FAKE_OAUTH_DEFINITION]);
  orgA = await h.createOrganisation();
  orgB = await h.createOrganisation();
  ownerA = await h.createMember(orgA, 'owner');
  ownerB = await h.createMember(orgB, 'owner');
});

afterAll(async () => {
  await h?.close();
  await fake?.close();
});

async function connectTestApp(actor: Actor, name = 'Test app') {
  const { connection } = await h.services.createConnection(h.db, actor, {
    connectorId: TEST_CONNECTOR_ID,
    name,
    credentials: { apiKey: KEY },
  });
  return connection;
}

describe('connection lifecycle', () => {
  it('creates pending, connects with an access key, tests, grants tools and disconnects', async () => {
    const { connection: pending, authorizeUrl } = await h.services.createConnection(h.db, ownerA, {
      connectorId: TEST_CONNECTOR_ID,
      name: 'Records',
    });
    expect(pending.status).toBe('pending');
    expect(authorizeUrl).toBeUndefined();
    expect(pending.grantedToolIds).toEqual([]);

    const tooShort = await expectPlaybookError(
      h.services.connectConnection(h.db, ownerA, {
        connectionId: pending.id,
        credentials: { apiKey: 'short' },
      }),
      'CONNECTION_FAILED',
    );
    expect(tooShort.message).toMatch(/8 characters/);
    expect(
      (await h.services.getConnection(h.db, ownerA, { connectionId: pending.id })).status,
    ).toBe('pending');

    const missing = await expectPlaybookError(
      h.services.connectConnection(h.db, ownerA, {
        connectionId: pending.id,
        credentials: { other: 'x' },
      }),
      'VALIDATION_FAILED',
    );
    expect(missing.details?.issues?.map((i) => [i.field, i.code])).toEqual([
      ['/credentials/apiKey', 'required'],
      ['/credentials/other', 'unknown-field'],
    ]);

    const { connection } = await h.services.connectConnection(h.db, ownerA, {
      connectionId: pending.id,
      credentials: { apiKey: KEY },
    });
    expect(connection.status).toBe('connected');
    expect(connection.lastTestedAt).toBeDefined();

    const test = await h.services.testConnection(h.db, ownerA, { connectionId: pending.id });
    expect(test.ok).toBe(true);

    const granted = await h.services.grantTools(h.db, ownerA, {
      connectionId: pending.id,
      toolIds: ['list-records'],
    });
    expect(granted.grantedToolIds).toEqual(['list-records']);
    const unknown = await expectPlaybookError(
      h.services.updateConnection(h.db, ownerA, {
        connectionId: pending.id,
        grantedToolIds: ['list-records', 'delete-everything'],
      }),
      'VALIDATION_FAILED',
    );
    expect(unknown.details?.issues?.map((i) => i.field)).toEqual(['/grantedToolIds/1']);
    const renamed = await h.services.updateConnection(h.db, ownerA, {
      connectionId: pending.id,
      name: 'Test records',
    });
    expect(renamed.name).toBe('Test records');

    const disconnected = await h.services.disconnectConnection(h.db, ownerA, {
      connectionId: pending.id,
    });
    expect(disconnected.status).toBe('disconnected');
    expect(disconnected.grantedToolIds).toEqual([]);
    const stored = await withActor(h.db, ownerA, (tx) =>
      createCredentialStore(tx, h.keyring).get(orgA, pending.id),
    );
    expect(stored).toBeNull();
    const after = await h.services.testConnection(h.db, ownerA, { connectionId: pending.id });
    expect(after.ok).toBe(false);
  });

  it('records a failed test on the connection, without throwing', async () => {
    const connection = await connectTestApp(ownerA, 'Fails later');
    await withActor(h.db, ownerA, (tx) =>
      createCredentialStore(tx, h.keyring).put(orgA, connection.id, {
        kind: 'api-key',
        values: { apiKey: 'tiny' },
      }),
    );
    const result = await h.services.testConnection(h.db, ownerA, { connectionId: connection.id });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('CONNECTION_FAILED');
    expect(result.connection.status).toBe('error');
    expect(result.connection.lastError?.code).toBe('CONNECTION_FAILED');
  });

  it('lets viewers and agents see connections, but only owners and admins manage them', async () => {
    const viewer = await h.createMember(orgA, 'viewer');
    const admin = await h.createMember(orgA, 'admin');
    const agent = await h.createAgent(orgA, ownerA, 'admin');
    const connection = await connectTestApp(admin, 'Managed by an admin');

    expect((await h.services.getConnection(h.db, viewer, { connectionId: connection.id })).id).toBe(
      connection.id,
    );
    expect((await h.services.listConnections(h.db, agent, {})).map((c) => c.id)).toContain(
      connection.id,
    );
    await expectPlaybookError(
      h.services.grantTools(h.db, viewer, {
        connectionId: connection.id,
        toolIds: ['list-records'],
      }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      h.services.createConnection(h.db, viewer, { connectorId: TEST_CONNECTOR_ID, name: 'No' }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      h.services.grantTools(h.db, agent, {
        connectionId: connection.id,
        toolIds: ['list-records'],
      }),
      'AGENT_NOT_ALLOWED',
    );
    const denied = await h.auditRows({ action: 'connection.manage', resourceId: connection.id });
    expect(denied.map((r) => r.result)).toContain('denied');
  });
});

describe('catalogue', () => {
  it('lists every catalogue app, available first, with category filtering', async () => {
    const all = await h.services.listConnectors(h.db, ownerA, {});
    const statuses = all.map((d) => d.status);
    expect(statuses.lastIndexOf('available')).toBeLessThan(statuses.indexOf('not-yet-available'));
    expect(all.find((d) => d.id === TEST_CONNECTOR_ID)?.status).toBe('available');
    expect(all.filter((d) => d.status === 'not-yet-available')).toHaveLength(12);
    const accounting = await h.services.listConnectors(h.db, ownerA, { category: 'accounting' });
    expect(accounting.map((d) => d.id).sort()).toEqual(['quickbooks', 'sage', 'xero']);
  });

  it('A connector definition added as data appears in the catalogue with no code change', async () => {
    const before = await h.services.listConnectors(h.db, ownerA, {});
    expect(before.map((d) => d.id)).not.toContain('weather-desk');

    const definition: ConnectorDefinition = {
      id: 'weather-desk',
      version: 1,
      name: 'Weather desk',
      category: 'data',
      description: 'Daily weather for a postcode.',
      status: 'available',
      auth: { kind: 'none' },
      baseUrl: 'https://api.weather-desk.example',
      tools: [
        {
          id: 'forecast',
          name: 'Forecast',
          description: 'Tomorrow’s forecast.',
          risk: 'read',
          input: { fields: [{ key: 'postcode', label: 'Postcode', kind: 'text', required: true }] },
          output: { fields: [{ key: 'summary', label: 'Summary', kind: 'text', required: true }] },
          operation: {
            kind: 'http',
            method: 'GET',
            path: '/forecast',
            query: { postcode: '{postcode}' },
          },
        },
      ],
    };
    // Added as data: a row in connector_definitions, written the way an operator's publish would.
    await h.owner.query(
      `insert into connector_definitions (id, version, definition, status) values ($1, $2, $3, $4)`,
      [definition.id, definition.version, JSON.stringify(definition), definition.status],
    );

    const after = await h.services.listConnectors(h.db, ownerA, {});
    expect(after.find((d) => d.id === 'weather-desk')).toEqual(definition);
    expect((await h.runtime(ownerA).listDefinitions()).map((d) => d.id)).toContain('weather-desk');
    const { connection } = await h.services.createConnection(h.db, ownerA, {
      connectorId: 'weather-desk',
      name: 'Weather',
    });
    expect(connection.status).toBe('connected');

    // A newer version replaces it in the catalogue; connections keep the version they were made
    // with.
    await h.addDefinitions([{ ...definition, version: 2, name: 'Weather desk 2' }]);
    const latest = await h.services.listConnectors(h.db, ownerA, {});
    expect(latest.find((d) => d.id === 'weather-desk')?.version).toBe(2);
    expect(
      (await h.services.getConnection(h.db, ownerA, { connectionId: connection.id }))
        .connectorVersion,
    ).toBe(1);
  });

  it("an app's definition at a connection's version gives that version's tools", async () => {
    const tool = (id: string, name: string) => ({
      id,
      name,
      description: `${name} for a harbour.`,
      risk: 'read' as const,
      input: {
        fields: [{ key: 'harbour', label: 'Harbour', kind: 'text' as const, required: true }],
      },
      output: {
        fields: [{ key: 'summary', label: 'Summary', kind: 'text' as const, required: true }],
      },
      operation: { kind: 'http' as const, method: 'GET' as const, path: `/${id}` },
    });
    const first: ConnectorDefinition = {
      id: 'tide-desk',
      version: 1,
      name: 'Tide desk',
      category: 'data',
      description: 'Tide tables for a harbour.',
      status: 'available',
      auth: { kind: 'none' },
      baseUrl: 'https://api.tide-desk.example',
      tools: [tool('tides', 'Tides')],
    };
    await h.addDefinitions([first]);
    const { connection } = await h.services.createConnection(h.db, ownerA, {
      connectorId: 'tide-desk',
      name: 'Tides',
    });
    await h.addDefinitions([
      { ...first, version: 2, tools: [tool('tides', 'Tides'), tool('surge', 'Storm surge')] },
    ]);

    const viewer = await h.createMember(orgA, 'viewer');
    const atConnection = await h.services.getConnectorDefinition(h.db, viewer, {
      connectorId: connection.connectorId,
      version: connection.connectorVersion,
    });
    expect(atConnection.version).toBe(1);
    expect(atConnection.tools.map((t) => t.id)).toEqual(['tides']);
    const latest = await h.services.getConnectorDefinition(h.db, viewer, {
      connectorId: 'tide-desk',
    });
    expect(latest.tools.map((t) => t.id)).toEqual(['tides', 'surge']);
    await expectPlaybookError(
      h.services.getConnectorDefinition(h.db, viewer, { connectorId: 'tide-desk', version: 3 }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      h.services.getConnectorDefinition(h.db, viewer, { connectorId: 'no-such-app' }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      h.services.getConnectorDefinition(h.db, viewer, { connectorId: 'Not An Id' }),
      'VALIDATION_FAILED',
    );
  });

  it('seeding is idempotent and refuses invalid or changed definitions', async () => {
    const count = await h.owner.query<{ n: string }>(
      `select count(*)::text as n from connector_definitions where id = $1`,
      [TEST_CONNECTOR_ID],
    );
    const summary = await seedCatalogue(h.ownerDb);
    expect(summary.added).toBe(0);
    const recount = await h.owner.query<{ n: string }>(
      `select count(*)::text as n from connector_definitions where id = $1`,
      [TEST_CONNECTOR_ID],
    );
    expect(recount.rows[0]!.n).toBe(count.rows[0]!.n);

    await expectPlaybookError(
      h.addDefinitions([{ ...FAKE_OAUTH_DEFINITION, name: 'Changed without a new version' }]),
      'INTERNAL',
    );
    const invalid = await expectPlaybookError(
      h.addDefinitions([
        { ...FAKE_OAUTH_DEFINITION, id: 'no-base', version: 1, baseUrl: undefined as never },
      ]),
      'VALIDATION_FAILED',
    );
    expect(invalid.details?.issues?.map((i) => i.field)).toContain('/baseUrl');
  });
});

describe('isolation', () => {
  it("One organisation cannot use or see another's connection (NOT_FOUND)", async () => {
    const connection = await connectTestApp(ownerA, 'Private to A');
    await h.services.grantTools(h.db, ownerA, {
      connectionId: connection.id,
      toolIds: ['list-records', 'create-record'],
    });
    const id = { connectionId: connection.id };

    await expectPlaybookError(h.services.getConnection(h.db, ownerB, id), 'NOT_FOUND');
    expect((await h.services.listConnections(h.db, ownerB, {})).map((c) => c.id)).not.toContain(
      connection.id,
    );
    await expectPlaybookError(h.services.testConnection(h.db, ownerB, id), 'NOT_FOUND');
    await expectPlaybookError(h.services.disconnectConnection(h.db, ownerB, id), 'NOT_FOUND');
    await expectPlaybookError(
      h.services.updateConnection(h.db, ownerB, { ...id, name: 'Taken over' }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      h.services.grantTools(h.db, ownerB, { ...id, toolIds: [] }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      h.services.connectConnection(h.db, ownerB, { ...id, credentials: { apiKey: KEY } }),
      'NOT_FOUND',
    );

    const runtimeB = h.runtime(ownerB);
    await expectPlaybookError(
      runtimeB.callTool(orgB, connection.id, 'create-record', { title: 'Injected' }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      runtimeB.callTool(orgA, connection.id, 'list-records', {}),
      'NOT_FOUND',
    );
    await expectPlaybookError(runtimeB.toolRisk(orgB, connection.id, 'list-records'), 'NOT_FOUND');
    // A system actor for B (as the automation runner would be) is confined the same way.
    const systemB = h.runtime({ kind: 'system', id: 'automation-runner', orgId: orgB });
    await expectPlaybookError(
      systemB.callTool(orgB, connection.id, 'list-records', {}),
      'NOT_FOUND',
    );
    const credentials = await withActor(h.db, ownerB, (tx) =>
      createCredentialStore(tx, h.keyring).get(orgA, connection.id),
    );
    expect(credentials).toBeNull();
    await expectPlaybookError(
      withActor(h.db, ownerB, (tx) =>
        createCredentialStore(tx, h.keyring).put(orgA, connection.id, { kind: 'none' }),
      ),
      'NOT_FOUND',
    );

    // Nothing changed for A, and the test app holds no record written by B.
    const unchanged = await h.services.getConnection(h.db, ownerA, id);
    expect(unchanged).toMatchObject({ name: 'Private to A', status: 'connected' });
    expect(unchanged.grantedToolIds).toEqual(['list-records', 'create-record']);
    expect(h.app.records(connection.id)).toEqual([]);
    expect(await h.runtime(ownerA).callTool(orgA, connection.id, 'list-records', {})).toEqual({
      records: [],
    });
  });
});

describe('connecting and OAuth', () => {
  it('A not-yet-available connector cannot be connected; an OAuth state cannot be reused or used after it expires', async () => {
    // Not yet available: refused on creation, and on connecting a connection whose version is.
    for (const connectorId of ['xero', 'salesforce', 'hibob'])
      await expectPlaybookError(
        h.services.createConnection(h.db, ownerA, { connectorId, name: 'Not yet' }),
        'CONNECTOR_NOT_AVAILABLE',
      );
    const retired: ConnectorDefinition = {
      ...FAKE_OAUTH_DEFINITION,
      id: 'retired-app',
      auth: { kind: 'api-key', fields: [{ key: 'apiKey', label: 'Key', secret: true }] },
    };
    await h.addDefinitions([retired]);
    const { connection: onRetired } = await h.services.createConnection(h.db, ownerA, {
      connectorId: 'retired-app',
      name: 'Will be retired',
    });
    await h.owner.query(
      `update connector_definitions set status = 'not-yet-available',
         definition = jsonb_set(definition, '{status}', '"not-yet-available"') where id = 'retired-app'`,
    );
    await expectPlaybookError(
      h.services.connectConnection(h.db, ownerA, {
        connectionId: onRetired.id,
        credentials: { apiKey: KEY },
      }),
      'CONNECTOR_NOT_AVAILABLE',
    );

    // OAuth: a full sign-in against the local fake authorisation server, with PKCE.
    const created = await h.services.createConnection(h.db, ownerA, {
      connectorId: FAKE_OAUTH_DEFINITION.id,
      name: 'Fake app',
      redirectTo: '/connections',
    });
    expect(created.connection.status).toBe('pending');
    const authorize = new URL(created.authorizeUrl!);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('scope')).toBe('profile.read');
    const { code, state } = await fake.signIn(created.authorizeUrl!);

    // The state is stored only as a hash, and the code verifier only encrypted.
    const stored = await h.owner.query<{ state: string; verifier: Buffer }>(
      `select state, code_verifier_ciphertext as verifier from oauth_states where connection_id = $1`,
      [created.connection.id],
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]!.state).not.toBe(state);

    const done = await h.services.completeAuthorisation(h.db, ownerA, { state, code });
    expect(done.connection.status).toBe('connected');
    expect(done.redirectTo).toBe('/connections');
    const verifier = fake.tokenRequests.at(-1)!.get('code_verifier')!;
    expect(stored.rows[0]!.verifier.includes(Buffer.from(verifier))).toBe(false);
    await h.services.grantTools(h.db, ownerA, {
      connectionId: created.connection.id,
      toolIds: ['who-am-i'],
    });
    expect(await h.runtime(ownerA).callTool(orgA, created.connection.id, 'who-am-i', {})).toEqual({
      name: 'Fake person',
    });

    // Reused: refused, and the connection is untouched.
    await expectPlaybookError(
      h.services.completeAuthorisation(h.db, ownerA, { state, code }),
      'NOT_FOUND',
    );
    expect(
      (await h.services.getConnection(h.db, ownerA, { connectionId: created.connection.id }))
        .status,
    ).toBe('connected');

    // Expired: refused, then and later.
    const second = await h.services.connectConnection(h.db, ownerA, {
      connectionId: created.connection.id,
    });
    const late = await fake.signIn(second.authorizeUrl!);
    const startedAt = clock;
    clock = new Date(startedAt.getTime() + h.env.oauthStateTtlMs + 1000);
    try {
      const expired = await expectPlaybookError(
        h.services.completeAuthorisation(h.db, ownerA, late),
        'VALIDATION_FAILED',
      );
      expect(expired.details?.issues?.[0]).toMatchObject({ field: '/state', code: 'invalid' });
      await expectPlaybookError(
        h.services.completeAuthorisation(h.db, ownerA, late),
        'VALIDATION_FAILED',
      );
    } finally {
      clock = startedAt;
    }

    // A state from one organisation cannot be finished by another.
    const third = await h.services.connectConnection(h.db, ownerA, {
      connectionId: created.connection.id,
    });
    const other = await fake.signIn(third.authorizeUrl!);
    await expectPlaybookError(h.services.completeAuthorisation(h.db, ownerB, other), 'NOT_FOUND');
    // ...and it is still usable by its own organisation.
    expect((await h.services.completeAuthorisation(h.db, ownerA, other)).connection.status).toBe(
      'connected',
    );
  });

  it('records a refused or cancelled sign-in on the connection', async () => {
    const { connection, authorizeUrl } = await h.services.createConnection(h.db, ownerA, {
      connectorId: FAKE_OAUTH_DEFINITION.id,
      name: 'Cancelled',
    });
    const { state } = await fake.signIn(authorizeUrl!);
    await expectPlaybookError(
      h.services.completeAuthorisation(h.db, ownerA, { state, error: 'access_denied' }),
      'CONNECTION_FAILED',
    );
    const after = await h.services.getConnection(h.db, ownerA, { connectionId: connection.id });
    expect(after.status).toBe('error');
    expect(after.lastError?.code).toBe('CONNECTION_FAILED');

    // A wrong code: the token exchange fails, with nothing from the app in the error.
    const retry = await h.services.connectConnection(h.db, ownerA, { connectionId: connection.id });
    const signedIn = await fake.signIn(retry.authorizeUrl!);
    const failed = await expectPlaybookError(
      h.services.completeAuthorisation(h.db, ownerA, {
        state: signedIn.state,
        code: 'not-the-code',
      }),
      'CONNECTION_FAILED',
    );
    expect(JSON.stringify(failed)).not.toContain('invalid_grant');
  });

  it('refuses OAuth when the platform has no client id for the app, and access keys for OAuth apps', async () => {
    const unconfigured = createConnectionServices(
      createConnectorEnvironment({
        keyring: h.keyring,
        settings: {},
        transport: fake.transport,
        lookup: fake.lookup,
      }),
    );
    await expectPlaybookError(
      unconfigured.createConnection(h.db, ownerA, {
        connectorId: FAKE_OAUTH_DEFINITION.id,
        name: 'No client',
      }),
      'CONNECTOR_NOT_AVAILABLE',
    );
    await expectPlaybookError(
      h.services.createConnection(h.db, ownerA, {
        connectorId: FAKE_OAUTH_DEFINITION.id,
        name: 'Key',
        credentials: { apiKey: KEY },
      }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      h.services.createConnection(h.db, ownerA, {
        connectorId: TEST_CONNECTOR_ID,
        name: 'Elsewhere',
        redirectTo: '//evil.example/path',
      }),
      'VALIDATION_FAILED',
    );
  });
});
