/** Address checks, the default transport and OAuth helpers, with no database. */
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectorAuth } from '@hub/contracts';
import {
  buildAuthorizeUrl,
  buildHttpRequest,
  checkOutgoingUrl,
  createPkcePair,
  defaultTransport,
  hashOAuthState,
  isNonPublicAddress,
  newOAuthState,
} from '../src/index.js';
import { expectHubError, fixedLookup } from './fixtures.js';

describe('addresses', () => {
  it('treats private, loopback, link-local and reserved addresses as not public', () => {
    for (const address of [
      '10.0.0.1',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '172.16.5.4',
      '192.168.0.10',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fd00::1234',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::a00:1',
      'not-an-address',
    ])
      expect(isNonPublicAddress(address), address).toBe(true);
    for (const address of ['93.184.215.14', '8.8.8.8', '2606:4700:4700::1111'])
      expect(isNonPublicAddress(address), address).toBe(false);
  });

  it('allows only https on public hosts, unless local addresses are allowed', async () => {
    const lookup = fixedLookup({ 'public.example': '93.184.215.14', 'inside.example': '10.0.0.8' });
    const policy = { allowLocal: false, lookup };
    await checkOutgoingUrl(new URL('https://public.example/x'), policy);
    for (const url of [
      'http://public.example/x',
      'https://inside.example/x',
      'https://127.0.0.1/x',
      'https://[::1]/x',
      'https://localhost/x',
      'https://intranet/x',
      'https://user:pass@public.example/x',
      'ftp://public.example/x',
    ])
      await expectHubError(checkOutgoingUrl(new URL(url), policy), 'CONNECTION_FAILED');
    await expectHubError(
      checkOutgoingUrl(new URL('https://unknown.example/x'), policy),
      'CONNECTION_FAILED',
    );
    await checkOutgoingUrl(new URL('http://127.0.0.1:9/x'), { allowLocal: true, lookup });
  });
});

describe('default transport', () => {
  let server: http.Server;
  let port: number;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ path: req.url, method: req.method }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const request = (url: string, allowLocal: boolean) =>
    defaultTransport({
      url: new URL(url),
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
      allowLocal,
    });

  it('reaches a local server only when local addresses are allowed, and never follows redirects', async () => {
    const ok = await request(`http://127.0.0.1:${port}/hello`, true);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ path: '/hello', method: 'GET' });
    const redirect = await request(`http://127.0.0.1:${port}/redirect`, true);
    expect(redirect.status).toBe(302);

    await expectHubError(request(`http://127.0.0.1:${port}/hello`, false), 'CONNECTION_FAILED');
    // A host name that resolves to a loopback address is refused when the connection is made.
    const refused = await expectHubError(
      request(`https://localhost:${port}/hello`, false),
      'CONNECTION_FAILED',
    );
    expect(refused.message).toMatch(/address is not allowed/);
  });
});

describe('OAuth helpers', () => {
  it('builds the authorise address with state and an S256 challenge', () => {
    const auth: Extract<ConnectorAuth, { kind: 'oauth2' }> = {
      kind: 'oauth2',
      authorizeUrl: 'https://auth.example/authorize?prompt=consent',
      tokenUrl: 'https://auth.example/token',
      scopes: ['a', 'b'],
      clientIdSetting: 'X_CLIENT_ID',
      clientSecretSetting: 'X_CLIENT_SECRET',
    };
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    const state = newOAuthState();
    expect(hashOAuthState(state)).not.toBe(state);
    const url = new URL(
      buildAuthorizeUrl(auth, { clientId: 'id', redirectUri: 'https://hub/cb', state, challenge }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      prompt: 'consent',
      response_type: 'code',
      client_id: 'id',
      redirect_uri: 'https://hub/cb',
      scope: 'a b',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
  });
});

describe('tool addresses', () => {
  const definition = {
    id: 'example-crm',
    version: 1,
    name: 'Example CRM',
    category: 'crm',
    description: 'A made-up app for this test.',
    status: 'available',
    baseUrl: 'https://api.example.com/v1',
    tools: [],
  } as unknown as Parameters<typeof buildHttpRequest>[0];
  const operation = { kind: 'http', method: 'GET', path: '/contacts/{id}/notes' } as const;
  const env = {
    lookup: fixedLookup({ 'api.example.com': '93.184.216.34' }),
  } as unknown as Parameters<typeof buildHttpRequest>[4];
  const build = (id: string) =>
    buildHttpRequest(
      definition,
      operation,
      { id },
      { kind: 'none' },
      env,
      new AbortController().signal,
    );

  it('fills an input into its place in the declared address', async () => {
    expect((await build('42')).url.href).toBe('https://api.example.com/v1/contacts/42/notes');
    expect((await build('a/b')).url.pathname).toBe('/v1/contacts/a%2Fb/notes');
  });

  it('refuses an input that would move the call to another address on the app', async () => {
    for (const id of ['..', '.', '']) await expectHubError(build(id), 'VALIDATION_FAILED');
  });
});
