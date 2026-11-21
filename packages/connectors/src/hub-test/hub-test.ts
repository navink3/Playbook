/**
 * The built-in test app (C6, TEST_CONNECTOR_ID): an in-memory app with one read tool and one
 * write tool, signed in to with an access key, so the whole connector path can be exercised with
 * no outside service. It stores records per connection and touches nothing outside the Hub.
 */
import { randomUUID } from 'node:crypto';
import {
  HubError,
  type BuiltinToolHandler,
  type Credentials,
  type QuantityValue,
} from '@hub/contracts';

export interface HubTestRecord {
  id: string;
  title: string;
  amount?: QuantityValue;
}

export interface HubTestApp {
  /** The builtin handlers: hub-test.list-records and hub-test.create-record. */
  handlers: BuiltinToolHandler[];
  /** A copy of the records stored for a connection. */
  records(connectionId: string): HubTestRecord[];
  /** Adds records directly, as the app itself would hold them, for tests and demonstrations. */
  seed(connectionId: string, records: readonly object[]): void;
  /** Forgets every record. */
  reset(): void;
}

/** Shortest access key the test app accepts. */
export const HUB_TEST_MIN_KEY_LENGTH = 8;

function checkKey(credentials: Credentials): void {
  const key = credentials.kind === 'api-key' ? credentials.values.apiKey : undefined;
  if (!key || key.length < HUB_TEST_MIN_KEY_LENGTH)
    throw new HubError('CONNECTION_FAILED', {
      message: `The test app did not accept the access key. Use any value of ${HUB_TEST_MIN_KEY_LENGTH} characters or more.`,
    });
}

/** A new, empty test app with its own in-memory store. */
export function createHubTestApp(): HubTestApp {
  const store = new Map<string, HubTestRecord[]>();
  const recordsOf = (connectionId: string) => {
    let list = store.get(connectionId);
    if (!list) {
      list = [];
      store.set(connectionId, list);
    }
    return list;
  };

  const test: BuiltinToolHandler['test'] = async (ctx) => checkKey(ctx.credentials);

  const listRecords: BuiltinToolHandler = {
    handler: 'hub-test.list-records',
    async call(input, ctx) {
      checkKey(ctx.credentials);
      const limit = typeof input.limit === 'number' ? input.limit : 100;
      return { records: structuredClone(recordsOf(ctx.connection.id).slice(0, limit)) };
    },
    test,
  };

  const createRecord: BuiltinToolHandler = {
    handler: 'hub-test.create-record',
    async call(input, ctx) {
      checkKey(ctx.credentials);
      const record: HubTestRecord = { id: randomUUID(), title: String(input.title) };
      if (input.amount) record.amount = structuredClone(input.amount as QuantityValue);
      recordsOf(ctx.connection.id).push(record);
      return { id: record.id };
    },
    test,
  };

  return {
    handlers: [listRecords, createRecord],
    records: (connectionId) => structuredClone(store.get(connectionId) ?? []),
    seed: (connectionId, records) =>
      recordsOf(connectionId).push(...(structuredClone(records) as HubTestRecord[])),
    reset: () => store.clear(),
  };
}

/** The test app the default connector environment uses. */
export const hubTestApp: HubTestApp = createHubTestApp();
