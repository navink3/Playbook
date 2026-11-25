/**
 * Change request 041: what real apps need beyond a first sign-in. A scripted app stands in for
 * one (no network): OAuth sign-ins are renewed before they run out and when the app refuses one,
 * one renewal at a time; each connection knows its account (from the person, the return address,
 * the token reply and a lookup), used in the address, headers and paths; lists are read page by
 * page; an app that says "slow down" is waited for; bodies can be forms. Real PostgreSQL as
 * hub_app through the services and the runtime.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createConnectorEnvironment } from '../src/environment.js';
import { callHttpTool } from '../src/runtime/http-operation.js';
import type { Actor, ConnectorDefinition, ToolDefinition } from '@hub/contracts';
import {
  RENEW_SIGN_IN_AUDIT_ACTION,
  checkConnectorDefinition,
  type HttpRequest,
  type HttpResponse,
} from '../src/index.js';
import {
  FAKE_PUBLIC_ADDRESS,
  createHarness,
  expectHubError,
  fixedLookup,
  type Harness,
} from './fixtures.js';

const AUTH_HOST = 'auth.ledger.example';
const API_HOST = 'acme.ledger.example';

const numbers = (key: string) => ({ key, label: key, kind: 'number' as const, many: true });
const read = (id: string, operation: ToolDefinition['operation'], output = 'items') =>
  ({
    id,
    name: id,
    description: `Reads ${id}.`,
    risk: 'read',
    input: { fields: [] },
    output: { fields: [numbers(output)] },
    operation,
  }) as ToolDefinition;

const LEDGER: ConnectorDefinition = {
  id: 'ledger-cloud',
  version: 1,
  name: 'Ledger Cloud',
  category: 'accounting',
  description: 'An accounting app used only in tests, with everything a real one asks for.',
  status: 'available',
  auth: {
    kind: 'oauth2',
    authorizeUrl: `https://${AUTH_HOST}/authorize`,
    tokenUrl: `https://${AUTH_HOST}/token`,
    scopes: ['accounting.read'],
    clientIdSetting: 'CONNECTOR_LEDGER_CLOUD_CLIENT_ID',
    clientSecretSetting: 'CONNECTOR_LEDGER_CLOUD_CLIENT_SECRET',
    clientAuth: 'basic',
    authorizeParams: { access_type: 'offline' },
  },
  account: {
    fields: [
      { key: 'shop', label: 'Company address', from: 'person' },
      { key: 'realmId', label: 'Company', from: 'callback' },
      { key: 'region', label: 'Region', from: 'token', name: 'data_region' },
      {
        key: 'tenantId',
        label: 'Tenant',
        from: 'lookup',
        lookup: { path: '/connections', resultPath: '0.tenantId' },
      },
    ],
  },
  baseUrlTemplate: 'https://{account.shop}.ledger.example/v1',
  baseUrlHosts: ['.ledger.example'],
  headers: { 'X-Tenant': '{account.tenantId}' },
  tools: [
    read('list-invoices', {
      kind: 'http',
      method: 'GET',
      path: '/companies/{account.realmId}/invoices',
      query: { region: '{account.region}' },
      resultPath: 'data',
      paging: { kind: 'cursor', itemsPath: 'data.items', cursorPath: 'next', cursorParam: 'after' },
    }),
    read(
      'list-by-page',
      {
        kind: 'http',
        method: 'GET',
        path: '/pages',
        resultPath: 'data',
        paging: { kind: 'page', itemsPath: 'data.rows', pageParam: 'page', maxPages: 3 },
      },
      'rows',
    ),
    read('list-by-offset', {
      kind: 'http',
      method: 'GET',
      path: '/offsets',
      paging: { kind: 'offset', itemsPath: 'items', offsetParam: 'start' },
    }),
    read('list-by-link', {
      kind: 'http',
      method: 'GET',
      path: '/links',
      paging: { kind: 'link', itemsPath: 'items' },
    }),
    {
      id: 'add-note',
      name: 'Add a note',
      description: 'Adds a note to an invoice.',
      risk: 'write',
      input: {
        fields: [
          { key: 'invoice', label: 'Invoice', kind: 'text', required: true },
          { key: 'note', label: 'Note', kind: 'text', required: true },
        ],
      },
      output: { fields: [{ key: 'ok', label: 'Done', kind: 'boolean' }] },
      operation: {
        kind: 'http',
        method: 'POST',
        path: '/notes',
        headers: { 'Idempotency-Key': 'note-{invoice}' },
        body: { invoice: '{invoice}', text: '{note}', tags: ['hub', 'note'] },
        bodyEncoding: 'form',
      },
    },
  ],
};

/** The scripted app: tokens it has issued, what it was asked, and how it answers. */
const app = {
  sent: [] as HttpRequest[],
  waits: [] as number[],
  refreshTokens: new Set<string>(),
  accessTokens: new Set<string>(),
  issued: 0,
  renewals: 0,
  /** Replies for API paths, taken in order; the last one repeats. */
  replies: new Map<string, HttpResponse[]>(),
  /** Slows the token address down, to let two renewals meet. */
  tokenDelayMs: 0,
  revoked: false,
  /** How the token address refuses the Hub's own client id and secret, as if they were wrong. */
  refuseClient: null as null | 400 | 401,
};

const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpResponse => ({
  status,
  headers,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

function issue(): HttpResponse {
  app.issued += 1;
  const access = `access-${app.issued}`;
  const refresh = `refresh-${app.issued}`;
  app.accessTokens.clear();
  app.accessTokens.add(access);
  app.refreshTokens.clear();
  app.refreshTokens.add(refresh);
  return json(200, {
    access_token: access,
    refresh_token: refresh,
    token_type: 'Bearer',
    expires_in: 1800,
    data_region: 'eu',
  });
}

async function transport(request: HttpRequest): Promise<HttpResponse> {
  app.sent.push(request);
  const { hostname, pathname } = request.url;
  if (hostname === AUTH_HOST && pathname === '/token') {
    if (app.tokenDelayMs) await new Promise((done) => setTimeout(done, app.tokenDelayMs));
    const form = new URLSearchParams(request.body);
    const basic = Buffer.from('ledger-client:ledger-secret-value').toString('base64');
    if (app.refuseClient) return json(app.refuseClient, { error: 'invalid_client' });
    if (request.headers.authorization !== `Basic ${basic}` || form.has('client_secret'))
      return json(401, { error: 'invalid_client' });
    if (form.get('grant_type') === 'authorization_code') return issue();
    // Refresh tokens are used once: an old one, or any after the sign-in was withdrawn, is refused.
    if (app.revoked || !app.refreshTokens.has(form.get('refresh_token') ?? ''))
      return json(400, { error: 'invalid_grant' });
    app.renewals += 1;
    return issue();
  }
  if (hostname !== API_HOST) throw new Error(`Unexpected host ${hostname}`);
  const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
  if (!app.accessTokens.has(token)) return json(401, { error: 'expired' });
  if (pathname === '/v1/connections') return json(200, [{ tenantId: 't-77' }]);
  const queue = app.replies.get(pathname.replace('/v1', ''));
  if (!queue?.length) return json(404, {});
  return queue.length > 1 ? queue.shift()! : queue[0]!;
}

let h: Harness;
let clock: Date;
let orgId: string;
let owner: Actor;
let connectionId: string;

async function signIn(shop = 'acme'): Promise<string> {
  const created = await h.services.createConnection(h.db, owner, {
    connectorId: LEDGER.id,
    name: `Ledger ${shop}`,
    account: { shop },
  });
  const state = new URL(created.authorizeUrl!).searchParams.get('state')!;
  const done = await h.services.completeAuthorisation(h.db, owner, {
    state,
    code: 'code-1',
    params: { realmId: '9001', other: 'ignored' },
  });
  await h.services.grantTools(h.db, owner, {
    connectionId: done.connection.id,
    toolIds: LEDGER.tools.map((t) => t.id),
  });
  return done.connection.id;
}

beforeAll(async () => {
  clock = new Date('2026-11-24T09:00:00Z');
  h = await createHarness({
    settings: {
      CONNECTOR_LEDGER_CLOUD_CLIENT_ID: 'ledger-client',
      CONNECTOR_LEDGER_CLOUD_CLIENT_SECRET: 'ledger-secret-value',
    },
    transport,
    lookup: fixedLookup({ [AUTH_HOST]: FAKE_PUBLIC_ADDRESS, [API_HOST]: FAKE_PUBLIC_ADDRESS }),
    now: () => clock,
    wait: async (ms) => {
      app.waits.push(ms);
    },
  });
  await h.addDefinitions([LEDGER]);
  orgId = await h.createOrganisation();
  owner = await h.createMember(orgId, 'owner');
  connectionId = await signIn();
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  app.sent.length = 0;
  app.waits.length = 0;
  app.replies.clear();
  app.tokenDelayMs = 0;
  app.refuseClient = null;
});

const call = (toolId: string, input: Record<string, unknown> = {}, id = connectionId) =>
  h.runtime(owner).callTool(orgId, id, toolId, input);
const apiRequests = () => app.sent.filter((r) => r.url.hostname === API_HOST);
const tokenRequests = () => app.sent.filter((r) => r.url.hostname === AUTH_HOST);

describe('change request 041: the account a connection is for', () => {
  it('signs in the way the app asks, and learns the account from the person, the return, the token reply and a lookup', async () => {
    const created = await h.services.createConnection(h.db, owner, {
      connectorId: LEDGER.id,
      name: 'Second ledger',
      account: { shop: 'acme' },
    });
    const authorize = new URL(created.authorizeUrl!);
    expect(authorize.searchParams.get('access_type')).toBe('offline');
    expect(authorize.searchParams.get('response_type')).toBe('code');
    app.sent.length = 0;
    const done = await h.services.completeAuthorisation(h.db, owner, {
      state: authorize.searchParams.get('state')!,
      code: 'code-2',
      params: { realmId: '9001' },
    });
    expect(done.connection.status).toBe('connected');
    // The client secret went as HTTP Basic authentication, never in the form.
    const exchange = tokenRequests()[0]!;
    expect(exchange.headers.authorization).toMatch(/^Basic /);
    expect(new URLSearchParams(exchange.body).has('client_secret')).toBe(false);
    // The lookup went to the account's own address with the new sign-in.
    const lookup = apiRequests()[0]!;
    expect(lookup.url.toString()).toBe(`https://${API_HOST}/v1/connections`);
    expect(lookup.headers.authorization).toMatch(/^Bearer access-/);

    // Every request then carries the account: host, path, query and header.
    app.replies.set('/companies/9001/invoices', [json(200, { data: { items: [1, 2] } })]);
    await h.services.grantTools(h.db, owner, {
      connectionId: done.connection.id,
      toolIds: ['list-invoices'],
    });
    app.sent.length = 0;
    expect(await call('list-invoices', {}, done.connection.id)).toEqual({ items: [1, 2] });
    const request = apiRequests()[0]!;
    expect(request.url.toString()).toBe(`https://${API_HOST}/v1/companies/9001/invoices?region=eu`);
    expect(request.headers['x-tenant']).toBe('t-77');
    // The account is kept with the encrypted sign-in, never in the connection the API returns.
    expect(JSON.stringify(done.connection)).not.toContain('9001');
    // Signing in again made the first connection's tokens old: the test app issues one at a time.
    connectionId = done.connection.id;
  });

  it('asks the person for what the app needs, and refuses anything else', async () => {
    const missing = await expectHubError(
      h.services.createConnection(h.db, owner, { connectorId: LEDGER.id, name: 'No shop' }),
      'VALIDATION_FAILED',
    );
    expect(missing.details?.issues).toEqual([
      expect.objectContaining({ field: '/account/shop', code: 'required' }),
    ]);
    const extra = await expectHubError(
      h.services.createConnection(h.db, owner, {
        connectorId: LEDGER.id,
        name: 'Extra',
        account: { shop: 'acme', realmId: '1' },
      }),
      'VALIDATION_FAILED',
    );
    expect(extra.details?.issues).toEqual([
      expect.objectContaining({ field: '/account/realmId', code: 'unknown-field' }),
    ]);
    // Nothing was created by either.
    const all = await h.services.listConnections(h.db, owner, {});
    expect(all.map((c) => c.name)).not.toContain('No shop');
    expect(all.map((c) => c.name)).not.toContain('Extra');
  });

  it('an account value can never send the sign-in anywhere but the app’s own hosts', async () => {
    for (const shop of ['evil.example/x', 'evil.example#', 'evil.example:8443/', 'user:pw@acme']) {
      const created = await h.services.createConnection(h.db, owner, {
        connectorId: LEDGER.id,
        name: `Bad ${shop}`,
        account: { shop },
      });
      app.sent.length = 0;
      const failed = await expectHubError(
        h.services.completeAuthorisation(h.db, owner, {
          state: new URL(created.authorizeUrl!).searchParams.get('state')!,
          code: 'code-x',
          params: { realmId: '9001' },
        }),
        'CONNECTION_FAILED',
      );
      expect(JSON.stringify(failed.toJSON())).not.toMatch(/access-|refresh-/);
      // Nothing was sent anywhere but the app's token address, and nothing was stored.
      expect(apiRequests()).toEqual([]);
      expect(app.sent.every((r) => r.url.hostname === AUTH_HOST)).toBe(true);
      const after = await h.services.getConnection(h.db, owner, {
        connectionId: created.connection.id,
      });
      expect(after.status).toBe('error');
    }
    // The good connection needs a new sign-in after those (one token at a time in the test app).
    connectionId = await signIn();
  });

  it('a return without the value the app should have sent connects nothing', async () => {
    const created = await h.services.createConnection(h.db, owner, {
      connectorId: LEDGER.id,
      name: 'No company',
      account: { shop: 'acme' },
    });
    const failed = await expectHubError(
      h.services.completeAuthorisation(h.db, owner, {
        state: new URL(created.authorizeUrl!).searchParams.get('state')!,
        code: 'code-y',
      }),
      'CONNECTION_FAILED',
    );
    expect(failed.message).toContain('did not say which account');
    connectionId = await signIn();
  });
});

describe('change request 041: renewing a sign-in', () => {
  it('renews before a call when the sign-in is about to run out, and keeps the new one', async () => {
    app.replies.set('/offsets', [json(200, { items: [] })]);
    const before = app.renewals;
    await call('list-by-offset');
    expect(app.renewals).toBe(before);

    // 29 minutes on: under a minute left of the half hour.
    clock = new Date(clock.getTime() + 29 * 60_000 + 5_000);
    app.sent.length = 0;
    await call('list-by-offset');
    expect(app.renewals).toBe(before + 1);
    const renewal = new URLSearchParams(tokenRequests()[0]!.body);
    expect(renewal.get('grant_type')).toBe('refresh_token');
    expect(apiRequests()[0]!.headers.authorization).toBe(`Bearer access-${app.issued}`);
    // The account survives a renewal.
    expect(apiRequests()[0]!.headers['x-tenant']).toBe('t-77');

    // Stored: the next call needs no renewal.
    await call('list-by-offset');
    expect(app.renewals).toBe(before + 1);
    const audit = await h.auditRows({ action: RENEW_SIGN_IN_AUDIT_ACTION });
    expect(audit.at(-1)).toMatchObject({ result: 'allowed', resource_id: connectionId });
  });

  it('renews once and asks again when the app refuses a sign-in that looked good', async () => {
    app.replies.set('/offsets', [json(200, { items: [] })]);
    // The app forgot the access token (withdrawn early), but the refresh token still works.
    app.accessTokens.clear();
    const before = app.renewals;
    app.sent.length = 0;
    expect(await call('list-by-offset')).toEqual({ items: [] });
    expect(app.renewals).toBe(before + 1);
    expect(apiRequests().map((r) => r.headers.authorization)).toEqual([
      `Bearer access-${app.issued - 1}`,
      `Bearer access-${app.issued}`,
    ]);
  });

  it('two calls at once renew once: the refresh token is used a single time', async () => {
    app.replies.set('/offsets', [json(200, { items: [] })]);
    clock = new Date(clock.getTime() + 31 * 60_000);
    app.tokenDelayMs = 150;
    const before = app.renewals;
    const results = await Promise.all([call('list-by-offset'), call('list-by-offset')]);
    expect(results).toEqual([{ items: [] }, { items: [] }]);
    expect(app.renewals).toBe(before + 1);
  });

  it("the Hub's own client secret being refused for a while never ends a company's sign-in", async () => {
    // Review after the plumbing, progress and scan, finding 5: any 400 or 401 from the token
    // address marked the connection as ended, though only the Hub's settings were wrong.
    app.replies.set('/offsets', [json(200, { items: [] })]);
    for (const status of [401, 400] as const) {
      app.refuseClient = status;
      clock = new Date(clock.getTime() + 31 * 60_000);
      const failed = await expectHubError(call('list-by-offset'), 'CONNECTION_FAILED');
      expect(failed.message).toBe(
        'The sign-in to this app could not be renewed just now. Try again shortly.',
      );
      expect(await h.services.getConnection(h.db, owner, { connectionId })).toMatchObject({
        status: 'connected',
      });
      const audit = await h.auditRows({
        action: RENEW_SIGN_IN_AUDIT_ACTION,
        resourceId: connectionId,
      });
      expect(audit.at(-1)).toMatchObject({ result: 'failed', details: { ended: false } });
    }
    // Once the secret is put right, the same sign-in renews and the call goes through.
    app.refuseClient = null;
    const before = app.renewals;
    expect(await call('list-by-offset')).toEqual({ items: [] });
    expect(app.renewals).toBe(before + 1);
  });

  it('a sign-in the app has ended marks the connection, and says to connect again', async () => {
    const ended = await signIn('acme');
    app.replies.set('/offsets', [json(200, { items: [] })]);
    app.revoked = true;
    clock = new Date(clock.getTime() + 31 * 60_000);
    try {
      const failed = await expectHubError(call('list-by-offset', {}, ended), 'CONNECTION_FAILED');
      expect(failed.message).toBe('The sign-in to this app has ended. Connect it again.');
      expect(JSON.stringify(failed.toJSON())).not.toMatch(/access-\d|refresh-\d/);
      const after = await h.services.getConnection(h.db, owner, { connectionId: ended });
      expect(after).toMatchObject({
        status: 'error',
        lastError: { code: 'CONNECTION_FAILED', message: failed.message },
      });
      const audit = await h.auditRows({ action: RENEW_SIGN_IN_AUDIT_ACTION, resourceId: ended });
      expect(audit.at(-1)).toMatchObject({ result: 'failed', details: { ended: true } });
      // Not connected any more: the next call does not reach the app at all.
      app.sent.length = 0;
      await expectHubError(call('list-by-offset', {}, ended), 'CONNECTION_FAILED');
      expect(app.sent).toEqual([]);
    } finally {
      app.revoked = false;
      connectionId = await signIn();
    }
  });
});

describe('change request 041: reading lists and being asked to slow down', () => {
  it('follows a cursor to the end, and puts every page’s items where the first had its own', async () => {
    app.replies.set('/companies/9001/invoices', [
      json(200, { data: { items: [1, 2] }, next: 'c2' }),
      json(200, { data: { items: [3] }, next: 'c3' }),
      json(200, { data: { items: [4, 5] }, next: null }),
    ]);
    expect(await call('list-invoices')).toEqual({ items: [1, 2, 3, 4, 5] });
    expect(apiRequests().map((r) => r.url.searchParams.get('after'))).toEqual([null, 'c2', 'c3']);
  });

  it('counts pages, moves an offset on, and follows a Link header on the same host only', async () => {
    app.replies.set('/pages', [
      json(200, { data: { rows: [1] } }),
      json(200, { data: { rows: [2] } }),
      json(200, { data: { rows: [] } }),
    ]);
    expect(await call('list-by-page')).toEqual({ rows: [1, 2] });
    expect(apiRequests().map((r) => r.url.searchParams.get('page'))).toEqual(['1', '2', '3']);

    app.sent.length = 0;
    app.replies.set('/offsets', [
      json(200, { items: [1, 2] }),
      json(200, { items: [3] }),
      json(200, { items: [] }),
    ]);
    expect(await call('list-by-offset')).toEqual({ items: [1, 2, 3] });
    expect(apiRequests().map((r) => r.url.searchParams.get('start'))).toEqual([null, '2', '3']);

    app.sent.length = 0;
    app.replies.set('/links', [
      json(200, { items: [1] }, { link: `<https://${API_HOST}/v1/links?p=2>; rel="next"` }),
      // A next address on another host is not followed: the sign-in stays with the app.
      json(200, { items: [2] }, { link: '<https://elsewhere.example/links?p=3>; rel="next"' }),
    ]);
    expect(await call('list-by-link')).toEqual({ items: [1, 2] });
    expect(apiRequests().map((r) => r.url.hostname)).toEqual([API_HOST, API_HOST]);
  });

  it('never returns part of a list: more pages than allowed is refused', async () => {
    app.replies.set('/pages', [json(200, { data: { rows: [1] } })]);
    const failed = await expectHubError(call('list-by-page'), 'CONNECTION_FAILED');
    expect(failed.message).toContain('more than the Hub reads in one go (3 pages)');
    expect(apiRequests()).toHaveLength(3);
  });

  it('waits as long as the app asks when told to slow down, then carries on', async () => {
    app.replies.set('/offsets', [
      json(429, {}, { 'retry-after': '2' }),
      json(429, {}),
      json(200, { items: [7] }),
      json(200, { items: [] }),
    ]);
    expect(await call('list-by-offset')).toEqual({ items: [7] });
    expect(app.waits).toEqual([2000, 2000]);
  });

  it('gives up after a few tries, or when asked to wait too long, and says why', async () => {
    app.replies.set('/offsets', [json(429, {})]);
    const failed = await expectHubError(call('list-by-offset'), 'CONNECTION_FAILED');
    expect(failed.message).toContain('limiting how often it can be asked');
    expect(app.waits).toEqual([1000, 2000, 4000]);

    app.waits.length = 0;
    app.replies.set('/offsets', [json(429, {}, { 'retry-after': '3600' })]);
    await expectHubError(call('list-by-offset'), 'CONNECTION_FAILED');
    expect(app.waits).toEqual([]);
  });

  it('sends a form when the app wants one, and never repeats a change the app may have made', async () => {
    app.replies.set('/notes', [json(200, { ok: true })]);
    expect(await call('add-note', { invoice: 'INV-7', note: 'Paid & thanked' })).toEqual({
      ok: true,
    });
    const request = apiRequests()[0]!;
    expect(request.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(request.headers['idempotency-key']).toBe('note-INV-7');
    const form = new URLSearchParams(request.body);
    expect(form.get('invoice')).toBe('INV-7');
    expect(form.get('text')).toBe('Paid & thanked');
    expect(form.getAll('tags')).toEqual(['hub', 'note']);
    expect([...form.keys()]).toHaveLength(4);

    // 503 to a change is not asked again (it may have happened); 429 is (it did not).
    app.sent.length = 0;
    app.replies.set('/notes', [json(503, {})]);
    await expectHubError(call('add-note', { invoice: 'INV-8', note: 'x' }), 'CONNECTION_FAILED');
    expect(apiRequests()).toHaveLength(1);
    app.sent.length = 0;
    app.replies.set('/notes', [json(429, {}, { 'retry-after': '1' }), json(200, { ok: true })]);
    await call('add-note', { invoice: 'INV-9', note: 'y' });
    expect(apiRequests()).toHaveLength(2);
  });
});

describe('change request 041: definitions are checked before they are stored', () => {
  const issuesOf = (change: Partial<ConnectorDefinition>) =>
    checkConnectorDefinition({ ...LEDGER, ...change }).map((i) => i.field);

  it('refuses account values that are not collected, templates without hosts, and paging a change', () => {
    expect(checkConnectorDefinition(LEDGER)).toEqual([]);
    expect(issuesOf({ headers: { 'X-Tenant': '{account.nobody}' } })).toEqual(['/headers']);
    expect(issuesOf({ baseUrlHosts: undefined })).toEqual(['/baseUrlHosts']);
    expect(issuesOf({ baseUrl: 'https://api.ledger.example' })).toEqual(['/baseUrlTemplate']);
    // The sign-in header is the Hub's to set.
    expect(issuesOf({ headers: { Authorization: 'Bearer mine' } })[0]).toMatch(/^\/headers/);
    const paged = structuredClone(LEDGER.tools[4]!);
    Object.assign(paged.operation, {
      paging: { kind: 'offset', itemsPath: 'items', offsetParam: 'start' },
    });
    expect(issuesOf({ tools: [paged] })).toContain('/tools/0/operation/paging');
    // Account values are for apps people sign in to.
    expect(
      issuesOf({
        auth: { kind: 'api-key', fields: [{ key: 'apiKey', label: 'Key', secret: true }] },
      }),
    ).toContain('/account');
  });

  it('an app with an access key uses the key’s own fields that are not secret', async () => {
    const keyed: ConnectorDefinition = {
      id: 'ledger-keyed',
      version: 1,
      name: 'Ledger with a key',
      category: 'accounting',
      description: 'Signed in to with a key and a company address.',
      status: 'available',
      auth: {
        kind: 'api-key',
        fields: [
          { key: 'shop', label: 'Company address', secret: false },
          { key: 'apiKey', label: 'Access key', secret: true },
        ],
        header: { name: 'X-Api-Key', field: 'apiKey' },
      },
      baseUrlTemplate: 'https://{account.shop}.ledger.example/v1',
      baseUrlHosts: ['.ledger.example'],
      tools: [read('list', { kind: 'http', method: 'GET', path: '/offsets' })],
    };
    expect(checkConnectorDefinition(keyed)).toEqual([]);
    // A secret field is never an account value.
    expect(
      checkConnectorDefinition({ ...keyed, headers: { 'X-Copy': '{account.apiKey}' } }).map(
        (i) => i.field,
      ),
    ).toEqual(['/headers']);
    await h.addDefinitions([keyed]);
    const { connection } = await h.services.createConnection(h.db, owner, {
      connectorId: keyed.id,
      name: 'Keyed',
      credentials: { shop: 'acme', apiKey: 'key-value-1234' },
    });
    await h.services.grantTools(h.db, owner, { connectionId: connection.id, toolIds: ['list'] });
    // The test app answers only a signed-in bearer; the address and key header are what matter.
    app.sent.length = 0;
    await call('list', {}, connection.id).catch(() => undefined);
    expect(app.sent[0]!.url.toString()).toBe(`https://${API_HOST}/v1/offsets`);
    expect(app.sent[0]!.headers['x-api-key']).toBe('key-value-1234');
  });
});

describe('change request 044: a path in a definition never reaches object machinery', () => {
  const pollution = () => (Object.prototype as Record<string, unknown>).hubPolluted;

  it('refuses __proto__, constructor and prototype in every path field, and nothing else', () => {
    const paged = (itemsPath: string, cursorPath = 'next') => {
      const tool = structuredClone(LEDGER.tools[0]!);
      Object.assign(tool.operation, {
        paging: { kind: 'cursor', itemsPath, cursorPath, cursorParam: 'after' },
      });
      return [tool, ...LEDGER.tools.slice(1)];
    };
    const issuesOf = (change: Partial<ConnectorDefinition>) =>
      checkConnectorDefinition({ ...LEDGER, ...change }).map((i) => i.field);
    for (const bad of [
      'data.__proto__.hubPolluted',
      '__proto__',
      'constructor.prototype',
      'a.prototype',
    ])
      expect(issuesOf({ tools: paged(bad) }), bad).toContain('/tools/0/operation/paging/itemsPath');
    expect(issuesOf({ tools: paged('data.items', '__proto__.next') })).toContain(
      '/tools/0/operation/paging/cursorPath',
    );
    const result = structuredClone(LEDGER.tools[1]!);
    Object.assign(result.operation, { resultPath: 'data.constructor' });
    expect(issuesOf({ tools: [LEDGER.tools[0]!, result, ...LEDGER.tools.slice(2)] })).toContain(
      '/tools/1/operation/resultPath',
    );
    const account = structuredClone(LEDGER.account!);
    account.fields[2] = {
      key: 'tenantId',
      label: 'Tenant',
      from: 'lookup',
      lookup: { path: '/connections', resultPath: '0.__proto__' },
    };
    expect(issuesOf({ account })[0]).toMatch(/^\/account\/fields\/2/);
    // Names that only contain those words are ordinary field names.
    expect(issuesOf({ tools: paged('data.prototypes', 'my__proto__next') })).toEqual([]);
  });

  it('the runtime follows and writes only an object’s own fields, even for a definition stored before', async () => {
    const tool = {
      ...read('list-by-offset', {
        kind: 'http',
        method: 'GET',
        path: '/offsets',
        paging: { kind: 'offset', itemsPath: 'data.__proto__.hubPolluted', offsetParam: 'start' },
      }),
    } as Parameters<typeof callHttpTool>[1];
    app.replies.set('/offsets', [json(200, { data: {} })]);
    const env = createConnectorEnvironment({
      transport,
      lookup: fixedLookup({ [API_HOST]: FAKE_PUBLIC_ADDRESS }),
    });
    await expect(
      callHttpTool(
        { ...LEDGER, baseUrl: `https://${API_HOST}/v1`, baseUrlTemplate: undefined },
        tool,
        {},
        { kind: 'oauth2', accessToken: [...app.accessTokens][0]! },
        env,
        AbortSignal.timeout(5000),
      ),
    ).rejects.toMatchObject({ code: 'CONNECTION_FAILED' });
    expect(pollution()).toBeUndefined();
    expect(({} as Record<string, unknown>).hubPolluted).toBeUndefined();
  });
});
