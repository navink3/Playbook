/**
 * Review after Wave 3, finding 8: connecting with an access key and testing a connection ask the
 * app while holding no database connection. The services here get one database connection only,
 * and the app reads the database while it is being asked: if a transaction were still open, the
 * read would wait for ever. Each test failed (timed out) before the fix.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HubError,
  type Actor,
  type BuiltinToolHandler,
  type ConnectorDefinition,
} from '@hub/contracts';
import { createDatabase, withActor, type Database } from '@hub/db';
import { createConnectionServices } from '../src/index.js';
import { createHarness, expectHubError, type Harness } from './fixtures.js';

const GOOD_KEY = 'a slow app key that works';

let h: Harness;
let single: { db: Database; close(): Promise<void> };
let owner: Actor;
/** Set by the slow app while it is being asked: whether the database answered meanwhile. */
let answeredDuringCall: boolean[] = [];

/** An app that, while checking a key, needs the database itself (as any other request would). */
const slowHandlers: BuiltinToolHandler[] = [
  {
    handler: 'slow-app.ping',
    async call() {
      return {};
    },
    async test(ctx) {
      const read = withActor(single.db, owner, async (tx) => {
        await tx.execute('select 1');
        return true;
      });
      const answered = await Promise.race([
        read,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
      ]);
      answeredDuringCall.push(answered);
      if (ctx.credentials.kind !== 'api-key' || ctx.credentials.values.apiKey !== GOOD_KEY)
        throw new HubError('CONNECTION_FAILED', { message: 'The app refused this key.' });
    },
  },
];

const SLOW_DEFINITION: ConnectorDefinition = {
  id: 'slow-app',
  version: 1,
  name: 'Slow app',
  category: 'other',
  description: 'An app that takes its time, used to prove no transaction is held meanwhile.',
  status: 'available',
  auth: { kind: 'api-key', fields: [{ key: 'apiKey', label: 'Key', secret: true }] },
  tools: [
    {
      id: 'ping',
      name: 'Ping',
      description: 'Answers.',
      risk: 'read',
      input: { fields: [] },
      output: { fields: [] },
      operation: { kind: 'builtin', handler: 'slow-app.ping' },
    },
  ],
};

beforeAll(async () => {
  h = await createHarness({ handlers: slowHandlers });
  await h.addDefinitions([SLOW_DEFINITION]);
  const orgId = await h.createOrganisation();
  owner = await h.createMember(orgId, 'owner');
  single = createDatabase(h.tdb.appUrl, { max: 1 });
});
afterAll(async () => {
  await single?.close();
  await h?.close();
});

describe('review finding 8: the app is asked outside any transaction', () => {
  it('creates, connects and tests with a single database connection', async () => {
    const services = createConnectionServices(h.env);
    answeredDuringCall = [];

    // Creating with a refused key creates nothing.
    await expectHubError(
      services.createConnection(single.db, owner, {
        connectorId: 'slow-app',
        name: 'Refused',
        credentials: { apiKey: 'wrong' },
      }),
      'CONNECTION_FAILED',
    );
    const afterRefusal = await services.listConnections(single.db, owner, {});
    expect(afterRefusal.filter((c) => c.name === 'Refused')).toEqual([]);

    // Creating with a good key connects.
    const { connection } = await services.createConnection(single.db, owner, {
      connectorId: 'slow-app',
      name: 'Slow',
      credentials: { apiKey: GOOD_KEY },
    });
    expect(connection.status).toBe('connected');

    // Reconnecting with a refused key leaves it as it was.
    await expectHubError(
      services.connectConnection(single.db, owner, {
        connectionId: connection.id,
        credentials: { apiKey: 'wrong' },
      }),
      'CONNECTION_FAILED',
    );
    expect(
      (await services.getConnection(single.db, owner, { connectionId: connection.id })).status,
    ).toBe('connected');

    // Testing records the result.
    const tested = await services.testConnection(single.db, owner, { connectionId: connection.id });
    expect(tested.ok).toBe(true);

    expect(answeredDuringCall).toEqual([true, true, true, true]);
  });
});
