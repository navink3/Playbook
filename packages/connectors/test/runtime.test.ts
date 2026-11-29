/** The connector runtime: grants, input and output validation, test mode, imports and http tools. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  TEST_CONNECTOR_ID,
  type Actor,
  type BuiltinToolHandler,
  type Connection,
  type ConnectorDefinition,
} from '@playbook/contracts';
import {
  TOOL_CALL_AUDIT_ACTION,
  isSimulatedToolCall,
  type HttpRequest,
  type HttpTransport,
} from '../src/index.js';
import { createHarness, expectPlaybookError, fixedLookup, type Harness } from './fixtures.js';

const KEY = 'runtime-access-key';

/** Every request the fake transport was asked to send, and the reply it gives. */
const sent: HttpRequest[] = [];
let reply: { status: number; body: string } = { status: 200, body: '{}' };
const transport: HttpTransport = async (request) => {
  sent.push(request);
  return { status: reply.status, headers: {}, body: reply.body };
};

let calls = 0;
const countingHandler: BuiltinToolHandler = {
  handler: 'facts-app.list-facts',
  async call() {
    calls += 1;
    return factsReply;
  },
};
let factsReply: unknown = { facts: [] };

const FACTS_DEFINITION: ConnectorDefinition = {
  id: 'facts-app',
  version: 1,
  name: 'Facts app',
  category: 'data',
  description: 'Returns facts about the company, imported as Company Brain facts.',
  status: 'available',
  auth: { kind: 'none' },
  tools: [
    {
      id: 'list-facts',
      name: 'List facts',
      description: 'Facts to import.',
      risk: 'read',
      imports: 'hub.company.fact',
      input: { fields: [] },
      output: {
        fields: [
          {
            key: 'facts',
            label: 'Facts',
            kind: 'group',
            many: true,
            fields: [
              { key: 'name', label: 'Subject', kind: 'text', required: true },
              { key: 'statement', label: 'Fact', kind: 'richText' },
              { key: 'quantity', label: 'Amount', kind: 'quantity' },
            ],
          },
        ],
      },
      operation: { kind: 'builtin', handler: 'facts-app.list-facts' },
    },
  ],
};

const WEB_DEFINITION: ConnectorDefinition = {
  id: 'ledger-web',
  version: 1,
  name: 'Ledger on the web',
  category: 'accounting',
  description: 'A web app reached through declared requests.',
  status: 'available',
  auth: {
    kind: 'api-key',
    fields: [{ key: 'token', label: 'Token', secret: true }],
    header: { name: 'Authorization', field: 'token', prefix: 'Token ' },
  },
  baseUrl: 'https://api.ledger-web.example/v2',
  tools: [
    {
      id: 'get-invoice',
      name: 'Get invoice',
      description: 'One invoice.',
      risk: 'read',
      input: {
        fields: [
          { key: 'invoiceId', label: 'Invoice', kind: 'text', required: true },
          { key: 'currency', label: 'Currency', kind: 'text' },
        ],
      },
      output: {
        fields: [
          { key: 'number', label: 'Number', kind: 'text', required: true },
          { key: 'total', label: 'Total', kind: 'quantity', dimension: 'currency', required: true },
        ],
      },
      operation: {
        kind: 'http',
        method: 'GET',
        path: '/invoices/{invoiceId}',
        query: { currency: '{currency}', expand: 'lines' },
        resultPath: 'data.invoice',
      },
    },
    {
      id: 'send-reminder',
      name: 'Send reminder',
      description: 'Emails the customer a payment reminder.',
      risk: 'consequential',
      input: { fields: [{ key: 'invoiceId', label: 'Invoice', kind: 'text', required: true }] },
      output: { fields: [] },
      operation: {
        kind: 'http',
        method: 'POST',
        path: '/invoices/{invoiceId}/reminders',
        body: { channel: 'email', invoice: '{invoiceId}' },
      },
    },
  ],
};

/** The same web app with addresses that are not public, to prove the runtime refuses them. */
function webAt(id: string, baseUrl: string): ConnectorDefinition {
  return { ...WEB_DEFINITION, id, baseUrl };
}

let h: Harness;
let orgId: string;
let owner: Actor;

beforeAll(async () => {
  h = await createHarness({
    handlers: [countingHandler],
    transport,
    lookup: fixedLookup({
      'api.ledger-web.example': '93.184.215.14',
      'rebinds.ledger-web.example': '10.1.2.3',
      'metadata.ledger-web.example': '169.254.169.254',
      'mapped.ledger-web.example': '::ffff:127.0.0.1',
      'local.hub-test.example': '127.0.0.1',
    }),
  });
  await h.addDefinitions([
    FACTS_DEFINITION,
    WEB_DEFINITION,
    webAt('ledger-private-ip', 'https://192.168.1.20'),
    webAt('ledger-loopback', 'https://127.0.0.1:8443'),
    webAt('ledger-rebinds', 'https://rebinds.ledger-web.example'),
    webAt('ledger-metadata', 'https://metadata.ledger-web.example'),
    webAt('ledger-mapped', 'https://mapped.ledger-web.example'),
    webAt('ledger-ipv6', 'https://[fe80::1]'),
    webAt('ledger-localhost', 'https://localhost'),
  ]);
  orgId = await h.createOrganisation();
  owner = await h.createMember(orgId, 'owner');
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  sent.length = 0;
  reply = { status: 200, body: '{}' };
});

async function connect(
  connectorId: string,
  toolIds: string[],
  credentials?: Record<string, string>,
) {
  const { connection } = await h.services.createConnection(h.db, owner, {
    connectorId,
    name: connectorId,
    ...(credentials ? { credentials } : {}),
  });
  if (toolIds.length > 0)
    return h.services.grantTools(h.db, owner, { connectionId: connection.id, toolIds });
  return connection;
}

const connectTestApp = (toolIds: string[]) => connect(TEST_CONNECTOR_ID, toolIds, { apiKey: KEY });

describe('builtin tools', () => {
  it('A tool call with invalid input is rejected before it reaches the connector', async () => {
    const connection = await connectTestApp(['create-record', 'list-records']);
    const runtime = h.runtime(owner);

    const error = await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'create-record', {
        title: 42,
        amount: { value: 120, unit: 'parsecs' },
        colour: 'red',
      }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues?.map((i) => [i.field, i.code])).toEqual(
      expect.arrayContaining([
        ['/title', 'wrong-type'],
        ['/amount/unit', 'unknown-unit'],
        ['/colour', 'unknown-field'],
      ]),
    );
    await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'create-record', {}),
      'VALIDATION_FAILED',
    );
    const range = await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'list-records', { limit: 0 }),
      'VALIDATION_FAILED',
    );
    expect(range.details?.issues?.[0]).toMatchObject({ field: '/limit', code: 'out-of-range' });

    // Nothing reached the app: no record was written.
    expect(h.app.records(connection.id)).toEqual([]);
    // And an http tool with invalid input sends no request.
    const web = await connect('ledger-web', ['get-invoice'], { token: 'web-token' });
    await expectPlaybookError(
      runtime.callTool(orgId, web.id, 'get-invoice', { invoiceId: '' }),
      'VALIDATION_FAILED',
    );
    expect(sent).toHaveLength(0);
    const failures = await h.auditRows({
      action: TOOL_CALL_AUDIT_ACTION,
      resourceId: connection.id,
    });
    expect(
      failures.every((r) => r.result === 'failed' && r.details.code === 'VALIDATION_FAILED'),
    ).toBe(true);

    // Valid input goes through.
    const created = await runtime.callTool(orgId, connection.id, 'create-record', {
      title: 'Rent',
      amount: { value: 1200, unit: 'GBP' },
    });
    expect(created).toEqual({ id: expect.any(String) });
    expect(h.app.records(connection.id)).toHaveLength(1);
  });

  it('Invalid incoming data is rejected with the standard error', async () => {
    const connection = await connectTestApp(['list-records']);
    const runtime = h.runtime(owner);
    h.app.seed(connection.id, [
      { id: 'r1', title: 'Rent', amount: { value: 1200, unit: 'GBP' } },
      { id: 'r2', amount: { value: 'lots', unit: 'parsecs' } },
    ]);

    const error = await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'list-records', {}),
      'VALIDATION_FAILED',
    );
    const shape = error.toJSON();
    expect(shape.code).toBe('VALIDATION_FAILED');
    expect(shape.message).toBe(ERROR_CODES.VALIDATION_FAILED.message);
    expect(shape.details?.issues?.map((i) => [i.field, i.code])).toEqual(
      expect.arrayContaining([
        ['/records/1/title', 'required'],
        ['/records/1/amount/value', 'wrong-type'],
        ['/records/1/amount/unit', 'unknown-unit'],
      ]),
    );
    for (const issue of shape.details!.issues!)
      expect(issue.message).toMatch(/^Records \(item 2\)/);

    // Tools that import: output valid for the tool but not for the type it imports is refused too,
    // and nothing is handed on to be stored.
    const facts = await connect('facts-app', ['list-facts']);
    factsReply = {
      facts: [{ name: 'Head office' }, { name: 'Staff', statement: 'About 40 people.' }],
    };
    const before = calls;
    const importError = await expectPlaybookError(
      runtime.callToolDetailed(orgId, facts.id, 'list-facts', {}),
      'VALIDATION_FAILED',
    );
    expect(calls).toBe(before + 1);
    expect(importError.details?.issues?.map((i) => [i.field, i.code])).toEqual([
      ['/facts/0/statement', 'required'],
    ]);
    const audit = await h.auditRows({ action: TOOL_CALL_AUDIT_ACTION, resourceId: facts.id });
    expect(audit.at(-1)).toMatchObject({
      result: 'failed',
      details: { code: 'VALIDATION_FAILED' },
    });

    // Valid data is returned with its entries, ready to store.
    factsReply = { facts: [{ name: 'Staff', statement: 'About 40 people.' }] };
    const ok = await runtime.callToolDetailed(orgId, facts.id, 'list-facts', {});
    expect(ok.imported).toEqual({
      typeRef: { id: 'hub.company.fact', version: 1 },
      entries: [{ name: 'Staff', statement: 'About 40 people.' }],
    });
  });

  it('A tool not granted is refused with TOOL_NOT_PERMITTED; a test-mode call makes no write', async () => {
    const connection = await connectTestApp([]);
    const runtime = h.runtime(owner);
    await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'create-record', { title: 'Not allowed' }),
      'TOOL_NOT_PERMITTED',
    );
    await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'list-records', {}),
      'TOOL_NOT_PERMITTED',
    );
    expect(h.app.records(connection.id)).toEqual([]);
    const denied = await h.auditRows({ action: TOOL_CALL_AUDIT_ACTION, resourceId: connection.id });
    expect(denied.map((r) => [r.result, r.details.code])).toEqual([
      ['denied', 'TOOL_NOT_PERMITTED'],
      ['denied', 'TOOL_NOT_PERMITTED'],
    ]);

    await h.services.grantTools(h.db, owner, {
      connectionId: connection.id,
      toolIds: ['create-record', 'list-records'],
    });
    const simulated = await runtime.callTool(
      orgId,
      connection.id,
      'create-record',
      { title: 'Only a test' },
      { mode: 'test' },
    );
    expect(isSimulatedToolCall(simulated)).toBe(true);
    expect(simulated).toMatchObject({ toolId: 'create-record', risk: 'write' });
    expect(h.app.records(connection.id)).toEqual([]);
    // Test mode still validates the input.
    await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'create-record', {}, { mode: 'test' }),
      'VALIDATION_FAILED',
    );
    // A consequential http tool sends nothing in test mode.
    const web = await connect('ledger-web', ['send-reminder'], { token: 'web-token' });
    const reminder = await runtime.callTool(
      orgId,
      web.id,
      'send-reminder',
      { invoiceId: 'INV-1' },
      { mode: 'test' },
    );
    expect(isSimulatedToolCall(reminder)).toBe(true);
    expect(sent).toHaveLength(0);
    // Reads are performed in test mode, and live writes write.
    expect(
      await runtime.callTool(orgId, connection.id, 'list-records', {}, { mode: 'test' }),
    ).toEqual({ records: [] });
    await runtime.callTool(orgId, connection.id, 'create-record', { title: 'Live' });
    expect(h.app.records(connection.id).map((r) => r.title)).toEqual(['Live']);
    const audit = await h.auditRows({ action: TOOL_CALL_AUDIT_ACTION, resourceId: connection.id });
    expect(audit.filter((r) => r.details.simulated === true)).toHaveLength(1);
  });

  it('refuses connections that are not connected, unknown tools, and reports risk', async () => {
    const runtime = h.runtime(owner);
    const connection: Connection = await connectTestApp(['list-records']);
    expect(await runtime.toolRisk(orgId, connection.id, 'create-record')).toBe('write');
    await expectPlaybookError(runtime.toolRisk(orgId, connection.id, 'drop-tables'), 'NOT_FOUND');
    await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'drop-tables', {}),
      'NOT_FOUND',
    );
    await h.services.disconnectConnection(h.db, owner, { connectionId: connection.id });
    await expectPlaybookError(
      runtime.callTool(orgId, connection.id, 'list-records', {}),
      'CONNECTION_FAILED',
    );

    // A system actor (the automation runner) works within its organisation.
    const again = await connectTestApp(['list-records']);
    const system = h.runtime({ kind: 'system', id: 'automation-runner', orgId });
    expect(await system.callTool(orgId, again.id, 'list-records', {})).toEqual({ records: [] });
    // Agents may use granted tools of their organisation's connections.
    const agent = await h.createAgent(orgId, owner, 'editor');
    expect(await h.runtime(agent).callTool(orgId, again.id, 'list-records', {})).toEqual({
      records: [],
    });
  });
});

describe('http tools', () => {
  it('sends the declared request to the connector host, with the key in its header', async () => {
    const web = await connect('ledger-web', ['get-invoice', 'send-reminder'], {
      token: 'web-token',
    });
    const runtime = h.runtime(owner);
    reply = {
      status: 200,
      body: JSON.stringify({
        data: { invoice: { number: 'INV/7', total: { value: 99.5, unit: 'GBP' } } },
      }),
    };
    const invoice = await runtime.callTool(orgId, web.id, 'get-invoice', { invoiceId: 'INV/7' });
    expect(invoice).toEqual({ number: 'INV/7', total: { value: 99.5, unit: 'GBP' } });
    const request = sent[0]!;
    expect(request.method).toBe('GET');
    expect(request.url.toString()).toBe(
      'https://api.ledger-web.example/v2/invoices/INV%2F7?expand=lines',
    );
    expect(request.headers.authorization).toBe('Token web-token');
    expect(request.allowLocal).toBe(false);

    reply = { status: 204, body: '' };
    await runtime.callTool(orgId, web.id, 'send-reminder', { invoiceId: 'INV-8' });
    expect(sent[1]!.method).toBe('POST');
    expect(JSON.parse(sent[1]!.body!)).toEqual({ channel: 'email', invoice: 'INV-8' });

    // Bad output from the app is refused like any other incoming data.
    reply = { status: 200, body: JSON.stringify({ data: { invoice: { number: 'INV/9' } } }) };
    await expectPlaybookError(
      runtime.callTool(orgId, web.id, 'get-invoice', { invoiceId: 'INV/9' }),
      'VALIDATION_FAILED',
    );
    // App errors become CONNECTION_FAILED, without the app's reply.
    reply = { status: 500, body: 'stack trace with web-token' };
    const failed = await expectPlaybookError(
      runtime.callTool(orgId, web.id, 'get-invoice', { invoiceId: 'INV/9' }),
      'CONNECTION_FAILED',
    );
    expect(JSON.stringify(failed.toJSON())).not.toContain('web-token');
  });

  it('refuses private, loopback and link-local addresses', async () => {
    const runtime = h.runtime(owner);
    for (const connectorId of [
      'ledger-private-ip',
      'ledger-loopback',
      'ledger-rebinds',
      'ledger-metadata',
      'ledger-mapped',
      'ledger-ipv6',
      'ledger-localhost',
    ]) {
      const connection = await connect(connectorId, ['get-invoice'], { token: 'web-token' });
      const error = await expectPlaybookError(
        runtime.callTool(orgId, connection.id, 'get-invoice', { invoiceId: 'INV-1' }),
        'CONNECTION_FAILED',
      );
      expect(error.message).toMatch(/address is not allowed/);
    }
    expect(sent).toHaveLength(0);
  });

  it('a new version of the test app with web tools gets the same address checks as any app', async () => {
    const localTestApp: ConnectorDefinition = {
      ...WEB_DEFINITION,
      id: TEST_CONNECTOR_ID,
      // Above any version the catalogue ships.
      version: 99,
      baseUrl: 'https://10.0.0.1:8443',
    };
    await h.addDefinitions([localTestApp]);
    try {
      const connection = await connect(TEST_CONNECTOR_ID, ['get-invoice'], { token: 'web-token' });
      const error = await expectPlaybookError(
        h.runtime(owner).callTool(orgId, connection.id, 'get-invoice', { invoiceId: '1' }),
        'CONNECTION_FAILED',
      );
      expect(error.message).toMatch(/address is not allowed/);
      expect(sent).toHaveLength(0);
    } finally {
      await h.owner.query(
        `delete from connections where connector_version = 99 and connector_id = $1`,
        [TEST_CONNECTOR_ID],
      );
      await h.owner.query(`delete from connector_definitions where id = $1 and version = 99`, [
        TEST_CONNECTOR_ID,
      ]);
    }
  });
});
