/**
 * WP-21 acceptance tests 2 to 5, and the API framework's own behaviour (sign-in, the document,
 * limits, errors). Every request goes through handleApiRequest, as the route sends it, against a
 * real PostgreSQL database as hub_app. Acceptance test 1 is contract.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScriptedProvider, createAiGateway } from '@hub/ai';
import { API_FILES } from '@hub/contracts/data';
import {
  ANSWER_PURPOSE,
  API_REQUESTS_PER_TOKEN,
  FAILED_TOKEN_SIGN_INS_PER_ADDRESS,
  createDraft,
  createRelease,
  createRepository,
  createToken,
  forkRepository,
  publishDraft,
  putDraftEntry,
  resetApiRateLimits,
  resolveAccessToken,
  saveVersion,
  setAiGateway,
  setTrustedProxyHops,
  takeTokenRequest,
} from '@hub/core';
import { ADAPTATION_MCP_TOOLS, adaptationOperations } from './areas/adaptation';
import { ANSWER_MCP_TOOLS, answerOperations } from './areas/answers';
import { API_BODY_LIMITS, handleApiRequest } from './handler';
import { apiDocument, operationById } from './openapi';
import {
  createApiHarness,
  textUpload,
  type ApiHarness,
  type Organisation,
} from './testing/harness';
import { responseIssues } from './validation';

let h: ApiHarness;
let a: Organisation;
let b: Organisation;
let aOwner: string;
let aEditor: string;
let bOwner: string;

interface ErrorBody {
  code: string;
  message: string;
  field?: string;
  details?: { issues?: { field: string; code: string; message: string }[] };
}

beforeAll(async () => {
  h = await createApiHarness();
  a = await h.organisation({ name: 'Northwind Finance' });
  b = await h.organisation({ name: 'Brightwater Foods' });
  aOwner = await h.token(a.owner);
  aEditor = await h.token(a.editor);
  bOwner = await h.token(b.owner);
});

afterAll(async () => {
  await h.close();
});

const principle = (name: string) => ({
  typeId: 'hub.principle',
  typeVersion: 1,
  data: { name, statement: `${name}: why it matters.` },
});

/** Creates a repository with a saved and published entry, through the API. */
async function repositoryWithEntry(token: string, opts: { reviewRequired?: boolean } = {}) {
  const repository = await h.call('POST', '/repositories', {
    token,
    body: { name: 'Working capital', slug: `working-capital-${randomUUID().slice(0, 8)}` },
  });
  expect(repository.status).toBe(201);
  const repositoryId = (repository.body as { id: string }).id;
  const draft = await h.call('POST', `/repositories/${repositoryId}/drafts`, { token, body: {} });
  const draftId = (draft.body as { id: string }).id;
  const entryId = randomUUID();
  await h.call('PUT', `/repositories/${repositoryId}/drafts/${draftId}/entries/${entryId}`, {
    token,
    body: principle('Cash before profit'),
  });
  await h.call('POST', `/repositories/${repositoryId}/drafts/${draftId}/versions`, {
    token,
    body: { message: 'First principle' },
  });
  const published = await h.call(
    'POST',
    `/repositories/${repositoryId}/drafts/${draftId}/publish`,
    {
      token,
    },
  );
  expect(published.status).toBe(200);
  if (opts.reviewRequired)
    expect(
      (
        await h.call('PATCH', `/repositories/${repositoryId}`, {
          token: aOwner,
          body: { reviewRequired: true },
        })
      ).status,
    ).toBe(200);
  return { repositoryId, draftId, entryId };
}

describe('the API framework', () => {
  it('serves the OpenAPI document at /api/v1, as YAML and as JSON, without signing in', async () => {
    const root = await h.call('GET', '');
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toContain('application/yaml');
    expect(root.text).toContain('openapi: 3.1.0');
    const yaml = await h.call('GET', '/openapi.yaml');
    expect(yaml.text).toBe(root.text);
    const json = await h.call('GET', '/openapi.json');
    expect(json.body).toMatchObject({ openapi: '3.1.0', info: { title: 'The Hub API' } });
  });

  it('answers unknown addresses with NOT_FOUND and unsigned requests with UNAUTHENTICATED', async () => {
    const unknown = await h.call('GET', '/no-such-thing', { token: aOwner });
    expect(unknown).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    const anonymous = await h.call('GET', '/repositories');
    expect(anonymous).toMatchObject({
      status: 401,
      body: { code: 'UNAUTHENTICATED', message: 'Please sign in to continue.' },
    });
    expect(responseIssues(operationById('listRepositories'), 401, anonymous.body)).toEqual([]);
  });

  it('a person signed in with a session acts in the organisation the path names, if a member', async () => {
    const { person, cookie } = await h.sessionFor(b.id, 'editor');
    await h.owner.query(
      `insert into member (organization_id, user_id, role) values ($1, $2, 'viewer')`,
      [a.id, person.id],
    );
    const me = await h.call('GET', '/me', { cookie });
    expect(me).toMatchObject({ status: 200, body: { id: person.id, email: person.email } });
    expect((me.body as { organisations: unknown[] }).organisations).toHaveLength(2);
    const members = await h.call('GET', `/organisations/${a.id}/members`, { cookie });
    expect(members.status).toBe(200);
    // As a viewer of A the person cannot invite there, though they could in B (as an editor, no).
    const invite = await h.call('POST', `/organisations/${a.id}/invitations`, {
      cookie,
      body: { email: 'someone@example.test', role: 'viewer' },
    });
    expect(invite).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
  });

  it('refuses a session request that changes something from another site', async () => {
    const { cookie } = await h.sessionFor(a.id, 'editor');
    const result = await h.call('POST', '/repositories', {
      cookie,
      headers: { origin: 'https://elsewhere.example' },
      body: { name: 'From elsewhere', slug: 'from-elsewhere' },
    });
    expect(result).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
    const same = await h.call('POST', '/repositories', {
      cookie,
      headers: { origin: 'http://localhost:3000' },
      body: { name: 'From here', slug: `from-here-${randomUUID().slice(0, 8)}` },
    });
    expect(same.status).toBe(201);
  });

  it('security review S-16: a session request that changes something needs an Origin or Referer from APP_URL', async () => {
    const { cookie } = await h.sessionFor(a.id, 'editor');
    const body = () => ({ name: 'Unsigned', slug: `unsigned-${randomUUID().slice(0, 8)}` });
    // Neither header: refused (it was allowed before).
    const neither = await h.call('POST', '/repositories', {
      cookie,
      headers: { origin: '' },
      body: body(),
    });
    expect(neither).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
    // A Referer from the Hub's own pages is enough when there is no Origin.
    const referred = await h.call('POST', '/repositories', {
      cookie,
      headers: { origin: '', referer: 'http://localhost:3000/repositories/new' },
      body: body(),
    });
    expect(referred.status).toBe(201);
    const elsewhere = await h.call('POST', '/repositories', {
      cookie,
      headers: { origin: '', referer: 'https://elsewhere.example/page' },
      body: body(),
    });
    expect(elsewhere).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
    // APP_URL decides, not the address the request reached (an internal one behind a proxy).
    const internal = await h.call('POST', '/repositories', {
      cookie,
      headers: { origin: 'http://10.0.0.5:3000' },
      body: body(),
    });
    expect(internal).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
    // Reads and access tokens are not affected.
    expect((await h.call('GET', '/repositories', { cookie, headers: { origin: '' } })).status).toBe(
      200,
    );
    expect((await h.call('POST', '/repositories', { token: aEditor, body: body() })).status).toBe(
      201,
    );
  });

  it('limits requests per token, with Retry-After, and failed token sign-ins per network address', async () => {
    await resetApiRateLimits();
    const secret = await h.token(a.viewer, ['read']);
    const resolved = await resolveAccessToken(h.db, secret);
    if (!resolved.ok) throw new Error('token did not resolve');
    for (let i = 0; i < API_REQUESTS_PER_TOKEN.max; i += 1)
      await takeTokenRequest(resolved.caller.tokenId);
    const limited = await h.call('GET', '/repositories', { token: secret });
    expect(limited).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(responseIssues(operationById('listRepositories'), 429, limited.body)).toEqual([]);
    // Another token is not affected.
    expect((await h.call('GET', '/repositories', { token: aEditor })).status).toBe(200);

    // Behind one proxy, the address it added (the right-most) is the one counted.
    setTrustedProxyHops(1);
    try {
      const headers = { 'x-forwarded-for': '198.51.100.7, 203.0.113.9' };
      for (let i = 0; i < FAILED_TOKEN_SIGN_INS_PER_ADDRESS.max; i += 1)
        expect(
          (
            await h.call('GET', '/repositories', {
              token: `hub_${'x'.repeat(43)}`,
              headers: { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.9` },
            })
          ).status,
        ).toBe(401);
      const blocked = await h.call('GET', '/repositories', { token: aEditor, headers });
      expect(blocked).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
      const other = await h.call('GET', '/repositories', {
        token: aEditor,
        headers: { 'x-forwarded-for': '203.0.113.10' },
      });
      expect(other.status).toBe(200);
    } finally {
      setTrustedProxyHops(undefined);
      await resetApiRateLimits();
    }
  });

  it('security review S-01: with no trusted proxy, a made-up X-Forwarded-For does not escape the failed token limit', async () => {
    await resetApiRateLimits();
    setTrustedProxyHops(0);
    try {
      for (let i = 0; i < FAILED_TOKEN_SIGN_INS_PER_ADDRESS.max; i += 1)
        expect(
          (
            await h.call('GET', '/repositories', {
              token: `hub_${'y'.repeat(43)}`,
              headers: { 'x-forwarded-for': `198.51.100.${i}` },
            })
          ).status,
        ).toBe(401);
      // Every request counted as the one shared unknown address, whatever header it sent.
      const blocked = await h.call('GET', '/repositories', {
        token: aEditor,
        headers: { 'x-forwarded-for': '192.0.2.200' },
      });
      expect(blocked).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
    } finally {
      setTrustedProxyHops(undefined);
      await resetApiRateLimits();
    }
  });

  it('a browser returning from an app sign-in that was not finished sees a page, not data', async () => {
    const { cookie } = await h.sessionFor(a.id, 'owner');
    const result = await h.call('GET', '/connections/oauth/callback?state=unknown&error=denied', {
      cookie,
    });
    expect(result.status).toBe(200);
    expect(result.headers.get('content-type')).toContain('text/html');
    expect(result.text).toContain('Back to connected apps');
    const signedOut = await h.call('GET', '/connections/oauth/callback?state=unknown');
    expect(signedOut.text).toContain('Please sign in to continue.');
  });
});

describe('acceptance 2: another organisation’s identifiers return "not found"', () => {
  it('every read and write of A’s resources by B gives NOT_FOUND, exactly as a missing id does, and reveals nothing', async () => {
    const { repositoryId, draftId, entryId } = await repositoryWithEntry(aEditor);
    const release = await h.call('POST', `/repositories/${repositoryId}/releases`, {
      token: await h.token(a.approver),
      body: { version: '1.0' },
    });
    const releaseId = (release.body as { id: string }).id;
    const file = await h.call('POST', `/organisations/${a.id}/files`, {
      token: aEditor,
      form: textUpload('Board notes.txt', 'Northwind secret plans'),
    });
    const fileId = (file.body as { id: string }).id;
    const dataset = await h.call('POST', `/organisations/${a.id}/datasets`, {
      token: aEditor,
      form: textUpload('sales.csv', 'Region,Revenue\nNorth,1200\n'),
    });
    const datasetId = (dataset.body as { dataset: { id: string } }).dataset.id;
    const connection = await h.call('POST', `/organisations/${a.id}/connections`, {
      token: aOwner,
      body: {
        connectorId: 'hub-test',
        name: 'Northwind app',
        credentials: { apiKey: 'northwind-1' },
      },
    });
    const connectionId = (connection.body as { connection: { id: string } }).connection.id;
    const agent = await h.call('POST', `/organisations/${a.id}/agents`, {
      token: aOwner,
      body: { name: 'Northwind agent' },
    });
    const agentId = (agent.body as { id: string }).id;
    const token = await createToken(h.db, a.editor, {
      organizationId: a.id,
      name: 'Northwind token',
      scopes: ['read'],
    });
    const change = await createDraft(h.db, a.editor, { repositoryId, title: 'Proposal' });
    await putDraftEntry(h.db, a.editor, {
      repositoryId,
      draftId: change.id,
      entry: { typeId: 'hub.principle', data: { name: 'Stock', statement: 'Stock ties up cash.' } },
    });
    await saveVersion(h.db, a.editor, { repositoryId, draftId: change.id, message: 'Stock' });
    const request = await h.call('POST', `/repositories/${repositoryId}/change-requests`, {
      token: aEditor,
      body: { draftId: change.id, title: 'Stock' },
    });
    const number = (request.body as { number: number }).number;

    const attempts: [string, string, unknown?][] = [
      ['GET', `/repositories/${repositoryId}`],
      ['PATCH', `/repositories/${repositoryId}`, { summary: 'Taken over' }],
      ['PUT', `/repositories/${repositoryId}/visibility`, { visibility: 'public' }],
      ['GET', `/repositories/${repositoryId}/entries`],
      ['GET', `/repositories/${repositoryId}/entries/${entryId}`],
      ['GET', `/repositories/${repositoryId}/entries/${entryId}/history`],
      ['GET', `/repositories/${repositoryId}/versions`],
      ['GET', `/repositories/${repositoryId}/contributors`],
      ['GET', `/repositories/${repositoryId}/drafts`],
      ['GET', `/repositories/${repositoryId}/drafts/${draftId}`],
      ['POST', `/repositories/${repositoryId}/drafts`, {}],
      [
        'PUT',
        `/repositories/${repositoryId}/drafts/${draftId}/entries/${randomUUID()}`,
        principle('Ours'),
      ],
      ['DELETE', `/repositories/${repositoryId}/drafts/${draftId}`],
      ['GET', `/repositories/${repositoryId}/releases`],
      ['GET', `/repositories/${repositoryId}/releases/${releaseId}`],
      ['POST', `/repositories/${repositoryId}/releases`, { version: '9.0' }],
      ['POST', `/repositories/${repositoryId}/forks`, { releaseId, acceptLicence: true }],
      ['GET', `/repositories/${repositoryId}/change-requests/${number}`],
      [
        'POST',
        `/repositories/${repositoryId}/change-requests/${number}/reviews`,
        { decision: 'approve' },
      ],
      ['GET', `/organisations/${a.id}`],
      ['GET', `/organisations/${a.id}/members`],
      ['POST', `/organisations/${a.id}/invitations`, { email: 'x@example.test', role: 'owner' }],
      ['GET', `/organisations/${a.id}/tokens`],
      ['DELETE', `/organisations/${a.id}/tokens/${token.token.id}`],
      ['GET', `/organisations/${a.id}/agents`],
      ['DELETE', `/organisations/${a.id}/agents/${agentId}`],
      ['GET', `/organisations/${a.id}/brain`],
      ['GET', `/organisations/${a.id}/industry-knowledge`],
      ['GET', `/organisations/${a.id}/datasets`],
      ['GET', `/datasets/${datasetId}`],
      ['GET', `/datasets/${datasetId}/versions/1/rows`],
      ['GET', `/files/${fileId}`],
      ['GET', `/files/${fileId}/content`],
      ['GET', `/organisations/${a.id}/connections`],
      ['GET', `/connections/${connectionId}`],
      ['POST', `/connections/${connectionId}/test`],
      ['DELETE', `/connections/${connectionId}`],
    ];
    const secrets = ['Northwind', 'secret plans', 'northwind-1', repositoryId.slice(0, 8)];
    for (const [method, path, body] of attempts) {
      const result = await h.call(method, path, {
        token: bOwner,
        ...(body !== undefined ? { body } : {}),
      });
      expect({
        method,
        path,
        status: result.status,
        code: (result.body as ErrorBody).code,
      }).toEqual({
        method,
        path,
        status: 404,
        code: 'NOT_FOUND',
      });
      for (const secret of secrets) expect(result.text).not.toContain(secret);
      // A missing id looks exactly the same.
      const missing = await h.call(method, path.replaceAll(/[0-9a-f-]{36}/g, randomUUID()), {
        token: bOwner,
        ...(body !== undefined ? { body } : {}),
      });
      expect({ path, status: missing.status, body: missing.body }).toEqual({
        path,
        status: 404,
        body: result.body,
      });
    }
    const upload = await h.call('POST', `/organisations/${a.id}/files`, {
      token: bOwner,
      form: textUpload('Ours.txt', 'Brightwater notes'),
    });
    expect(upload).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });

    // Nothing changed in A: its repository, draft, token and agent are as they were.
    const own = await h.call('GET', `/repositories/${repositoryId}`, { token: aEditor });
    expect((own.body as { summary?: string }).summary).toBeUndefined();
    expect(
      (await h.call('GET', `/repositories/${repositoryId}/drafts/${draftId}`, { token: aEditor }))
        .status,
    ).toBe(200);
    expect((await resolveAccessToken(h.db, token.secret)).ok).toBe(true);
  });
});

describe('acceptance 3: an invalid payload returns the standard error naming the field', () => {
  it('names every field at fault, in the request’s own terms, in the documented error shape', async () => {
    const bad = await h.call('POST', '/repositories', {
      token: aEditor,
      body: { name: '', slug: 'Not A Slug' },
    });
    expect(bad.status).toBe(422);
    const body = bad.body as ErrorBody;
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.message).toBe('Some information is missing or not valid.');
    expect(body.details?.issues?.map((i) => [i.field, i.code])).toEqual([
      ['/name', 'too-short'],
      ['/slug', 'invalid-format'],
    ]);
    for (const issue of body.details!.issues!) expect(issue.message.length).toBeGreaterThan(0);
    expect(responseIssues(operationById('createRepository'), 422, bad.body)).toEqual([]);

    const missing = await h.call('POST', '/repositories', {
      token: aEditor,
      body: { slug: 'abc' },
    });
    expect(missing.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      field: '/name',
      details: { issues: [{ field: '/name', code: 'required' }] },
    });

    // The entry's own fields, checked by the entry type, are named as the request sent them.
    const { repositoryId } = await repositoryWithEntry(aEditor);
    const draft = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
      token: aEditor,
      body: {},
    });
    const draftId = (draft.body as { id: string }).id;
    const entry = await h.call(
      'PUT',
      `/repositories/${repositoryId}/drafts/${draftId}/entries/${randomUUID()}`,
      {
        token: aEditor,
        body: { typeId: 'hub.principle', typeVersion: 1, data: { name: 'No statement' } },
      },
    );
    expect(entry.status).toBe(422);
    expect((entry.body as ErrorBody).details?.issues).toEqual([
      expect.objectContaining({ field: '/data/statement', code: 'required' }),
    ]);
    const basis = await h.call(
      'PUT',
      `/repositories/${repositoryId}/drafts/${draftId}/entries/${randomUUID()}`,
      { token: aEditor, body: { ...principle('A'), basis: 'a guess' } },
    );
    expect((basis.body as ErrorBody).details?.issues?.[0]).toMatchObject({
      field: '/basis',
      code: 'not-an-option',
    });

    const query = await h.call('GET', '/repositories?limit=0', { token: aEditor });
    expect(query.body).toMatchObject({
      field: '/limit',
      details: { issues: [{ field: '/limit' }] },
    });
    const cursor = await h.call('GET', `/organisations/${a.id}/members?cursor=nonsense`, {
      token: aEditor,
    });
    expect(cursor.body).toMatchObject({ code: 'VALIDATION_FAILED', field: '/cursor' });
    const unreadable = await h.call('POST', '/repositories', {
      token: aEditor,
      headers: { 'content-type': 'application/json' },
      form: undefined,
    });
    expect(unreadable.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    const noFile = await h.call('POST', `/organisations/${a.id}/files`, {
      token: aEditor,
      form: new FormData(),
    });
    expect(noFile.body).toMatchObject({ code: 'VALIDATION_FAILED', field: '/file' });
  });
});

describe('acceptance 4: a token cannot act beyond its scope; a revoked token is refused', () => {
  it('a read token reads but cannot write or manage; a write token without read cannot read', async () => {
    const { repositoryId } = await repositoryWithEntry(aEditor);
    const readOnly = await h.token(a.editor, ['read']);
    expect(
      (await h.call('GET', `/repositories/${repositoryId}/entries`, { token: readOnly })).status,
    ).toBe(200);
    const write = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
      token: readOnly,
      body: {},
    });
    expect(write).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
    expect(
      (
        await h.call('POST', '/repositories', {
          token: readOnly,
          body: { name: 'X', slug: 'xx-x' },
        })
      ).status,
    ).toBe(403);
    const manage = await h.call('POST', `/organisations/${a.id}/tokens`, {
      token: readOnly,
      body: { name: 'More', scopes: ['admin'] },
    });
    expect(manage).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
    const organisation = await h.call('POST', '/organisations', {
      token: readOnly,
      body: { name: 'New company', slug: `new-company-${randomUUID().slice(0, 8)}` },
    });
    expect(organisation).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });

    const writeOnly = await h.token(a.editor, ['write']);
    const read = await h.call('GET', `/repositories/${repositoryId}`, { token: writeOnly });
    expect(read).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    const me = await h.call('GET', '/me', { token: writeOnly });
    expect(me).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });

    const denials = await h.owner.query(
      `select action, result from audit_log where actor_id = $1 and result = 'denied' order by id`,
      [a.editor.id],
    );
    expect(denials.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'draft.create',
        'repo.create',
        'token.manage-own',
        'api.createOrganisation',
        'repo.view',
        'api.getMe',
      ]),
    );
  });

  it('a token for an AI agent cannot be given the admin scope', async () => {
    const agent = await h.agent(a);
    const result = await h.call('POST', `/organisations/${a.id}/tokens`, {
      token: aEditor,
      body: { name: 'Agent', scopes: ['read', 'admin'], agentId: agent },
    });
    expect(result.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ field: '/scopes/1', code: 'not-an-option' }] },
    });
  });

  it('a revoked, expired, unknown or malformed token, a removed person’s token and a disabled agent’s token are all refused', async () => {
    const created = await h.call('POST', `/organisations/${a.id}/tokens`, {
      token: aEditor,
      body: { name: 'Soon revoked', scopes: ['read'] },
    });
    const { token, secret } = created.body as { token: { id: string }; secret: string };
    expect((await h.call('GET', '/repositories', { token: secret })).status).toBe(200);
    expect(
      (await h.call('DELETE', `/organisations/${a.id}/tokens/${token.id}`, { token: aEditor }))
        .status,
    ).toBe(204);
    const revoked = await h.call('GET', '/repositories', { token: secret });
    expect(revoked).toMatchObject({ status: 401, body: { code: 'UNAUTHENTICATED' } });
    expect((revoked.body as ErrorBody).message).toContain('revoked');

    const expiring = await createToken(h.db, a.editor, {
      organizationId: a.id,
      name: 'Expiring',
      scopes: ['read'],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await h.owner.query(
      `update access_tokens set expires_at = now() - interval '1 second' where id = $1`,
      [expiring.token.id],
    );
    expect((await h.call('GET', '/repositories', { token: expiring.secret })).status).toBe(401);

    for (const header of [`Bearer hub_${'A'.repeat(43)}`, 'Bearer nonsense', 'Basic abc']) {
      const result = await h.call('GET', '/repositories', { headers: { authorization: header } });
      expect(result).toMatchObject({ status: 401, body: { code: 'UNAUTHENTICATED' } });
    }

    const leaver = await h.member(a.id, 'editor', 'Leaver');
    const leaverToken = await h.token(leaver, ['read']);
    await h.owner.query(`delete from member where user_id = $1`, [leaver.id]);
    expect((await h.call('GET', '/repositories', { token: leaverToken })).status).toBe(401);

    const agent = await h.agent(a);
    const agentToken = await h.token(a.editor, ['read', 'write'], agent);
    expect((await h.call('GET', '/repositories', { token: agentToken })).status).toBe(200);
    expect(
      (await h.call('DELETE', `/organisations/${a.id}/agents/${agent}`, { token: aOwner })).status,
    ).toBe(204);
    expect((await h.call('GET', '/repositories', { token: agentToken })).status).toBe(401);

    const refusals = await h.owner.query(
      `select details->>'reason' as reason from audit_log where action = 'token.use' and org_id = $1`,
      [a.id],
    );
    expect(refusals.rows.map((r) => r.reason)).toEqual(
      expect.arrayContaining(['revoked', 'expired', 'not-a-member']),
    );
  });
});

describe('acceptance 5: actions by an AI agent obey the same review rules as people', () => {
  it('an agent drafts and proposes, but cannot apply, review, accept or release; its person cannot approve its work', async () => {
    const { repositoryId } = await repositoryWithEntry(aEditor, { reviewRequired: true });
    const agent = await h.agent(a);
    const agentToken = await h.token(a.approver, ['read', 'write'], agent);
    const approverToken = await h.token(a.approver);

    const draft = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
      token: agentToken,
      body: { title: 'Suggested by Claude Code' },
    });
    expect(draft.status).toBe(201);
    const draftId = (draft.body as { id: string; ownerUserId: string }).id;
    expect((draft.body as { ownerUserId: string }).ownerUserId).toBe(a.approver.id);
    const put = await h.call(
      'PUT',
      `/repositories/${repositoryId}/drafts/${draftId}/entries/${randomUUID()}`,
      { token: agentToken, body: principle('Review stock monthly') },
    );
    expect(put.status).toBe(200);
    expect(
      (
        await h.call('POST', `/repositories/${repositoryId}/drafts/${draftId}/versions`, {
          token: agentToken,
          body: { message: 'Monthly stock review' },
        })
      ).status,
    ).toBe(201);

    // The review rule: nobody, person or agent, applies changes straight to the main version.
    const agentPublish = await h.call(
      'POST',
      `/repositories/${repositoryId}/drafts/${draftId}/publish`,
      {
        token: agentToken,
      },
    );
    expect(agentPublish).toMatchObject({ status: 409, body: { code: 'REVIEW_REQUIRED' } });
    const personPublish = await h.call(
      'POST',
      `/repositories/${repositoryId}/drafts/${draftId}/publish`,
      { token: approverToken },
    );
    expect(personPublish).toMatchObject({ status: 409, body: { code: 'REVIEW_REQUIRED' } });

    // An agent may write only to drafts its person owns.
    const editorsDraft = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
      token: aEditor,
      body: {},
    });
    const intoOther = await h.call(
      'PUT',
      `/repositories/${repositoryId}/drafts/${(editorsDraft.body as { id: string }).id}/entries/${randomUUID()}`,
      { token: agentToken, body: principle('Not mine') },
    );
    expect(intoOther).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });

    const proposed = await h.call('POST', `/repositories/${repositoryId}/change-requests`, {
      token: agentToken,
      body: { draftId, title: 'Review stock monthly' },
    });
    expect(proposed.status).toBe(201);
    const request = proposed.body as {
      number: number;
      aiProposed: boolean;
      createdBy: { kind: string };
    };
    expect(request).toMatchObject({ aiProposed: true, createdBy: { kind: 'agent' } });
    const base = `/repositories/${repositoryId}/change-requests/${request.number}`;

    const agentReview = await h.call('POST', `${base}/reviews`, {
      token: agentToken,
      body: { decision: 'approve' },
    });
    expect(agentReview).toMatchObject({ status: 403, body: { code: 'AGENT_NOT_ALLOWED' } });
    const ownReview = await h.call('POST', `${base}/reviews`, {
      token: approverToken,
      body: { decision: 'approve' },
    });
    expect(ownReview).toMatchObject({ status: 403, body: { code: 'SELF_APPROVAL_NOT_ALLOWED' } });
    const editorReview = await h.call('POST', `${base}/reviews`, {
      token: aEditor,
      body: { decision: 'approve' },
    });
    expect(editorReview).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });

    const early = await h.call('POST', `${base}/accept`, { token: aOwner, body: {} });
    expect(early).toMatchObject({ status: 409, body: { code: 'APPROVALS_MISSING' } });
    expect(
      (await h.call('POST', `${base}/reviews`, { token: aOwner, body: { decision: 'approve' } }))
        .status,
    ).toBe(201);
    const agentAccept = await h.call('POST', `${base}/accept`, { token: agentToken, body: {} });
    expect(agentAccept).toMatchObject({ status: 403, body: { code: 'AGENT_NOT_ALLOWED' } });
    const agentRelease = await h.call('POST', `/repositories/${repositoryId}/releases`, {
      token: agentToken,
      body: { version: '1.0' },
    });
    expect(agentRelease).toMatchObject({ status: 403, body: { code: 'AGENT_NOT_ALLOWED' } });

    const accepted = await h.call('POST', `${base}/accept`, { token: aOwner, body: {} });
    expect(accepted.status).toBe(200);
    expect((await h.call('GET', base, { token: aOwner })).body).toMatchObject({ status: 'merged' });

    const agentRows = await h.owner.query(
      `select action, result, on_behalf_of from audit_log where actor_id = $1 order by id`,
      [agent],
    );
    expect(agentRows.rows).toEqual(
      expect.arrayContaining([
        { action: 'cr.create', result: 'allowed', on_behalf_of: a.approver.id },
        { action: 'cr.review', result: 'denied', on_behalf_of: a.approver.id },
        { action: 'cr.merge', result: 'denied', on_behalf_of: a.approver.id },
      ]),
    );
  });
});

describe('change request 018: what the API mapping found in C9', () => {
  it('getVersion takes a version id, main or a release number, as the document says', async () => {
    const parameter = operationById('getVersion').parameters.find((p) => p.name === 'versionId');
    expect(parameter?.schema).not.toHaveProperty('format');
    const { repositoryId } = await repositoryWithEntry(aEditor);
    const main = await h.call('GET', `/repositories/${repositoryId}/versions/main`, {
      token: aEditor,
    });
    expect(main.status).toBe(200);
    const id = (main.body as { id: string }).id;
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    const byId = await h.call('GET', `/repositories/${repositoryId}/versions/${id}`, {
      token: aEditor,
    });
    expect(byId).toMatchObject({ status: 200, body: { id } });
    await h.call('POST', `/repositories/${repositoryId}/releases`, {
      token: aOwner,
      body: { version: '1.0' },
    });
    const release = await h.call('GET', `/repositories/${repositoryId}/versions/1.0`, {
      token: aEditor,
    });
    expect(release).toMatchObject({ status: 200, body: { id } });
    expect(responseIssues(operationById('getVersion'), 200, release.body)).toEqual([]);
  });

  it('completeOAuth documents its page for every outcome, and no 400', () => {
    const operation = apiDocument().document.paths['/connections/oauth/callback']!.get as {
      responses: Record<string, { description?: string }>;
    };
    expect(Object.keys(operation.responses).sort()).toEqual(['200', '422', '429', '500']);
    expect(operation.responses['200']!.description).toBe('Connected, or why not, as a page');
  });

  it('publishDraft takes the main version seen and a resolution for each overlap, so a program can apply a draft after main moved', async () => {
    const { repositoryId, entryId } = await repositoryWithEntry(aEditor);
    const main = (
      await h.call('GET', `/repositories/${repositoryId}/versions/main`, { token: aEditor })
    ).body as { id: string };
    // Two drafts change the same statement differently.
    const drafts: string[] = [];
    for (const statement of ['Cash first, always.', 'Cash before margin.']) {
      const draft = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
        token: aEditor,
        body: {},
      });
      const draftId = (draft.body as { id: string }).id;
      await h.call('PUT', `/repositories/${repositoryId}/drafts/${draftId}/entries/${entryId}`, {
        token: aEditor,
        body: {
          ...principle('Cash before profit'),
          data: { name: 'Cash before profit', statement },
        },
      });
      await h.call('POST', `/repositories/${repositoryId}/drafts/${draftId}/versions`, {
        token: aEditor,
        body: { message: statement },
      });
      drafts.push(draftId);
    }
    const publish = (draftId: string, body?: unknown) =>
      h.call('POST', `/repositories/${repositoryId}/drafts/${draftId}/publish`, {
        token: aEditor,
        ...(body !== undefined ? { body } : {}),
      });
    expect((await publish(drafts[0]!, { expectedMainVersionId: main.id })).status).toBe(200);

    // The main version has moved: the version the caller saw is stale.
    const stale = await publish(drafts[1]!, { expectedMainVersionId: main.id });
    expect(stale).toMatchObject({ status: 409, body: { code: 'CONFLICT_STALE' } });
    // Without resolutions, the overlap is listed.
    const conflicted = await publish(drafts[1]!);
    expect(conflicted).toMatchObject({ status: 409, body: { code: 'MERGE_CONFLICTS' } });
    const conflicts = (conflicted.body as { details: { conflicts: { id: string }[] } }).details
      .conflicts;
    expect(conflicts.length).toBeGreaterThan(0);
    // With a resolution for each, the draft is applied, with the caller's message.
    const applied = await publish(drafts[1]!, {
      resolutions: conflicts.map((c) => ({ conflictId: c.id, choice: 'theirs' })),
      message: 'Took the newer wording',
    });
    expect(applied).toMatchObject({ status: 200, body: { message: 'Took the newer wording' } });
    expect(responseIssues(operationById('publishDraft'), 200, applied.body)).toEqual([]);
    const entry = await h.call('GET', `/repositories/${repositoryId}/entries/${entryId}`, {
      token: aEditor,
    });
    expect((entry.body as { data: { statement: string } }).data.statement).toBe(
      'Cash before margin.',
    );
    // A body that is not the documented one is refused, naming the field.
    const bad = await publish(drafts[0]!, { resolutions: [{ choice: 'sideways' }] });
    expect(bad.status).toBe(422);
  });

  it('documents Token.userId, ContributionRequest.expectedContentId and the upload fields that are used', async () => {
    const schemas = apiDocument().document.components.schemas as unknown as Record<
      string,
      { properties: Record<string, unknown> }
    >;
    expect(schemas.Token!.properties).toHaveProperty('userId');
    expect(schemas.ContributionRequest!.properties).toHaveProperty('expectedContentId');
    expect(schemas.ContributionPreview!.properties).toHaveProperty('contentId');
    expect(Object.keys(schemas.Upload!.properties).sort()).toEqual(['file', 'name']);
    expect(Object.keys(schemas.DatasetVersionUpload!.properties).sort()).toEqual([
      'columns',
      'file',
    ]);
    const uploadVersion = operationById('uploadDatasetVersion').body!.schema as { $ref: string };
    expect(uploadVersion.$ref).toBe('#/components/schemas/DatasetVersionUpload');

    // Owners see whose each token is.
    const tokens = await h.call('GET', `/organisations/${a.id}/tokens`, { token: aOwner });
    const items = (tokens.body as { items: { userId?: string }[] }).items;
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.userId).toEqual(expect.any(String));
    expect(items.map((i) => i.userId)).toEqual(expect.arrayContaining([a.owner.id, a.editor.id]));
  });
});

describe('change request 020: documents and entries with provenance', () => {
  it("listFiles lists the organisation's documents newest first, a page at a time, and nothing to anyone else", async () => {
    const uploaded: string[] = [];
    for (const name of ['First notes.txt', 'Second notes.txt']) {
      const result = await h.call('POST', `/organisations/${a.id}/files`, {
        token: aEditor,
        form: textUpload(name, `${name}: what we know.`),
      });
      expect(result.status).toBe(201);
      uploaded.push((result.body as { id: string }).id);
    }
    // A dataset's spreadsheet is stored as a file too, but is not a document.
    const dataset = await h.call('POST', `/organisations/${a.id}/datasets`, {
      token: aEditor,
      form: textUpload('sales.csv', 'Region,Revenue\nNorth,1200\n', { name: 'Sales' }),
    });
    expect(dataset.status).toBe(201);

    const first = await h.call('GET', `/organisations/${a.id}/files?limit=1`, { token: aEditor });
    expect(first.status).toBe(200);
    expect(responseIssues(operationById('listFiles'), 200, first.body)).toEqual([]);
    const page = first.body as { items: { id: string; name: string }[]; nextCursor?: string };
    expect(page.items.map((f) => f.id)).toEqual([uploaded[1]]);
    expect(page.nextCursor).toEqual(expect.any(String));
    const all = await h.call('GET', `/organisations/${a.id}/files?limit=200`, { token: aEditor });
    const names = (all.body as { items: { id: string; name: string }[] }).items;
    expect(names.slice(0, 2).map((f) => f.id)).toEqual([uploaded[1], uploaded[0]]);
    expect(names.some((f) => f.name === 'sales.csv')).toBe(false);
    const second = await h.call(
      'GET',
      `/organisations/${a.id}/files?limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`,
      { token: aEditor },
    );
    expect((second.body as { items: { id: string }[] }).items.map((f) => f.id)).toEqual([
      uploaded[0],
    ]);

    // Another organisation's documents are not found; a cursor that is not one is refused.
    const outside = await h.call('GET', `/organisations/${a.id}/files`, { token: bOwner });
    expect(outside).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    const bad = await h.call('GET', `/organisations/${a.id}/files?cursor=nonsense`, {
      token: aEditor,
    });
    expect(bad).toMatchObject({ status: 422, body: { field: '/cursor' } });
  });

  it('listEntries with withProvenance gives each entry its basis and sources, as getEntry does', async () => {
    const { repositoryId, entryId } = await repositoryWithEntry(aEditor);
    const listed = await h.call(
      'GET',
      `/repositories/${repositoryId}/entries?withProvenance=true&withAuthorship=true`,
      { token: aEditor },
    );
    expect(listed.status).toBe(200);
    expect(responseIssues(operationById('listEntries'), 200, listed.body)).toEqual([]);
    const [item] = (listed.body as { items: Record<string, unknown>[] }).items;
    const single = (
      await h.call('GET', `/repositories/${repositoryId}/entries/${entryId}`, { token: aEditor })
    ).body as Record<string, unknown>;
    expect(item).toMatchObject({ id: entryId, basis: single.basis, sources: single.sources });
    expect(item).not.toHaveProperty('provenance');
    // Without it, the list is as before.
    const plain = await h.call('GET', `/repositories/${repositoryId}/entries`, { token: aEditor });
    expect((plain.body as { items: Record<string, unknown>[] }).items[0]).not.toHaveProperty(
      'basis',
    );
  });
});

describe('change request 022: capturing expertise through the API', () => {
  const ANSWER =
    'When a customer asks for a discount above 10%, the sales director must approve it.';
  const RULE = {
    name: 'Approve large discounts',
    when: 'A customer asks for a discount above 10%.',
    then: 'The sales director approves it.',
  };

  /** A playbook of A with an interview the editor started and answered, through the API. */
  async function interview(token = aEditor) {
    const repository = await h.call('POST', '/repositories', {
      token: aOwner,
      body: { name: 'Discount approvals', slug: `discounts-${randomUUID().slice(0, 8)}` },
    });
    const repositoryId = (repository.body as { id: string }).id;
    const session = await h.call('POST', `/repositories/${repositoryId}/capture-sessions`, {
      token,
    });
    expect(session.status).toBe(201);
    const sessionId = (session.body as { id: string }).id;
    const answered = await h.call('POST', `/capture-sessions/${sessionId}/answers`, {
      token,
      body: { questionKey: 'decisions', answer: ANSWER },
    });
    expect(answered.status).toBe(201);
    const answerId = (answered.body as { answers: { id: string }[] }).answers[0]!.id;
    return { repositoryId, sessionId, answerId };
  }

  it('without AI, organising is 503 AI_NOT_CONNECTED as documented, and entries written by hand reach the draft', async () => {
    const { sessionId, answerId } = await interview();
    // No gateway registered in this process: refused, nothing logged.
    const offline = await h.call('POST', `/capture-sessions/${sessionId}/extract`, {
      token: aEditor,
    });
    expect(offline).toMatchObject({ status: 503, body: { code: 'AI_NOT_CONNECTED' } });
    expect(responseIssues(operationById('extractProposals'), 503, offline.body)).toEqual([]);
    const before = await h.owner.query(
      `select status from ai_calls where actor_id = $1 and purpose = 'authoring.extract'`,
      [a.editor.id],
    );
    // With the gateway the server registers at start-up and no key: refused the same way, logged.
    setAiGateway(createAiGateway());
    try {
      const logged = await h.call('POST', `/capture-sessions/${sessionId}/extract`, {
        token: aEditor,
      });
      expect(logged).toMatchObject({ status: 503, body: { code: 'AI_NOT_CONNECTED' } });
    } finally {
      setAiGateway(undefined);
    }
    const after = await h.owner.query(
      `select status from ai_calls where actor_id = $1 and purpose = 'authoring.extract'`,
      [a.editor.id],
    );
    expect(after.rows.length - before.rows.length).toBe(1);
    expect(after.rows.map((r) => r.status)).toContain('not-connected');
    const none = await h.call('GET', `/capture-sessions/${sessionId}/proposals`, {
      token: aEditor,
    });
    expect(none.body).toEqual({ items: [] });

    // Written by hand: checked against its type, field by field, in the request's terms.
    const bad = await h.call('POST', `/capture-sessions/${sessionId}/written-entries`, {
      token: aEditor,
      body: { typeId: 'hub.decision-rule', data: { name: RULE.name }, answerIds: [answerId] },
    });
    expect(bad.status).toBe(422);
    expect((bad.body as ErrorBody).details?.issues?.map((i) => i.field).sort()).toEqual([
      '/data/then',
      '/data/when',
    ]);
    const written = await h.call('POST', `/capture-sessions/${sessionId}/written-entries`, {
      token: aEditor,
      body: { typeId: 'hub.decision-rule', data: RULE, answerIds: [answerId] },
    });
    expect(written).toMatchObject({ status: 201, body: { manual: true } });
    const proposalId = (written.body as { id: string }).id;
    const draft = await h.call(
      'POST',
      `/capture-sessions/${sessionId}/proposals/${proposalId}/draft`,
      { token: aEditor },
    );
    expect(draft.status).toBe(201);
    expect(responseIssues(operationById('createDraftFromProposal'), 201, draft.body)).toEqual([]);
    expect((draft.body as { entries: { title: string }[] }).entries.map((e) => e.title)).toEqual([
      RULE.name,
    ]);
  });

  it('another organisation gets NOT_FOUND from every authoring operation, and reveals nothing', async () => {
    const { repositoryId, sessionId, answerId } = await interview();
    const written = await h.call('POST', `/capture-sessions/${sessionId}/written-entries`, {
      token: aEditor,
      body: { typeId: 'hub.decision-rule', data: RULE, answerIds: [answerId] },
    });
    const proposalId = (written.body as { id: string }).id;
    const itemId = (written.body as { items: { id: string }[] }).items[0]!.id;
    const requests: [string, string, unknown?][] = [
      ['GET', `/repositories/${repositoryId}/capture-sessions`],
      ['POST', `/repositories/${repositoryId}/capture-sessions`],
      ['GET', `/capture-sessions/${sessionId}`],
      ['POST', `/capture-sessions/${sessionId}/answers`, { questionKey: 'steps', answer: 'x' }],
      ['POST', `/capture-sessions/${sessionId}/materials`, { fileId: randomUUID() }],
      ['POST', `/capture-sessions/${sessionId}/extract`],
      ['GET', `/capture-sessions/${sessionId}/proposals`],
      ['GET', `/capture-sessions/${sessionId}/proposals/${proposalId}`],
      [
        'PATCH',
        `/capture-sessions/${sessionId}/proposals/${proposalId}/items/${itemId}`,
        { decision: 'rejected' },
      ],
      ['POST', `/capture-sessions/${sessionId}/proposals/${proposalId}/accept-cited`],
      [
        'POST',
        `/capture-sessions/${sessionId}/written-entries`,
        { typeId: 'hub.decision-rule', data: RULE },
      ],
      ['POST', `/capture-sessions/${sessionId}/proposals/${proposalId}/draft`],
    ];
    for (const [method, path, body] of requests) {
      const result = await h.call(method, path, {
        token: bOwner,
        ...(body !== undefined ? { body } : {}),
      });
      expect({ path, status: result.status, code: (result.body as ErrorBody).code }).toEqual({
        path,
        status: 404,
        code: 'NOT_FOUND',
      });
      expect(JSON.stringify(result.body)).not.toContain('discount');
    }
    // A's interview is unchanged.
    const session = await h.call('GET', `/capture-sessions/${sessionId}`, { token: aEditor });
    expect((session.body as { answers: unknown[] }).answers).toHaveLength(1);
  });

  it('a read token reads an interview but cannot change it or put its entries into a draft', async () => {
    const { repositoryId, sessionId, answerId } = await interview();
    const written = await h.call('POST', `/capture-sessions/${sessionId}/written-entries`, {
      token: aEditor,
      body: { typeId: 'hub.decision-rule', data: RULE, answerIds: [answerId] },
    });
    const proposalId = (written.body as { id: string }).id;
    const readOnly = await h.token(a.editor, ['read']);
    const read = await h.call('GET', `/capture-sessions/${sessionId}`, { token: readOnly });
    expect(read.status).toBe(200);
    const writes: [string, string, unknown?][] = [
      ['POST', `/capture-sessions/${sessionId}/answers`, { questionKey: 'steps', answer: 'x' }],
      [
        'POST',
        `/capture-sessions/${sessionId}/written-entries`,
        { typeId: 'hub.decision-rule', data: RULE },
      ],
      ['POST', `/capture-sessions/${sessionId}/proposals/${proposalId}/accept-cited`],
      ['POST', `/capture-sessions/${sessionId}/proposals/${proposalId}/draft`],
    ];
    for (const [method, path, body] of writes) {
      const result = await h.call(method, path, {
        token: readOnly,
        ...(body !== undefined ? { body } : {}),
      });
      expect({ path, status: result.status }).toEqual({ path, status: 403 });
    }
    // No draft was made for the read token.
    const drafts = await h.call('GET', `/repositories/${repositoryId}/drafts`, { token: aEditor });
    expect((drafts.body as { items: unknown[] }).items).toEqual([]);
  });
});

describe('WP-25: adapting a fork through the API', () => {
  /** A public playbook of A with an essential data requirement, released, and B's fork of it. */
  async function forkOfPlaybook() {
    const repository = await createRepository(h.db, a.owner, {
      name: 'Cash playbook',
      slug: `cash-${randomUUID().slice(0, 8)}`,
      visibility: 'public',
    });
    const draft = await createDraft(h.db, a.editor, {
      repositoryId: repository.id,
      title: 'Needs',
    });
    const requirement = await putDraftEntry(h.db, a.editor, {
      repositoryId: repository.id,
      draftId: draft.id,
      entry: {
        typeId: 'hub.data-requirement',
        data: {
          name: 'Monthly revenue',
          description: 'Revenue each month.',
          dataKind: 'number',
          essential: true,
        },
      },
    });
    const parameter = await putDraftEntry(h.db, a.editor, {
      repositoryId: repository.id,
      draftId: draft.id,
      entry: {
        typeId: 'hub.parameter',
        data: { name: 'Target margin', description: 'The margin to aim for.', valueKind: 'number' },
      },
    });
    await saveVersion(h.db, a.editor, {
      repositoryId: repository.id,
      draftId: draft.id,
      message: 'Needs',
    });
    await publishDraft(h.db, a.editor, { repositoryId: repository.id, draftId: draft.id });
    const release = await createRelease(h.db, a.owner, {
      repositoryId: repository.id,
      version: '1.0',
    });
    const fork = await forkRepository(h.db, b.editor, {
      repositoryId: repository.id,
      releaseId: release.id,
      acceptLicence: true,
    });
    return {
      forkId: fork.id,
      requirementId: requirement.entryId,
      parameterId: parameter.entryId,
    };
  }

  /** A dataset of B with a revenue column, uploaded through the API. */
  async function datasetOfB() {
    const form = textUpload('revenue.csv', 'Month,Revenue\n2026-10,1200\n');
    form.set('name', 'Revenue');
    const created = await h.call('POST', `/organisations/${b.id}/datasets`, {
      token: await h.token(b.editor),
      form,
    });
    expect(created.status).toBe(201);
    return (created.body as { dataset: { id: string } }).dataset.id;
  }

  it('another organisation gets NOT_FOUND from every adaptation operation, and learns nothing', async () => {
    const { forkId, requirementId, parameterId } = await forkOfPlaybook();
    const calls: [string, string, unknown?][] = [
      ['GET', `/repositories/${forkId}/adaptation`],
      ['GET', `/repositories/${forkId}/adaptation?draftId=${randomUUID()}`],
      ['PUT', `/repositories/${forkId}/adaptation/parameters/${parameterId}`, { number: 30 }],
      ['DELETE', `/repositories/${forkId}/adaptation/parameters/${parameterId}`],
      ['POST', `/repositories/${forkId}/change-requests/1/customisations/${parameterId}/decline`],
      [
        'PUT',
        `/repositories/${forkId}/adaptation/links/${requirementId}`,
        { source: { kind: 'dataset-column', datasetId: randomUUID(), column: 'revenue' } },
      ],
      ['DELETE', `/repositories/${forkId}/adaptation/links/${requirementId}`],
      ['POST', `/repositories/${forkId}/adaptation/proposals`, { scope: 'all' }],
    ];
    for (const token of [aOwner, aEditor])
      for (const [method, path, body] of calls) {
        const result = await h.call(method, path, {
          token,
          ...(body !== undefined ? { body } : {}),
        });
        expect({ path, status: result.status, body: result.body }).toEqual({
          path,
          status: 404,
          body: { code: 'NOT_FOUND', message: 'We could not find that.' },
        });
      }
  });

  it('without AI, proposing is 503 AI_NOT_CONNECTED and the fork is adapted by hand; tokens and agents keep their limits', async () => {
    const { forkId, requirementId } = await forkOfPlaybook();
    const datasetId = await datasetOfB();
    const bEditor = await h.token(b.editor);
    const offline = await h.call('POST', `/repositories/${forkId}/adaptation/proposals`, {
      token: bEditor,
      body: { scope: 'parameters' },
    });
    expect(offline).toMatchObject({ status: 503, body: { code: 'AI_NOT_CONNECTED' } });

    const link = { source: { kind: 'dataset-column', datasetId, column: 'revenue' } };
    const path = `/repositories/${forkId}/adaptation/links/${requirementId}`;
    // A read token reads the adaptation but cannot link; a viewer cannot link at all.
    const readOnly = await h.token(b.editor, ['read']);
    const read = await h.call('GET', `/repositories/${forkId}/adaptation`, { token: readOnly });
    expect(read.status).toBe(200);
    expect(responseIssues(operationById('getAdaptation'), 200, read.body)).toEqual([]);
    expect((await h.call('PUT', path, { token: readOnly, body: link })).status).toBe(403);
    const viewer = await h.token(b.viewer);
    expect((await h.call('PUT', path, { token: viewer, body: link })).status).toBe(403);
    // A column the dataset does not have is refused at its field.
    const wrong = await h.call('PUT', path, {
      token: bEditor,
      body: { source: { kind: 'dataset-column', datasetId, column: 'margin' } },
    });
    expect(wrong).toMatchObject({
      status: 422,
      body: { code: 'VALIDATION_FAILED', field: '/source' },
    });
    // An agent must name a draft it owns; there, its link waits for a person.
    const agentId = await h.agent(b);
    const agentToken = await h.token(b.owner, ['read', 'write'], agentId);
    const refused = await h.call('PUT', path, { token: agentToken, body: link });
    expect(refused).toMatchObject({ status: 403, body: { code: 'AGENT_NOT_ALLOWED' } });
    const draft = await h.call('POST', `/repositories/${forkId}/drafts`, {
      token: agentToken,
      body: { title: 'Agent links' },
    });
    const draftId = (draft.body as { id: string }).id;
    const drafted = await h.call('PUT', `${path}?draftId=${draftId}`, {
      token: agentToken,
      body: link,
    });
    expect(drafted).toMatchObject({ status: 200, body: { basis: 'assumption' } });

    // A person links to the main version: the gap closes.
    const linked = await h.call('PUT', path, { token: bEditor, body: link });
    expect(linked).toMatchObject({
      status: 200,
      body: { typeId: 'hub.data-link', basis: 'verified-fact' },
    });
    expect(responseIssues(operationById('linkRequirement'), 200, linked.body)).toEqual([]);
    const adaptation = await h.call('GET', `/repositories/${forkId}/adaptation`, {
      token: viewer,
    });
    expect(adaptation.body).toMatchObject({
      requirements: [{ entryId: requirementId, linked: true }],
      gaps: [],
    });
    const removed = await h.call('DELETE', path, { token: bEditor });
    expect(removed.status).toBe(204);
    const again = await h.call('GET', `/repositories/${forkId}/adaptation`, { token: viewer });
    expect((again.body as { gaps: { entryId: string }[] }).gaps).toEqual([
      expect.objectContaining({ entryId: requirementId, essential: true }),
    ]);
  });

  it('the MCP tools C9 lists for adaptation each call one mapped adaptation operation', () => {
    const { tools } = JSON.parse(readFileSync(API_FILES.mcpTools, 'utf8')) as {
      tools: { name: string; operationId: string; access: string }[];
    };
    const operations = new Set(Object.keys(adaptationOperations));
    const listed = tools.filter((t) => operations.has(t.operationId));
    expect(Object.fromEntries(listed.map((t) => [t.name, t.operationId]))).toEqual(
      ADAPTATION_MCP_TOOLS,
    );
    expect(listed.map((t) => [t.name, t.access])).toEqual([
      ['get_adaptation', 'read'],
      ['link_requirement', 'write'],
      ['set_parameter_value', 'write'],
      ['propose_customisations', 'write'],
    ]);
  });

  it('change request 026: an agent reads its own draft, and the AI errors and fields are documented', async () => {
    const { forkId, requirementId } = await forkOfPlaybook();
    const datasetId = await datasetOfB();
    const agentId = await h.agent(b);
    const agentToken = await h.token(b.owner, ['read', 'write'], agentId);
    const draft = await h.call('POST', `/repositories/${forkId}/drafts`, {
      token: agentToken,
      body: { title: 'Agent links' },
    });
    const draftId = (draft.body as { id: string }).id;
    const link = { source: { kind: 'dataset-column', datasetId, column: 'revenue' } };
    const linked = await h.call(
      'PUT',
      `/repositories/${forkId}/adaptation/links/${requirementId}?draftId=${draftId}`,
      { token: agentToken, body: link },
    );
    expect(linked.status).toBe(200);
    // A: the agent sees the gap its draft closes; the main version still has it.
    const inDraft = await h.call('GET', `/repositories/${forkId}/adaptation?draftId=${draftId}`, {
      token: agentToken,
    });
    expect(inDraft).toMatchObject({
      status: 200,
      body: { draftId, requirements: [{ entryId: requirementId, linked: true }], gaps: [] },
    });
    expect(responseIssues(operationById('getAdaptation'), 200, inDraft.body)).toEqual([]);
    const main = await h.call('GET', `/repositories/${forkId}/adaptation`, { token: agentToken });
    expect(main.body).toMatchObject({
      requirements: [{ entryId: requirementId, linked: false, status: 'not-linked' }],
    });
    expect((main.body as { draftId?: string }).draftId).toBeUndefined();
    // C: the fields programs rely on, as documented; industry.company is null, not left out.
    expect(main.body).toMatchObject({
      versionId: expect.any(String),
      status: 'in-progress',
      industry: { company: null, fits: null },
      gaps: [{ entryId: requirementId, reason: 'not-linked', message: expect.any(String) }],
    });
    // B: without a model, proposing is 503 as documented (and 502 is documented beside it).
    const offline = await h.call('POST', `/repositories/${forkId}/adaptation/proposals`, {
      token: await h.token(b.editor),
      body: {},
    });
    expect(offline.status).toBe(503);
    const propose = operationById('proposeCustomisations');
    expect(responseIssues(propose, 503, offline.body)).toEqual([]);
    expect(propose.responses.has(502)).toBe(true);
  });

  it('change request 029: settings through the API follow the same rules as the screen', async () => {
    const { forkId, parameterId } = await forkOfPlaybook();
    const path = `/repositories/${forkId}/adaptation/parameters/${parameterId}`;
    const operation = operationById('setParameterValue');
    const bEditor = await h.token(b.editor);
    const set = await h.call('PUT', path, {
      token: bEditor,
      body: { number: 32, rationale: 'Agreed with the board.' },
    });
    expect(set).toMatchObject({
      status: 200,
      body: {
        typeId: 'hub.parameter-value',
        companyPrivate: true,
        basis: 'verified-fact',
        data: { parameter: { entryId: parameterId }, number: 32 },
      },
    });
    expect(responseIssues(operation, 200, set.body)).toEqual([]);
    const settingId = (set.body as { id: string }).id;
    const adaptation = await h.call('GET', `/repositories/${forkId}/adaptation`, {
      token: bEditor,
    });
    expect(adaptation.body).toMatchObject({
      parameters: [{ entryId: parameterId, set: true, value: { id: settingId } }],
    });
    // A value of the wrong kind is refused at the body's own fields.
    const wrong = await h.call('PUT', path, { token: bEditor, body: { text: 'High' } });
    expect(wrong).toMatchObject({ status: 422, body: { code: 'VALIDATION_FAILED' } });
    expect((wrong.body as ErrorBody).details!.issues!.map((i) => [i.field, i.code])).toEqual([
      ['/text', 'unknown-field'],
      ['/number', 'required'],
    ]);
    // A read token and a viewer cannot choose settings; an agent must name its draft.
    const readOnly = await h.token(b.editor, ['read']);
    expect((await h.call('PUT', path, { token: readOnly, body: { number: 1 } })).status).toBe(403);
    const viewer = await h.token(b.viewer);
    expect((await h.call('PUT', path, { token: viewer, body: { number: 1 } })).status).toBe(403);
    const agentToken = await h.token(b.owner, ['read', 'write'], await h.agent(b));
    const refused = await h.call('PUT', path, { token: agentToken, body: { number: 1 } });
    expect(refused).toMatchObject({ status: 403, body: { code: 'AGENT_NOT_ALLOWED' } });
    const draft = await h.call('POST', `/repositories/${forkId}/drafts`, {
      token: agentToken,
      body: { title: 'Agent settings' },
    });
    const draftId = (draft.body as { id: string }).id;
    const drafted = await h.call('PUT', path, { token: agentToken, body: { draftId, number: 28 } });
    expect(drafted).toMatchObject({ status: 200, body: { basis: 'assumption' } });
    const clearedInDraft = await h.call('DELETE', `${path}?draftId=${draftId}`, {
      token: agentToken,
    });
    expect(clearedInDraft.status).toBe(204);
    // A person clears the main version's setting; clearing again is NOT_FOUND.
    expect((await h.call('DELETE', path, { token: bEditor })).status).toBe(204);
    expect((await h.call('DELETE', path, { token: bEditor })).status).toBe(404);
    // Declining needs an AI proposal: a change request that is none has no customisations.
    const decline = await h.call(
      'POST',
      `/repositories/${forkId}/change-requests/1/customisations/${parameterId}/decline`,
      { token: bEditor },
    );
    expect(decline.status).toBe(404);
  });
});

describe('WP-28: asking questions through the API', () => {
  const askBody = (repositoryId: string, question: string, kind = 'repository') => ({
    scope: { kind, repositoryId },
    question,
  });

  it('another organisation gets NOT_FOUND asking a private repository or Company Brain, and learns nothing', async () => {
    const { repositoryId } = await repositoryWithEntry(aOwner);
    const brain = await h.call('GET', `/organisations/${a.id}/brain`, { token: aOwner });
    expect(brain.status).toBe(200);
    const brainId = (brain.body as { repository: { id: string } }).repository.id;
    const notFound = { code: 'NOT_FOUND', message: 'We could not find that.' };
    for (const body of [
      askBody(repositoryId, 'Cash before profit'),
      askBody(brainId, 'Cash before profit', 'brain'),
      askBody(brainId, 'Cash before profit'),
      askBody(randomUUID(), 'Cash before profit'),
    ]) {
      const result = await h.call('POST', '/answers', { token: bOwner, body });
      expect({ status: result.status, body: result.body }).toEqual({ status: 404, body: notFound });
    }
  });

  it('without AI the answer is the matching entries with links; with a model, a read token still gets only those', async () => {
    const { repositoryId, entryId } = await repositoryWithEntry(aOwner);
    const operation = operationById('askQuestion');
    const plain = await h.call('POST', '/answers', {
      token: aEditor,
      body: askBody(repositoryId, 'Why cash before profit?'),
    });
    expect(plain.status).toBe(200);
    expect(responseIssues(operation, 200, plain.body)).toEqual([]);
    const statement = (plain.body as { statements: Record<string, unknown>[] }).statements[0]!;
    expect(plain.body).toMatchObject({ insufficient: false, aiUsed: false });
    expect(statement).toMatchObject({
      text: 'Cash before profit',
      sources: [{ kind: 'entry', repositoryId, entryId }],
    });
    const commitId = (statement.sources as { commitId: string }[])[0]!.commitId;
    expect(statement.resolvedSources).toEqual([
      expect.objectContaining({
        accessible: true,
        href: `/repositories/${repositoryId}/entries/${entryId}?at=${commitId}`,
      }),
    ]);
    // The link's version reads back through the API as the entry cited.
    const opened = await h.call(
      'GET',
      `/repositories/${repositoryId}/entries/${entryId}?at=${commitId}`,
      { token: aEditor },
    );
    expect(opened).toMatchObject({ status: 200, body: { id: entryId } });

    // Nothing matching: not enough information, said in plain words.
    const nothing = await h.call('POST', '/answers', {
      token: aEditor,
      body: askBody(repositoryId, 'Which warehouse is in Leeds?'),
    });
    expect(nothing).toMatchObject({
      status: 200,
      body: { statements: [], insufficient: true, message: expect.stringContaining('Not enough') },
    });
    expect(responseIssues(operation, 200, nothing.body)).toEqual([]);

    // An empty question is refused at its field.
    const empty = await h.call('POST', '/answers', {
      token: aEditor,
      body: askBody(repositoryId, ''),
    });
    expect(empty).toMatchObject({ body: { code: 'VALIDATION_FAILED' } });
    expect(JSON.stringify(empty.body)).toContain('/question');

    // With a model: a person's token gets the model's cited statements; a read token does not
    // reach the model at all.
    const provider = new ScriptedProvider().queue(ANSWER_PURPOSE, {
      output: {
        statements: [{ text: 'Fix the cash cycle before profit.', citations: ['source-1'] }],
      },
    });
    setAiGateway(createAiGateway({ provider }));
    try {
      const cited = await h.call('POST', '/answers', {
        token: aEditor,
        body: askBody(repositoryId, 'Why cash before profit?'),
      });
      expect(cited).toMatchObject({
        status: 200,
        body: {
          aiUsed: true,
          statements: [
            { text: 'Fix the cash cycle before profit.', sources: [{ repositoryId, entryId }] },
          ],
        },
      });
      expect(responseIssues(operation, 200, cited.body)).toEqual([]);
      const readOnly = await h.token(a.editor, ['read']);
      const read = await h.call('POST', '/answers', {
        token: readOnly,
        body: askBody(repositoryId, 'Why cash before profit?'),
      });
      expect(read).toMatchObject({ status: 200, body: { aiUsed: false } });
      expect(provider.requests).toHaveLength(1);
    } finally {
      setAiGateway(undefined);
    }
  });

  it('the MCP tool C9 lists for answers calls the mapped operation', () => {
    const { tools } = JSON.parse(readFileSync(API_FILES.mcpTools, 'utf8')) as {
      tools: { name: string; operationId: string; access: string }[];
    };
    const operations = new Set(Object.keys(answerOperations));
    const listed = tools.filter((t) => operations.has(t.operationId));
    expect(Object.fromEntries(listed.map((t) => [t.name, t.operationId]))).toEqual(
      ANSWER_MCP_TOOLS,
    );
    expect(listed.map((t) => [t.name, t.access])).toEqual([
      ['ask_question', 'read'],
      ['get_answer', 'read'],
    ]);
  });

  it('change request 030: a model answering in the wrong format is 502 as documented; an answer is read again by its asker only', async () => {
    const { repositoryId } = await repositoryWithEntry(aOwner);
    const operation = operationById('askQuestion');
    // A: 502 is documented; 503 never happens, since without a model the entries are the answer.
    expect(operation.responses.has(503)).toBe(false);
    setAiGateway(
      createAiGateway({
        provider: new ScriptedProvider().queue(
          ANSWER_PURPOSE,
          { text: 'Not the answer format.' },
          { text: 'Still not it.' },
        ),
      }),
    );
    try {
      const invalid = await h.call('POST', '/answers', {
        token: aEditor,
        body: askBody(repositoryId, 'Why cash before profit?'),
      });
      expect(invalid).toMatchObject({ status: 502, body: { code: 'AI_OUTPUT_INVALID' } });
      expect(responseIssues(operation, 502, invalid.body)).toEqual([]);
    } finally {
      setAiGateway(undefined);
    }

    // E: the asker reads the answer again; colleagues, other organisations and wrong ids cannot.
    const asked = await h.call('POST', '/answers', {
      token: aEditor,
      body: askBody(repositoryId, 'Why cash before profit?'),
    });
    const answerId = (asked.body as { id: string }).id;
    const again = await h.call('GET', `/answers/${answerId}`, { token: aEditor });
    expect(again).toMatchObject({ status: 200, body: { id: answerId, aiUsed: false } });
    expect((again.body as { statements: unknown }).statements).toEqual(
      (asked.body as { statements: unknown }).statements,
    );
    expect(responseIssues(operationById('getAnswer'), 200, again.body)).toEqual([]);
    for (const token of [aOwner, bOwner]) {
      const refused = await h.call('GET', `/answers/${answerId}`, { token });
      expect({ status: refused.status, body: refused.body }).toEqual({
        status: 404,
        body: { code: 'NOT_FOUND', message: 'We could not find that.' },
      });
    }
    expect((await h.call('GET', `/answers/${randomUUID()}`, { token: aEditor })).status).toBe(404);
    // A read-only token reads it too (getAnswer is read, like ask_question).
    const readOnly = await h.token(a.editor, ['read']);
    expect((await h.call('GET', `/answers/${answerId}`, { token: readOnly })).status).toBe(200);
  });
});

describe('WP-35: operator tools through the API', () => {
  it('a company gets NOT_FOUND from the operator reads and is refused every change; an operator token needs the admin scope', async () => {
    const operator = await h.organisation({ operator: true, name: 'Hub operations' });
    const reads: [string, string][] = [
      ['GET', '/operators/publishers'],
      ['GET', '/operators/usage'],
      ['GET', '/operators/audit'],
    ];
    const writes: [string, string, unknown][] = [
      ['PUT', `/operators/publishers/${b.id}/status`, { status: 'suspended' }],
      ['PUT', `/operators/organisations/${a.id}/limits`, { aiMonthlyLimitUsd: 1000 }],
      [
        'POST',
        '/operators/units',
        { code: `NO${randomUUID().slice(0, 6)}`, dimension: 'count', label: 'No' },
      ],
      [
        'POST',
        '/operators/connector-definitions',
        {
          id: `refused-${randomUUID().slice(0, 6)}`,
          version: 1,
          name: 'Refused',
          category: 'other',
          description: 'Never published.',
          status: 'not-yet-available',
          tools: [],
        },
      ],
      ['PUT', '/operators/entry-types/hub.principle/versions/1/status', { status: 'deprecated' }],
    ];
    for (const [method, path] of reads) {
      const result = await h.call(method, path, { token: aOwner });
      expect({ path, status: result.status, code: (result.body as ErrorBody).code }).toEqual({
        path,
        status: 404,
        code: 'NOT_FOUND',
      });
    }
    for (const [method, path, body] of writes) {
      const result = await h.call(method, path, { token: aOwner, body });
      expect({ path, status: result.status }).toEqual({
        path,
        status: path.includes(b.id) ? 404 : 403,
      });
    }
    // B's status is unchanged, and A's limits were never stored.
    const operatorToken = await h.token(operator.owner);
    const publishers = await h.call('GET', '/operators/publishers?limit=200', {
      token: operatorToken,
    });
    const items = (publishers.body as { items: { organisation: { id: string }; status: string }[] })
      .items;
    expect(items.find((p) => p.organisation.id === b.id)).toMatchObject({ status: 'none' });

    // An operator's read token cannot use the console: operator actions need the admin scope.
    const readOnly = await h.token(operator.owner, ['read']);
    const refused = await h.call('GET', '/operators/usage', { token: readOnly });
    expect(refused.status).toBe(403);
    // A bad body names its field.
    const bad = await h.call('PUT', `/operators/organisations/${a.id}/limits`, {
      token: operatorToken,
      body: { aiMonthlyLimitUsd: -5 },
    });
    expect(bad.status).toBe(422);
    expect((bad.body as ErrorBody).details?.issues?.[0]?.field).toBe('/aiMonthlyLimitUsd');
  });
});

describe('review finding 4: the API does not read a request of any size', () => {
  const repository = () => ({
    name: 'Size limit',
    slug: `size-limit-${randomUUID().slice(0, 8)}`,
  });

  it('a JSON body over 1 MB is refused with 413 in the documented shape, by its declared size', async () => {
    const big = { ...repository(), description: 'y'.repeat(API_BODY_LIMITS.jsonBytes + 1) };
    const refused = await h.call('POST', '/repositories', { token: aOwner, body: big });
    expect(refused.status).toBe(413);
    expect((refused.body as ErrorBody).code).toBe('FILE_TOO_LARGE');
    expect((refused.body as ErrorBody).message).toContain('1 MB');
    expect(responseIssues(operationById('createRepository'), 413, refused.body)).toEqual([]);
    // A body within the limit still works.
    expect(
      (await h.call('POST', '/repositories', { token: aOwner, body: repository() })).status,
    ).toBe(201);
  });

  it('a body that declares no size, or a false one, is refused while it is read', async () => {
    const piece = new TextEncoder().encode('y'.repeat(64 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Far more than the limit if nobody stops it.
        if (sent >= 64 * 1024 * 1024) return controller.close();
        sent += piece.byteLength;
        controller.enqueue(piece);
      },
    });
    const request = new Request('http://localhost:3000/api/v1/repositories', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${aOwner}`,
        'content-type': 'application/json',
        'content-length': '10',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    const response = await handleApiRequest(request, { db: h.db as never });
    expect(response.status).toBe(413);
    expect(((await response.json()) as ErrorBody).code).toBe('FILE_TOO_LARGE');
    // It stopped reading soon after the limit, not at the end.
    expect(sent).toBeLessThan(API_BODY_LIMITS.jsonBytes + 4 * piece.byteLength);
  });

  it('a file upload over 26 MB is refused with 413 before it is parsed', async () => {
    const form = textUpload('big.txt', 'x'.repeat(API_BODY_LIMITS.uploadBytes + 1));
    const refused = await h.call('POST', `/organisations/${a.id}/files`, {
      token: aOwner,
      form,
    });
    expect(refused.status).toBe(413);
    expect((refused.body as ErrorBody).message).toContain('26 MB');
  });
});
