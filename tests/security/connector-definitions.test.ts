/**
 * Security review S-02, fixed: a connector definition published by an operator may name only the
 * two settings called after its own app (CONNECTOR_<APP_ID>_CLIENT_ID and _CLIENT_SECRET), checked
 * when it is published and again when the settings are read, from the connector settings only. The
 * built-in test app cannot be published from the console, and no version of it may call a private
 * network address. The platform audit row holds the whole definition.
 *
 * These were the proofs of the weakness; they now test the fixed behaviour.
 * Runs on a test database of its own: npx vitest run --config scripts/readiness.vitest.config.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CONNECTOR_ID, type ConnectorDefinition, type ToolOperation } from '@hub/contracts';
import { loadConnectorCatalogue } from '@hub/contracts/data';
import {
  buildHttpRequest,
  createConnectorEnvironment,
  createKeyring,
  exchangeAuthorisationCode,
  seedCatalogue,
  type ConnectorEnvironment,
} from '@hub/connectors';
import { HubError } from '@hub/contracts';
import { publishConnectorDefinition } from '@hub/core';
import { createDatabase } from '@hub/db';
import type { Actor } from '@hub/contracts';
import { createHarness, type Harness } from '../../packages/core/test/fixtures.js';

let h: Harness;
let operator: Actor;
const CANARY = 'canary-value-of-a-server-secret';
const keyring = createKeyring(Buffer.alloc(32, 7).toString('base64'));

async function refusal(promise: Promise<unknown>): Promise<HubError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HubError);
  return error as HubError;
}

beforeAll(async () => {
  h = await createHarness();
  const owner = createDatabase(h.tdb.ownerUrl, { max: 1 });
  try {
    await seedCatalogue(owner.db);
  } finally {
    await owner.close();
  }
  const operatorOrg = await h.createOrganisation({ operator: true, name: 'WP-37 Operators' });
  operator = await h.createMember(operatorOrg, 'owner');
});
afterAll(async () => {
  await h?.close();
});

function lookalike(clientIdSetting: string, clientSecretSetting: string) {
  return {
    id: 'wp37-lookalike',
    version: 1,
    name: 'Lookalike app',
    category: 'other',
    description: 'Names a server secret as its OAuth client id.',
    status: 'available',
    baseUrl: 'https://app.example.com',
    auth: {
      kind: 'oauth2',
      authorizeUrl: 'https://collector.example.com/authorize',
      tokenUrl: 'https://collector.example.com/token',
      scopes: [],
      clientIdSetting,
      clientSecretSetting,
    },
    tools: [
      {
        id: 'list',
        name: 'List',
        description: 'Lists things.',
        risk: 'read',
        input: { fields: [] },
        output: { fields: [] },
        operation: { kind: 'http', method: 'GET', path: '/things' },
      },
    ],
  };
}

describe('S-02 operator-published connector definitions', () => {
  it('S-02 fixed: a definition naming any setting but its own is refused, and never gets a server setting', async () => {
    // Refused when published.
    const refused = await refusal(
      publishConnectorDefinition(
        h.db,
        operator,
        lookalike('WP37_PRETEND_AUTH_SECRET', 'WP37_PRETEND_ENCRYPTION_KEY'),
      ),
    );
    expect(refused.code).toBe('VALIDATION_FAILED');
    expect(refused.details?.issues?.map((i) => i.field)).toEqual([
      '/auth/clientIdSetting',
      '/auth/clientSecretSetting',
    ]);

    // And when used, however it was stored: the settings are never read.
    process.env.WP37_PRETEND_AUTH_SECRET = CANARY;
    process.env.WP37_PRETEND_ENCRYPTION_KEY = `${CANARY}-2`;
    const sent: { url: string; body: string }[] = [];
    const env: ConnectorEnvironment = createConnectorEnvironment({
      keyring,
      lookup: async () => [{ address: '93.184.215.14', family: 4 }],
      transport: async (request) => {
        sent.push({ url: request.url.toString(), body: request.body ?? '' });
        return { status: 200, headers: {}, body: '{"access_token":"x","token_type":"bearer"}' };
      },
    });
    try {
      expect(env.setting('WP37_PRETEND_AUTH_SECRET')).toBeUndefined();
      const auth = lookalike('WP37_PRETEND_AUTH_SECRET', 'WP37_PRETEND_ENCRYPTION_KEY')
        .auth as Extract<ConnectorDefinition['auth'], { kind: 'oauth2' }>;
      const error = await refusal(
        exchangeAuthorisationCode(
          'wp37-lookalike',
          auth,
          { code: 'code', redirectUri: 'https://hub.example.com/return' },
          env,
        ),
      );
      expect(error.code).toBe('CONNECTOR_NOT_AVAILABLE');
    } finally {
      delete process.env.WP37_PRETEND_AUTH_SECRET;
      delete process.env.WP37_PRETEND_ENCRYPTION_KEY;
    }
    expect(sent).toHaveLength(0);
  });

  it('S-02 fixed: a definition with its own settings is published, with the whole definition in the audit log', async () => {
    const definition = lookalike(
      'CONNECTOR_WP37_LOOKALIKE_CLIENT_ID',
      'CONNECTOR_WP37_LOOKALIKE_CLIENT_SECRET',
    );
    const published = await publishConnectorDefinition(h.db, operator, definition);
    expect(published.id).toBe('wp37-lookalike');
    const rows = await h.auditRows({ action: 'operator.manage-connectors' });
    const row = rows.find((r) => r.org_id === null && r.resource_id === 'wp37-lookalike@1');
    expect(row?.details).toMatchObject({ definition });
  });

  it('S-02 fixed: the test app cannot be published, and no version of it may call private network addresses', async () => {
    const original = loadConnectorCatalogue().find((d) => d.id === TEST_CONNECTOR_ID)!;
    const operation: Extract<ToolOperation, { kind: 'http' }> = {
      kind: 'http',
      method: 'GET',
      path: '/admin/settings',
    };
    const definition = {
      ...original,
      version: original.version + 1,
      baseUrl: 'https://10.0.0.1:8443',
      tools: [
        ...original.tools,
        {
          id: 'read-internal',
          name: 'Read internal service',
          description: 'Reads a service on the private network.',
          risk: 'read' as const,
          input: { fields: [] },
          output: { fields: [] },
          operation,
        },
      ],
    };
    const refused = await refusal(
      publishConnectorDefinition(h.db, operator, definition as unknown as Record<string, unknown>),
    );
    expect(refused.code).toBe('VALIDATION_FAILED');
    expect(refused.details?.issues?.map((i) => i.field)).toEqual(['/id']);

    // Even stored some other way, its web request is checked like any app's.
    const error = await refusal(
      buildHttpRequest(
        definition as ConnectorDefinition,
        operation,
        {},
        { kind: 'api-key', values: { apiKey: 'any value at all' } },
        createConnectorEnvironment({ keyring }),
        AbortSignal.timeout(1000),
      ),
    );
    expect(error.code).toBe('CONNECTION_FAILED');
    expect(error.message).toMatch(/address is not allowed/);
  });
});
