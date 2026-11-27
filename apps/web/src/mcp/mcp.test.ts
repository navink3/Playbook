/**
 * WP-23 acceptance tests 1, 2 and 4, and the MCP endpoint's own behaviour. Every request goes
 * through handleMcpRequest as the /mcp route sends it, speaking JSON-RPC the way Claude Code does
 * (streamable HTTP, protocol 2025-06-18, one fresh server per request), against a real PostgreSQL
 * database as hub_app. Tool calls go on through the REST handler and the core services.
 * Acceptance tests 3 and 5 are in packages/core/test/exchange.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FAILED_TOKEN_SIGN_INS_PER_ADDRESS,
  resetApiRateLimits,
  setTrustedProxyHops,
} from '@hub/core';
import { createApiHarness, type ApiHarness, type Organisation } from '../api/testing/harness';
import type { ApiDatabase } from '../api/types';
import { handleMcpRequest } from './handler';
import { contractTools, mcpTools } from './tools';

let h: ApiHarness;
let a: Organisation;
let b: Organisation;
let tokens: Record<string, string>;

interface ToolResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

let rpcId = 0;

/** One JSON-RPC message to /mcp; the result, or the HTTP response when it is not JSON-RPC. */
async function mcp(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const request = new Request('http://localhost:3000/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: (rpcId += 1), method, params }),
  });
  const response = await handleMcpRequest(request, { db: h.db as ApiDatabase });
  const text = await response.text();
  // A streamed answer carries the JSON-RPC message as an event's data.
  const data = (response.headers.get('content-type') ?? '').includes('text/event-stream')
    ? text
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('')
    : text;
  return {
    status: response.status,
    body: data ? (JSON.parse(data) as Record<string, unknown>) : {},
    headers: response.headers,
  };
}

async function listTools(
  token: string,
): Promise<{ name: string; inputSchema: Record<string, unknown> }[]> {
  const { body } = await mcp(token, 'tools/list');
  return (body.result as { tools: { name: string; inputSchema: Record<string, unknown> }[] }).tools;
}

async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const { status, body } = await mcp(token, 'tools/call', { name, arguments: args });
  expect(status).toBe(200);
  if (body.error) throw new Error(`${name}: ${JSON.stringify(body.error)}`);
  return body.result as ToolResult;
}

/** The C10 error a refused tool call answers with. */
function errorOf(result: ToolResult): { code: string; message: string } {
  expect(result.isError).toBe(true);
  return JSON.parse(result.content[0]!.text) as { code: string; message: string };
}

function valueOf<T = Record<string, unknown>>(result: ToolResult): T {
  if (result.isError) throw new Error(result.content[0]!.text);
  return JSON.parse(result.content[0]!.text) as T;
}

const principle = (name: string) => ({
  typeId: 'hub.principle',
  typeVersion: 1,
  data: { name, statement: `${name}: why it matters.` },
});

/** A repository of A's, with one entry released as 1.0, through the REST API. */
async function releasedRepository(name: string, opts: { reviewRequired?: boolean } = {}) {
  const repository = await h.call('POST', '/repositories', {
    token: tokens.aOwner,
    body: { name, slug: `${name.toLowerCase().replace(/\W+/g, '-')}-${randomUUID().slice(0, 6)}` },
  });
  const repositoryId = (repository.body as { id: string }).id;
  const draft = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
    token: tokens.aOwner,
    body: {},
  });
  const draftId = (draft.body as { id: string }).id;
  const entryId = randomUUID();
  await h.call('PUT', `/repositories/${repositoryId}/drafts/${draftId}/entries/${entryId}`, {
    token: tokens.aOwner,
    body: principle(`${name} principle`),
  });
  await h.call('POST', `/repositories/${repositoryId}/drafts/${draftId}/versions`, {
    token: tokens.aOwner,
    body: { message: 'First' },
  });
  await h.call('POST', `/repositories/${repositoryId}/drafts/${draftId}/publish`, {
    token: tokens.aOwner,
  });
  const release = await h.call('POST', `/repositories/${repositoryId}/releases`, {
    token: tokens.aOwner,
    body: { version: '1.0', notes: 'First release.' },
  });
  if (opts.reviewRequired)
    await h.call('PATCH', `/repositories/${repositoryId}`, {
      token: tokens.aOwner,
      body: { reviewRequired: true },
    });
  const versions = await h.call('GET', `/repositories/${repositoryId}/versions`, {
    token: tokens.aOwner,
  });
  return {
    repositoryId,
    entryId,
    draftId,
    releaseId: (release.body as { id: string }).id,
    versionId: (versions.body as { items: { id: string }[] }).items[0]!.id,
  };
}

beforeAll(async () => {
  h = await createApiHarness();
  a = await h.organisation({ name: 'Harbourline Advisory' });
  b = await h.organisation({ name: 'Kestrel Outfitters' });
  const agent = await h.agent(a);
  tokens = {
    aOwner: await h.token(a.owner),
    aApprover: await h.token(a.approver),
    aViewer: await h.token(a.viewer, ['read']),
    aAgent: await h.token(a.editor, ['read', 'write'], agent),
    bOwner: await h.token(b.owner),
    bEditor: await h.token(b.editor, ['read', 'write']),
    bReader: await h.token(b.viewer, ['read']),
  };
});

afterAll(async () => {
  await h.close();
});

describe('the MCP endpoint', () => {
  it('signs in with an access token only, and refuses other websites', async () => {
    const none = await mcp(null, 'tools/list');
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe('Bearer realm="The Hub"');
    expect(none.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    const bad = await mcp('hub_not-a-real-token-at-all-000000000000', 'tools/list');
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token"');
    const site = await mcp(
      tokens.aOwner!,
      'tools/list',
      {},
      { origin: 'https://elsewhere.example' },
    );
    expect(site.status).toBe(403);
  });

  it('security review S-01: failed token sign-ins are counted by the one address rule, unknown as shared', async () => {
    await resetApiRateLimits();
    try {
      // No trusted proxy: a different made-up X-Forwarded-For each time is still one address.
      setTrustedProxyHops(0);
      for (let i = 0; i < FAILED_TOKEN_SIGN_INS_PER_ADDRESS.max; i += 1)
        expect(
          (
            await mcp(
              `hub_${'z'.repeat(43)}`,
              'tools/list',
              {},
              { 'x-forwarded-for': `198.51.100.${i}` },
            )
          ).status,
        ).toBe(401);
      const shared = await mcp(
        tokens.aOwner!,
        'tools/list',
        {},
        { 'x-forwarded-for': '192.0.2.1' },
      );
      expect(shared.status).toBe(429);
      // Behind one proxy, the address it added is counted, and other visitors are not held up.
      await resetApiRateLimits();
      setTrustedProxyHops(1);
      for (let i = 0; i < FAILED_TOKEN_SIGN_INS_PER_ADDRESS.max; i += 1)
        await mcp(
          `hub_${'z'.repeat(43)}`,
          'tools/list',
          {},
          {
            'x-forwarded-for': `198.51.100.${i}, 203.0.113.50`,
          },
        );
      expect(
        (await mcp(tokens.aOwner!, 'tools/list', {}, { 'x-forwarded-for': '203.0.113.50' })).status,
      ).toBe(429);
      expect(
        (await mcp(tokens.aOwner!, 'tools/list', {}, { 'x-forwarded-for': '203.0.113.51' })).status,
      ).toBe(200);
    } finally {
      setTrustedProxyHops(undefined);
      await resetApiRateLimits();
    }
  });

  it('introduces itself and offers the C9 tools the token may use', async () => {
    const init = await mcp(tokens.aOwner!, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    expect(init.status).toBe(200);
    expect(init.body.result).toMatchObject({
      serverInfo: { name: 'the-hub' },
      capabilities: { tools: {} },
      instructions: expect.stringContaining('a person reviews and accepts'),
    });

    const served = mcpTools();
    const contract = contractTools();
    // Every served tool is a contract tool, and every contract tool whose operation is mapped is served.
    expect(served.map((t) => t.name)).toEqual(
      contract
        .filter((t) => served.some((s) => s.operationId === t.operationId))
        .map((t) => t.name),
    );
    for (const name of [
      'search_library',
      'get_repository',
      'get_entry',
      'list_versions',
      'compare_versions',
      'fork_repository',
      'create_draft',
      'propose_change',
      'list_change_requests',
      'get_brain',
    ])
      expect(served.map((t) => t.name)).toContain(name);

    const all = await listTools(tokens.aOwner!);
    expect(all.map((t) => t.name)).toEqual(served.map((t) => t.name));
    const getEntry = all.find((t) => t.name === 'get_entry')!;
    expect(getEntry.inputSchema).toMatchObject({
      type: 'object',
      required: ['repositoryId', 'entryId'],
      properties: { repositoryId: { type: 'string', format: 'uuid' }, at: { type: 'string' } },
    });
    const put = all.find((t) => t.name === 'put_draft_entry')!;
    expect(put.inputSchema).toMatchObject({
      required: expect.arrayContaining(['body']),
      $defs: expect.any(Object),
    });
    // A read-only token is offered the read tools only.
    const readOnly = await listTools(tokens.aViewer!);
    expect(readOnly.map((t) => t.name)).toEqual(
      served.filter((t) => t.access === 'read').map((t) => t.name),
    );
  });

  it('a tool gets the API’s validation errors, field by field', async () => {
    const { repositoryId } = await releasedRepository('Validation');
    const draft = valueOf<{ id: string }>(
      await callTool(tokens.aOwner!, 'create_draft', {
        repositoryId,
        body: { title: 'Bad entry' },
      }),
    );
    const result = await callTool(tokens.aOwner!, 'put_draft_entry', {
      repositoryId,
      draftId: draft.id,
      entryId: randomUUID(),
      body: { typeId: 'hub.principle', typeVersion: 1, data: { name: 'No statement' } },
    });
    expect(errorOf(result)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [expect.objectContaining({ field: '/data/statement', code: 'required' })],
      },
    });
  });
});

describe('acceptance 1: every MCP tool refuses another organisation’s content', () => {
  it('1. every MCP tool refuses another organisation’s content', async () => {
    const own = await releasedRepository('Harbourline private playbook');
    // A's Company Brain, started by its owner.
    expect(
      (await h.call('GET', `/organisations/${a.id}/brain`, { token: tokens.aOwner })).status,
    ).toBe(200);
    // A change request in A's repository, for the tools that read one.
    const crDraft = (
      await h.call('POST', `/repositories/${own.repositoryId}/drafts`, {
        token: tokens.aOwner,
        body: {},
      })
    ).body as { id: string };
    await h.call(
      'PUT',
      `/repositories/${own.repositoryId}/drafts/${crDraft.id}/entries/${randomUUID()}`,
      {
        token: tokens.aOwner,
        body: principle('Second principle'),
      },
    );
    await h.call('POST', `/repositories/${own.repositoryId}/drafts/${crDraft.id}/versions`, {
      token: tokens.aOwner,
      body: { message: 'Second' },
    });
    const cr = await h.call('POST', `/repositories/${own.repositoryId}/change-requests`, {
      token: tokens.aOwner,
      body: { draftId: crDraft.id, title: 'Tidy up' },
    });
    expect(cr.status).toBe(201);
    const number = (cr.body as { number: number }).number;

    const ids: Record<string, unknown> = {
      repositoryId: own.repositoryId,
      entryId: own.entryId,
      draftId: own.draftId,
      number,
      orgId: a.id,
      orgSlug: a.slug,
      typeId: 'hub.principle',
      version: 1,
      from: '1.0',
      to: 'main',
    };
    const bodies: Record<string, unknown> = {
      forkRepository: { releaseId: own.releaseId, acceptLicence: true },
      createDraft: { title: 'From outside' },
      putDraftEntry: principle('From outside'),
      saveVersion: { message: 'From outside' },
      createChangeRequest: { draftId: own.draftId, title: 'From outside' },
      createComment: { body: 'From outside' },
      previewUpdate: { toReleaseId: own.releaseId },
      createAutomation: {
        repositoryId: own.repositoryId,
        name: 'From outside',
        spec: {
          specVersion: 1,
          name: 'From outside',
          trigger: { kind: 'manual' },
          inputs: [],
          steps: [],
        },
      },
      generateAutomation: {
        from: 'description',
        forkRepositoryId: own.repositoryId,
        description: 'From outside',
      },
      askQuestion: {
        scope: { kind: 'repository', repositoryId: own.repositoryId },
        question: 'Harbourline private playbook principle',
      },
    };
    const secrets = [own.repositoryId, own.entryId, own.draftId, 'Harbourline private playbook'];

    const tools = mcpTools();
    let refused = 0;
    for (const tool of tools) {
      const args: Record<string, unknown> = {};
      for (const name of tool.pathParameters) args[name] = ids[name];
      if (tool.takesBody && bodies[tool.operationId]) args.body = bodies[tool.operationId];
      const outside = await callTool(tokens.bOwner!, tool.name, args);
      const named = tool.pathParameters.some((p) =>
        ['repositoryId', 'orgId', 'orgSlug'].includes(p),
      );
      if (named) {
        expect({ tool: tool.name, error: errorOf(outside).code }).toEqual({
          tool: tool.name,
          error: 'NOT_FOUND',
        });
        refused += 1;
      }
      // Whatever the answer, none of A's private content is in it.
      for (const secret of secrets)
        expect({ tool: tool.name, leaks: JSON.stringify(outside).includes(secret) }).toEqual({
          tool: tool.name,
          leaks: false,
        });
    }
    expect(refused).toBeGreaterThanOrEqual(20);

    // The same reads work for A's own viewer, so the refusals are about the organisation.
    for (const name of [
      'get_repository',
      'list_entries',
      'get_entry',
      'list_versions',
      'list_releases',
      'list_change_requests',
      'get_brain',
    ] as const) {
      const tool = tools.find((t) => t.name === name)!;
      const args = Object.fromEntries(tool.pathParameters.map((p) => [p, ids[p]]));
      expect({
        name,
        error: (await callTool(tokens.aViewer!, name, args)).isError ?? false,
      }).toEqual({ name, error: false });
    }
    // Asking a question of it: refused from outside, answered from its entries inside (WP-28).
    const question = bodies.askQuestion;
    expect(errorOf(await callTool(tokens.bOwner!, 'ask_question', { body: question })).code).toBe(
      'NOT_FOUND',
    );
    const answer = valueOf<{ statements: { sources: { repositoryId: string }[] }[] }>(
      await callTool(tokens.aViewer!, 'ask_question', { body: question }),
    );
    expect(answer.statements.length).toBeGreaterThan(0);
    for (const statement of answer.statements)
      expect(statement.sources.map((s) => s.repositoryId)).toEqual([own.repositoryId]);
    // And searching from outside never finds it.
    const search = valueOf<{ items: unknown[] }>(
      await callTool(tokens.bOwner!, 'search_library', { q: 'Harbourline' }),
    );
    expect(search.items).toEqual([]);
    // Nothing was written into A's repository from outside.
    const drafts = await h.call('GET', `/repositories/${own.repositoryId}/drafts`, {
      token: tokens.aOwner,
    });
    expect(JSON.stringify(drafts.body)).not.toContain('From outside');
  });
});

describe('acceptance 2: "propose change" creates a change request that needs human review', () => {
  it('2. "Propose change" creates a change request that needs human review', async () => {
    const { repositoryId } = await releasedRepository('Reviewed playbook', {
      reviewRequired: true,
    });
    const token = tokens.aAgent!;
    const draft = valueOf<{ id: string }>(
      await callTool(token, 'create_draft', {
        repositoryId,
        body: { title: 'Suggested by Claude Code' },
      }),
    );
    const entryId = randomUUID();
    valueOf(
      await callTool(token, 'put_draft_entry', {
        repositoryId,
        draftId: draft.id,
        entryId,
        body: principle('Suggested principle'),
      }),
    );
    valueOf(
      await callTool(token, 'save_version', {
        repositoryId,
        draftId: draft.id,
        body: { message: 'Suggested a principle' },
      }),
    );
    const proposed = valueOf<{
      number: number;
      status: string;
      aiProposed: boolean;
      approvals: number;
      requiredApprovals: number;
    }>(
      await callTool(token, 'propose_change', {
        repositoryId,
        body: { draftId: draft.id, title: 'Add a suggested principle' },
      }),
    );
    expect(proposed).toMatchObject({ status: 'open', aiProposed: true, approvals: 0 });
    expect(proposed.requiredApprovals).toBeGreaterThanOrEqual(1);

    // Nothing reached the main version, and no tool can take it there.
    const main = valueOf<{ items: { id: string }[] }>(
      await callTool(token, 'list_entries', { repositoryId }),
    );
    expect(main.items.map((e) => e.id)).not.toContain(entryId);
    const names = (await listTools(tokens.aOwner!)).map((t) => t.name);
    for (const forbidden of [
      'publish',
      'accept',
      'review',
      'approve',
      'release',
      'apply',
      'visibility',
      'activate',
    ])
      expect(names.filter((n) => n.split('_').includes(forbidden))).toEqual([]);
    const unknown = await mcp(token, 'tools/call', {
      name: 'accept_change_request',
      arguments: { repositoryId, number: proposed.number },
    });
    expect(JSON.stringify(unknown.body)).toMatch(/not found|unknown|Tool/i);

    // The change request is there to review, and a person accepts it.
    const read = valueOf<{ status: string }>(
      await callTool(token, 'get_change_request', { repositoryId, number: proposed.number }),
    );
    expect(read.status).toBe('open');
    const review = await h.call(
      'POST',
      `/repositories/${repositoryId}/change-requests/${proposed.number}/reviews`,
      {
        token: tokens.aApprover,
        body: { decision: 'approve' },
      },
    );
    expect(review.status).toBeLessThan(300);
    const accepted = await h.call(
      'POST',
      `/repositories/${repositoryId}/change-requests/${proposed.number}/accept`,
      {
        token: tokens.aApprover,
        body: {},
      },
    );
    expect(accepted.status).toBe(200);
    const after = valueOf<{ items: { id: string }[] }>(
      await callTool(token, 'list_entries', { repositoryId }),
    );
    expect(after.items.map((e) => e.id)).toContain(entryId);
  });
});

describe('acceptance 4: export and MCP reads are refused when the publisher’s switch is off', () => {
  it('4. Export and MCP reads are refused when the publisher’s switch is off', async () => {
    const { repositoryId, entryId } = await releasedRepository('Shared playbook');
    await h.call('PUT', `/repositories/${repositoryId}/visibility`, {
      token: tokens.aOwner,
      body: { visibility: 'public' },
    });

    const reads = [
      ['get_repository', { repositoryId }],
      ['list_entries', { repositoryId }],
      ['get_entry', { repositoryId, entryId }],
      ['list_versions', { repositoryId }],
      ['list_releases', { repositoryId }],
      ['compare_versions', { repositoryId, from: '1.0', to: '1.0' }],
    ] as const;
    // On: a reader in another company exports it and reads it through MCP.
    const exported = await h.call('GET', `/repositories/${repositoryId}/export`, {
      token: tokens.bReader,
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-type')).toBe('application/zip');
    for (const [name, args] of reads)
      expect({
        name,
        error: (await callTool(tokens.bReader!, name, args)).isError ?? false,
      }).toEqual({ name, error: false });

    // Off.
    const off = await h.call('PATCH', `/repositories/${repositoryId}`, {
      token: tokens.aOwner,
      body: { allowExportAndAgents: false },
    });
    expect(off.status).toBe(200);
    const refusedExport = await h.call('GET', `/repositories/${repositoryId}/export`, {
      token: tokens.bReader,
    });
    expect(refusedExport.status).toBe(403);
    expect(refusedExport.body).toMatchObject({ code: 'EXPORT_DISABLED' });
    for (const token of [tokens.bReader!, tokens.aOwner!, tokens.aAgent!])
      for (const [name, args] of reads)
        expect({ name, code: errorOf(await callTool(token, name, args)).code }).toEqual({
          name,
          code: 'EXPORT_DISABLED',
        });
    // Writes through outside tools are refused too; forking stays possible on screen.
    expect(
      errorOf(await callTool(tokens.bEditor!, 'create_draft', { repositoryId, body: {} })).code,
    ).toBe('EXPORT_DISABLED');
    // People still read it through the API and on screen.
    expect(
      (
        await h.call('GET', `/repositories/${repositoryId}/entries/${entryId}`, {
          token: tokens.bReader,
        })
      ).status,
    ).toBe(200);

    // On again.
    await h.call('PATCH', `/repositories/${repositoryId}`, {
      token: tokens.aOwner,
      body: { allowExportAndAgents: true },
    });
    expect(
      (await callTool(tokens.bReader!, 'get_entry', { repositoryId, entryId })).isError ?? false,
    ).toBe(false);
  });
});

describe('change request 044: the scan through outside AI tools', () => {
  it('leaves out playbooks closed to outside AI tools, and is refused when the company closes its own Company Brain', async () => {
    // Review after the plumbing, progress and scan, finding 4.
    const { repositoryId } = await releasedRepository('Kiln firing schedule');
    await h.call('PUT', `/repositories/${repositoryId}/visibility`, {
      token: tokens.aOwner,
      body: { visibility: 'public' },
    });
    const scanned = async (token: string) =>
      valueOf<{ items: { repository: { id: string } }[] }>(
        await callTool(token, 'scan_opportunities', { orgId: b.id }),
      ).items.map((i) => i.repository.id);
    const onScreen = async () =>
      (
        (await h.call('GET', `/organisations/${b.id}/opportunities`, { token: tokens.bReader }))
          .body as { items: { repository: { id: string } }[] }
      ).items.map((i) => i.repository.id);
    expect(await scanned(tokens.bReader!)).toContain(repositoryId);

    await h.call('PATCH', `/repositories/${repositoryId}`, {
      token: tokens.aOwner,
      body: { allowExportAndAgents: false },
    });
    try {
      expect(await scanned(tokens.bReader!)).not.toContain(repositoryId);
      // People, and programs using the API, still see it.
      expect(await onScreen()).toContain(repositoryId);
    } finally {
      await h.call('PATCH', `/repositories/${repositoryId}`, {
        token: tokens.aOwner,
        body: { allowExportAndAgents: true },
      });
    }
    expect(await scanned(tokens.bReader!)).toContain(repositoryId);

    // The company's own switch, on its Company Brain, which the scan reads.
    const brain = (await h.call('GET', `/organisations/${b.id}/brain`, { token: tokens.bOwner }))
      .body as { repository: { id: string } };
    const closed = await h.call('PATCH', `/repositories/${brain.repository.id}`, {
      token: tokens.bOwner,
      body: { allowExportAndAgents: false },
    });
    expect(closed.status).toBe(200);
    try {
      expect(
        errorOf(await callTool(tokens.bReader!, 'scan_opportunities', { orgId: b.id })).code,
      ).toBe('EXPORT_DISABLED');
      expect(await onScreen()).toContain(repositoryId);
    } finally {
      await h.call('PATCH', `/repositories/${brain.repository.id}`, {
        token: tokens.bOwner,
        body: { allowExportAndAgents: true },
      });
    }
  });
});
