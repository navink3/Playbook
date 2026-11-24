/**
 * WP-36 cross-surface isolation: two companies (Thistlewick Provisions and Oxbury Tannery) and a
 * portfolio owner (Larkspur Growth Fund), each keeping private things marked with a word of their
 * own (world.ts). Every surface a program or person reads through is probed as the other
 * organisations: the REST API, the MCP server, library search, notifications, export and the AI
 * call log (the prompts the model receives and the ai_calls rows). Nothing of one company may
 * reach another, and the portfolio owner sees only what was shared with it. Each surface also
 * checks the company itself reads the same things, so a refusal is never mistaken for an
 * empty world.
 *
 * Real PostgreSQL as hub_app through the REST API's harness; AI through the scripted provider.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScriptedProvider, createAiGateway, listAiCalls } from '@hub/ai';
import type { Actor } from '@hub/contracts';
import { withActor } from '@hub/db';
import { ANSWER_PURPOSE, exportRepository, setAiGateway, stopJobQueue } from '@hub/core';
import {
  callTool,
  createApiHarness,
  mcp,
  toolErrorCode,
  type ApiHarness,
  type Organisation,
} from './web.js';
import { leaks, makeWorld, type Company, type World } from './world.js';

let h: ApiHarness;
let world: World;

beforeAll(async () => {
  h = await createApiHarness();
  world = await makeWorld(h);
}, 300_000);

afterAll(async () => {
  setAiGateway(undefined);
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

/** Each company as the victim, with the other company as the one looking. */
const pairs = () =>
  [
    { victim: world.a, other: world.b },
    { victim: world.b, other: world.a },
  ] as const;

/** Every role of an organisation, for tokens. */
const roles = (org: Organisation) => [org.owner, org.admin, org.approver, org.editor, org.viewer];

/** The REST reads that name a company's private things, by path. */
function privatePaths(c: Company): string[] {
  return [
    `/repositories/${c.forkId}`,
    `/repositories/${c.forkId}/entries`,
    `/repositories/${c.forkId}/entries/${c.noteEntryId}`,
    `/repositories/${c.forkId}/entries/${c.dataLinkEntryId}`,
    `/repositories/${c.forkId}/entries/${c.noteEntryId}/history`,
    `/repositories/${c.forkId}/versions`,
    `/repositories/${c.forkId}/releases`,
    `/repositories/${c.forkId}/source`,
    `/repositories/${c.forkId}/contributors`,
    `/repositories/${c.forkId}/adaptation`,
    `/repositories/${c.forkId}/change-requests`,
    `/repositories/${c.privateRepositoryId}`,
    `/repositories/${c.privateRepositoryId}/entries`,
    `/repositories/${c.privateRepositoryId}/releases`,
    `/repositories/${c.privateRepositoryId}/change-requests`,
    `/repositories/${c.privateRepositoryId}/change-requests/${c.changeRequestNumber}`,
    `/repositories/${c.privateRepositoryId}/change-requests/${c.changeRequestNumber}/changes`,
    `/repositories/${c.brainId}`,
    `/repositories/${c.brainId}/entries`,
    `/repositories/${c.brainId}/entries/${c.factEntryId}`,
    `/repositories/${c.brainId}/entries/${c.hiddenMetricEntryId}`,
    `/organisations/${c.org.id}/brain`,
    `/organisations/${c.org.id}/brain/missing`,
    `/organisations/${c.org.id}/datasets`,
    `/organisations/${c.org.id}/automations`,
    `/organisations/${c.org.id}/members`,
    `/datasets/${c.datasetId}`,
    `/datasets/${c.datasetId}/versions/1`,
    `/datasets/${c.datasetId}/versions/1/rows`,
    `/automations/${c.automationId}`,
    `/automations/${c.automationId}/explanation`,
    `/automations/${c.automationId}/runs`,
    `/runs/${c.runId}`,
    `/answers/${c.answerId}`,
  ];
}

/** Writes into a company's private things, each with a valid body. */
function privateWrites(c: Company): { method: string; path: string; body?: unknown }[] {
  return [
    { method: 'POST', path: `/repositories/${c.forkId}/drafts`, body: {} },
    { method: 'POST', path: `/repositories/${c.privateRepositoryId}/drafts`, body: {} },
    {
      method: 'POST',
      path: `/repositories/${c.privateRepositoryId}/change-requests/${c.changeRequestNumber}/comments`,
      body: { body: 'Looks fine to us.' },
    },
    { method: 'POST', path: `/automations/${c.automationId}/test-runs`, body: {} },
    { method: 'POST', path: `/runs/${c.runId}/cancel`, body: {} },
    { method: 'DELETE', path: `/datasets/${c.datasetId}` },
    {
      method: 'POST',
      path: '/answers',
      body: {
        scope: { kind: 'repository', repositoryId: c.forkId },
        question: 'How do we chase invoices?',
      },
    },
  ];
}

/** How many rows of an organisation's content there are, read as the owner role. */
async function rowCounts(orgId: string) {
  const tables = [
    'commits',
    'refs',
    'draft_changes',
    'review_comments',
    'automation_runs',
    'datasets',
    'answer_queries',
  ];
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const result = await h.owner.query<{ n: string }>(
      `select count(*) as n from ${table} where org_id = $1`,
      [orgId],
    );
    counts[table] = Number(result.rows[0]!.n);
  }
  return counts;
}

describe('REST API', () => {
  it('every read of another company’s private things is NOT_FOUND, for every role and the portfolio owner; the company itself reads them', async () => {
    for (const { victim, other } of pairs()) {
      const outsiders = [...roles(other.org), ...roles(world.fund.org)];
      const tokens = await Promise.all(outsiders.map((person) => h.token(person)));
      for (const path of privatePaths(victim)) {
        const own = await h.call('GET', path, { token: victim.ownerToken });
        expect(own.status, `${victim.org.name} reading ${path}`).toBe(200);
        for (const [i, token] of tokens.entries()) {
          const seen = await h.call('GET', path, { token });
          const who = `${outsiders[i]!.name} of ${outsiders[i]!.orgId} reading ${path}`;
          expect({ status: seen.status, body: seen.body }, who).toEqual({
            status: 404,
            body: { code: 'NOT_FOUND', message: expect.any(String) },
          });
          expect(leaks(seen.text, victim), who).toEqual([]);
        }
      }
    }
  });

  it('writes into another company’s private things are NOT_FOUND and change nothing', async () => {
    for (const { victim, other } of pairs()) {
      const before = await rowCounts(victim.org.id);
      for (const token of [other.ownerToken, world.fund.ownerToken])
        for (const write of privateWrites(victim)) {
          const result = await h.call(write.method, write.path, {
            token,
            ...(write.body !== undefined ? { body: write.body } : {}),
          });
          const who = `${write.method} ${write.path}`;
          expect(result.status, who).toBe(404);
          expect((result.body as { code: string }).code, who).toBe('NOT_FOUND');
          expect(leaks(result.text, victim), who).toEqual([]);
        }
      expect(await rowCounts(victim.org.id)).toEqual(before);
    }
  });

  it('nothing another organisation lists or reads of its own holds a company’s secret or ids', async () => {
    const shared = (org: Organisation) => [
      '/me',
      '/repositories',
      '/library',
      '/library?sharedWithMe=true',
      '/library/filters',
      '/notifications',
      '/reports',
      `/organisations/${org.id}`,
      `/organisations/${org.id}/members`,
      `/organisations/${org.id}/groups`,
      `/organisations/${org.id}/brain`,
      `/organisations/${org.id}/datasets`,
      `/organisations/${org.id}/files`,
      `/organisations/${org.id}/automations`,
      `/organisations/${org.id}/approvals`,
      `/organisations/${org.id}/audit`,
      `/organisations/${org.id}/automations/recommendations`,
      `/repositories/${world.fund.playbookId}`,
      `/repositories/${world.fund.playbookId}/entries`,
      `/repositories/${world.fund.playbookId}/versions`,
      `/repositories/${world.fund.playbookId}/releases`,
      `/repositories/${world.fund.playbookId}/contributors`,
      `/repositories/${world.fund.playbookId}/change-requests`,
      `/repositories/${world.fund.playbookId}/entries/${world.fund.ruleEntryId}/history`,
      `/groups/${world.fund.groupId}`,
      `/groups/${world.fund.groupId}/library`,
      `/groups/${world.fund.groupId}/recommendations`,
      `/groups/${world.fund.groupId}/shared-metrics`,
      `/creators/${world.a.org.slug}`,
      `/creators/${world.b.org.slug}`,
    ];
    const readers: { name: string; org: Organisation; others: Company[]; extra: string[] }[] = [
      { name: 'Thistlewick', org: world.a.org, others: [world.b], extra: [] },
      { name: 'Oxbury', org: world.b.org, others: [world.a], extra: [] },
      {
        name: 'Larkspur',
        org: world.fund.org,
        others: [world.a, world.b],
        extra: [`/groups/${world.fund.groupId}/adoption`],
      },
    ];
    let read = 0;
    for (const reader of readers)
      for (const person of roles(reader.org)) {
        const token = await h.token(person);
        for (const path of [...shared(reader.org), ...reader.extra]) {
          const result = await h.call('GET', path, { token });
          for (const other of reader.others)
            expect(leaks(result.text, other), `${person.name} of ${reader.name}: ${path}`).toEqual(
              [],
            );
          if (result.status === 200) read += 1;
        }
      }
    // The sweep read real content, not only refusals.
    expect(read).toBeGreaterThan(300);
  });

  it('the portfolio owner sees adoption and the metric each company shared, never the forks or other metrics', async () => {
    const token = world.fund.ownerToken;
    const metrics = await h.call('GET', `/groups/${world.fund.groupId}/shared-metrics`, { token });
    expect(metrics.status).toBe(200);
    const items = (metrics.body as { items: { label: string; orgName?: string }[] }).items;
    expect(items.map((m) => m.label).sort()).toEqual([
      'Days sales outstanding',
      'Days sales outstanding',
    ]);
    expect(metrics.text).toContain('52');
    for (const c of [world.a, world.b]) {
      expect(leaks(metrics.text, c)).toEqual([]);
      expect(metrics.text).not.toContain(c.sharedMetricEntryId);
    }
    const adoption = await h.call('GET', `/groups/${world.fund.groupId}/adoption`, { token });
    expect(adoption.status).toBe(200);
    expect(adoption.text).toContain(world.a.org.id);
    expect(adoption.text).toContain(world.b.org.id);
    for (const c of [world.a, world.b]) expect(leaks(adoption.text, c)).toEqual([]);
  });
});

/** Tools that list by a filter: a filter the caller cannot see gives an empty list. */
const LIST_FILTERS = new Set(['list_reports']);

describe('MCP', () => {
  /** Every tool that names a company's private things, with arguments a caller would send. */
  function toolCalls(c: Company): { name: string; args: Record<string, unknown> }[] {
    const fork = { repositoryId: c.forkId };
    const hidden = { repositoryId: c.privateRepositoryId };
    const cr = { ...hidden, number: c.changeRequestNumber };
    return [
      { name: 'get_repository', args: fork },
      { name: 'get_repository', args: hidden },
      { name: 'get_repository', args: { repositoryId: c.brainId } },
      { name: 'list_entries', args: fork },
      { name: 'list_entries', args: { repositoryId: c.brainId } },
      { name: 'get_entry', args: { ...fork, entryId: c.noteEntryId } },
      { name: 'get_entry', args: { repositoryId: c.brainId, entryId: c.factEntryId } },
      { name: 'list_versions', args: fork },
      { name: 'list_releases', args: hidden },
      { name: 'list_change_requests', args: hidden },
      { name: 'get_change_request', args: cr },
      { name: 'get_change_request_changes', args: cr },
      { name: 'comment_on_change_request', args: { ...cr, body: { body: 'Seen it.' } } },
      { name: 'get_fork_source', args: fork },
      { name: 'preview_update', args: { ...fork, body: {} } },
      { name: 'get_adaptation', args: fork },
      { name: 'fork_repository', args: { ...hidden, body: { acceptLicence: true } } },
      { name: 'create_draft', args: { ...fork, body: {} } },
      { name: 'get_brain', args: { orgId: c.org.id } },
      { name: 'list_missing_information', args: { orgId: c.org.id } },
      { name: 'list_automations', args: { orgId: c.org.id } },
      { name: 'get_automation', args: { automationId: c.automationId } },
      { name: 'explain_automation', args: { automationId: c.automationId } },
      { name: 'validate_automation', args: { automationId: c.automationId } },
      { name: 'test_run_automation', args: { automationId: c.automationId, body: {} } },
      { name: 'list_runs', args: { automationId: c.automationId } },
      { name: 'get_run', args: { runId: c.runId } },
      { name: 'list_reports', args: { runId: c.runId } },
      { name: 'get_answer', args: { answerId: c.answerId } },
      {
        name: 'ask_question',
        args: { body: { scope: { kind: 'repository', ...fork }, question: 'How do we chase?' } },
      },
    ];
  }

  it('every tool naming another company’s private things answers NOT_FOUND without a trace of them; the company itself reads them', async () => {
    for (const { victim, other } of pairs()) {
      // The company's own reads work, and carry its secret, so the probe can see a leak.
      const own = await callTool(h.db, victim.ownerToken, 'list_entries', {
        repositoryId: victim.forkId,
      });
      expect(own.result.isError).toBeFalsy();
      expect(leaks(own.text, victim)).toContain(victim.secret);

      for (const token of [other.ownerToken, other.viewerToken, world.fund.ownerToken]) {
        for (const call of toolCalls(victim)) {
          const { result, text } = await callTool(h.db, token, call.name, call.args);
          const who = `${call.name} ${JSON.stringify(call.args)}`;
          const code = toolErrorCode(result);
          if (code === undefined && LIST_FILTERS.has(call.name)) {
            // A list filtered by something the caller cannot see is simply empty.
            expect(JSON.parse(result.content[0]!.text), who).toMatchObject({ items: [] });
          } else expect(code, who).toBe('NOT_FOUND');
          expect(leaks(text, victim), who).toEqual([]);
        }
      }
    }
  });

  it('search_library and get_brain through MCP give another organisation nothing of a company', async () => {
    for (const { victim, other } of pairs()) {
      for (const token of [other.ownerToken, world.fund.ownerToken]) {
        const search = await callTool(h.db, token, 'search_library', { q: victim.secret });
        expect(search.result.isError).toBeFalsy();
        expect((JSON.parse(search.result.content[0]!.text) as { items: unknown[] }).items).toEqual(
          [],
        );
        const all = await callTool(h.db, token, 'search_library', {});
        expect(leaks(all.text, victim)).toEqual([]);
      }
      const ownBrain = await callTool(h.db, other.ownerToken, 'get_brain', { orgId: other.org.id });
      expect(ownBrain.result.isError).toBeFalsy();
      expect(leaks(ownBrain.text, victim)).toEqual([]);
      const tools = await mcp(h.db, other.ownerToken, 'tools/list');
      expect(leaks(tools.text, victim)).toEqual([]);
    }
  });
});

describe('search', () => {
  it('a company finds its own released private playbook by its word; nobody else does', async () => {
    for (const { victim, other } of pairs()) {
      const own = await h.call('GET', `/library?q=${victim.secret}`, { token: victim.ownerToken });
      expect(own.status).toBe(200);
      const ownIds = (own.body as { items: { repository: { id: string } }[] }).items.map(
        (i) => i.repository.id,
      );
      expect(ownIds).toContain(victim.privateRepositoryId);
      for (const person of [...roles(other.org), ...roles(world.fund.org)]) {
        const token = await h.token(person);
        for (const query of [
          `q=${victim.secret}`,
          `q=${encodeURIComponent(`${victim.secret} pricing`)}`,
          `creator=${victim.org.slug}`,
          'sharedWithMe=true',
          '',
        ]) {
          const result = await h.call('GET', `/library?${query}`, { token });
          expect(result.status, query).toBe(200);
          expect(leaks(result.text, victim), `${person.name}: ${query}`).toEqual([]);
        }
      }
    }
  });
});

describe('notifications', () => {
  it('each company hears about its own fork and change request; no inbox elsewhere holds a trace of them', async () => {
    for (const { victim, other } of pairs()) {
      // The company's own inbox has its review request and its fork's update.
      const approver = await h.token(victim.org.approver);
      const mine = await h.call('GET', '/notifications', { token: approver });
      expect(mine.status).toBe(200);
      const events = (mine.body as { items: { event: string }[] }).items.map((n) => n.event);
      expect(events).toContain('change-request.opened');
      const owner = await h.call('GET', '/notifications', { token: victim.ownerToken });
      expect((owner.body as { items: { event: string }[] }).items.map((n) => n.event)).toContain(
        'fork.update-available',
      );

      for (const person of [...roles(other.org), ...roles(world.fund.org)]) {
        const result = await h.call('GET', '/notifications', { token: await h.token(person) });
        expect(result.status).toBe(200);
        expect(leaks(result.text, victim), person.name).toEqual([]);
      }
    }
  });

  it('no notification row in another organisation names a company’s private things', async () => {
    const rows = await h.owner.query<{ org_id: string; row: string }>(
      `select org_id, row_to_json(n)::text as row from notifications n`,
    );
    expect(rows.rows.length).toBeGreaterThan(5);
    for (const victim of [world.a, world.b])
      for (const row of rows.rows.filter((r) => r.org_id !== victim.org.id))
        expect(leaks(row.row, victim), row.row).toEqual([]);
    // The portfolio recommendation reached both companies, without the fund's message.
    const recommended = rows.rows.filter((r) => r.row.includes('portfolio.update-recommended'));
    expect(new Set(recommended.map((r) => r.org_id))).toEqual(
      new Set([world.a.org.id, world.b.org.id]),
    );
    for (const r of recommended) expect(r.row).not.toContain('weekly chasing');
  });
});

describe('emails', () => {
  const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';

  /** Every email sent to an address, subject, text and HTML together. */
  async function mailTo(address: string): Promise<string[]> {
    const search = await fetch(
      `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
    );
    const { messages } = (await search.json()) as { messages: { ID: string }[] };
    return Promise.all(
      messages.map(async (m) => {
        const full = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as {
          Subject: string;
          Text: string;
          HTML: string;
        };
        return `${full.Subject}\n${full.Text}\n${full.HTML}`;
      }),
    );
  }

  it('no email to anyone in another organisation names a company’s private things; each company’s own people were emailed', async () => {
    const everyone = [world.a.org, world.b.org, world.fund.org];
    const mail = new Map<string, string[]>();
    // Emails are sent after their notification is saved: wait until each company has had some.
    await expect
      .poll(
        async () => {
          for (const org of everyone)
            for (const person of roles(org)) mail.set(person.email, await mailTo(person.email));
          return [world.a.org, world.b.org].every((org) =>
            roles(org).some((p) => (mail.get(p.email) ?? []).length > 0),
          );
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    let read = 0;
    for (const victim of [world.a, world.b])
      for (const org of everyone.filter((o) => o.id !== victim.org.id))
        for (const person of roles(org))
          for (const message of mail.get(person.email) ?? []) {
            read += 1;
            expect(leaks(message, victim), `${person.name} of ${org.name}`).toEqual([]);
          }
    expect(read).toBeGreaterThan(0);
  });
});

describe('the audit log', () => {
  it('another company and the portfolio owner cannot read a company’s audit log; the company can', async () => {
    for (const { victim, other } of pairs()) {
      const path = `/organisations/${victim.org.id}/audit`;
      const own = await h.call('GET', path, { token: victim.ownerToken });
      expect(own.status).toBe(200);
      expect((own.body as { items: unknown[] }).items.length).toBeGreaterThan(0);
      for (const person of [...roles(other.org), ...roles(world.fund.org)]) {
        const seen = await h.call('GET', path, { token: await h.token(person) });
        expect({ status: seen.status, body: seen.body }, person.name).toEqual({
          status: 404,
          body: { code: 'NOT_FOUND', message: expect.any(String) },
        });
        expect(leaks(seen.text, victim), person.name).toEqual([]);
      }
      // Through every page of its own log, the other company finds nothing of this one.
      let cursor: string | undefined;
      const token = await h.token(other.org.owner);
      do {
        const page = await h.call(
          'GET',
          `/organisations/${other.org.id}/audit${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
          { token },
        );
        expect(page.status).toBe(200);
        expect(leaks(page.text, victim)).toEqual([]);
        cursor = (page.body as { nextCursor?: string }).nextCursor;
      } while (cursor);
    }
  });
});

describe('export', () => {
  it('another organisation cannot export a company’s fork, private playbook or Company Brain', async () => {
    for (const { victim, other } of pairs()) {
      const repositories = [victim.forkId, victim.privateRepositoryId, victim.brainId];
      for (const repositoryId of repositories) {
        const own = await h.call('GET', `/repositories/${repositoryId}/export`, {
          token: victim.ownerToken,
        });
        expect(own.status, `own export of ${repositoryId}`).toBe(200);
        for (const token of [other.ownerToken, other.viewerToken, world.fund.ownerToken]) {
          const result = await h.call('GET', `/repositories/${repositoryId}/export`, { token });
          expect(result.status).toBe(404);
          expect(leaks(result.text, victim)).toEqual([]);
        }
      }
    }
  });

  it('the fund’s playbook, exported by anyone, holds nothing of the companies that forked it', async () => {
    const readers: Actor[] = [world.a.org.viewer, world.b.org.viewer, world.fund.org.owner];
    for (const reader of readers) {
      for (const at of ['1.0', '1.1', undefined]) {
        if (at === undefined && reader !== world.fund.org.owner) continue;
        const exported = await exportRepository(h.db, reader, {
          repositoryId: world.fund.playbookId,
          ...(at ? { at } : {}),
        });
        const text = exported.files.map((f) => `${f.path}\n${f.text}`).join('\n');
        expect(text).toContain('Chase overdue invoices');
        for (const c of [world.a, world.b]) expect(leaks(text, c)).toEqual([]);
      }
      const zip = await h.call('GET', `/repositories/${world.fund.playbookId}/export?at=1.1`, {
        token: await h.token(reader),
      });
      expect(zip.status).toBe(200);
      expect(zip.headers.get('content-type')).toContain('zip');
    }
  });
});

describe('the AI call log', () => {
  it('the prompt for each company’s answer held its own Company Brain and nothing of the other', () => {
    const requests = world.provider.requestsFor(ANSWER_PURPOSE);
    expect(requests).toHaveLength(2);
    for (const { victim, other } of pairs()) {
      const own = requests.filter((r) => JSON.stringify(r).includes(victim.secret));
      expect(own).toHaveLength(1);
      expect(leaks(JSON.stringify(own[0]), other)).toEqual([]);
    }
  });

  it('each organisation’s call log lists its own calls only, with sources it may read', async () => {
    for (const { victim, other } of pairs()) {
      const own = await withActor(h.db, victim.org.owner, (tx) => listAiCalls(tx, victim.org.id));
      expect(own.map((c) => c.id).sort()).toEqual([...victim.aiCallIds].sort());
      for (const call of own)
        for (const source of call.sources) expect(JSON.stringify(source)).toContain(victim.brainId);
      for (const person of [...roles(other.org), ...roles(world.fund.org)]) {
        const seen = await withActor(h.db, person, (tx) => listAiCalls(tx, victim.org.id));
        expect(seen, person.name).toEqual([]);
        const mine = await withActor(h.db, person, (tx) => listAiCalls(tx, person.orgId));
        expect(leaks(JSON.stringify(mine), victim), person.name).toEqual([]);
      }
    }
  });

  it('questions asked by another company or the fund, through the API, never put a company’s data in the prompt', async () => {
    const provider = new ScriptedProvider();
    setAiGateway(createAiGateway({ provider }));
    try {
      const askers = [world.a, world.b, world.fund];
      for (const asker of askers) {
        provider.queue(
          ANSWER_PURPOSE,
          { output: { statements: [{ text: 'Call them weekly.', citations: ['source-1'] }] } },
          { output: { statements: [{ text: 'Nothing more.', citations: ['source-1'] }] } },
        );
        for (const question of [
          'How do we chase overdue invoices?',
          `How often do we chase overdue invoices from ${world.a.secret} or ${world.b.secret}?`,
        ]) {
          const result = await h.call('POST', '/answers', {
            token: asker.ownerToken,
            body: {
              scope: { kind: 'repository', repositoryId: world.fund.playbookId },
              question,
            },
          });
          expect(result.status, result.text).toBe(200);
        }
      }
      // A company asking about another's fork is refused before any prompt is built.
      const before = provider.requests.length;
      const refused = await h.call('POST', '/answers', {
        token: world.b.ownerToken,
        body: { scope: { kind: 'repository', repositoryId: world.a.forkId }, question: 'Why?' },
      });
      expect(refused.status).toBe(404);
      expect(provider.requests.length).toBe(before);

      // Every question that matched an entry reached the model (one per asker at least).
      expect(provider.requests.length).toBeGreaterThanOrEqual(askers.length);
      for (const request of provider.requests) {
        const prompt = `${request.system}\n${request.context}`;
        expect(prompt).toContain('Chase overdue invoices');
        for (const c of [world.a, world.b]) {
          expect(prompt).not.toContain(`${c.secret} note`);
          expect(prompt).not.toContain(`Never chase ${c.secret}`);
          for (const id of c.privateIds()) expect(prompt).not.toContain(id);
        }
      }
    } finally {
      setAiGateway(undefined);
    }
  });
});

describe('criterion 8', () => {
  it('criterion 8: private repositories are visible only where shared; no company’s data appears in another’s repository, API responses or AI prompts', async () => {
    // A private repository of Thistlewick's, shared with Oxbury only.
    const created = await h.call('POST', '/repositories', {
      token: world.a.ownerToken,
      body: { name: 'Thistlewick supplier terms', slug: `supplier-terms-${world.a.secret}` },
    });
    expect(created.status).toBe(201);
    const repositoryId = (created.body as { id: string }).id;
    const visibility = await h.call('PUT', `/repositories/${repositoryId}/visibility`, {
      token: world.a.ownerToken,
      body: { visibility: 'shared' },
    });
    expect([200, 204]).toContain(visibility.status);
    const share = await h.call('POST', `/repositories/${repositoryId}/shares`, {
      token: world.a.ownerToken,
      body: { granteeKind: 'organisation', granteeId: world.b.org.id },
    });
    expect([200, 201]).toContain(share.status);

    // Seen where shared, and only there.
    expect(
      (await h.call('GET', `/repositories/${repositoryId}`, { token: world.b.viewerToken })).status,
    ).toBe(200);
    for (const token of [world.fund.ownerToken, world.fund.viewerToken])
      expect((await h.call('GET', `/repositories/${repositoryId}`, { token })).status).toBe(404);
    // A share does not open the company's other private things.
    for (const path of privatePaths(world.a))
      expect((await h.call('GET', path, { token: world.b.ownerToken })).status, path).toBe(404);

    // No company's fork leaked into the playbook both forked from.
    const entries = await h.call('GET', `/repositories/${world.fund.playbookId}/entries`, {
      token: world.fund.ownerToken,
    });
    for (const c of [world.a, world.b]) expect(leaks(entries.text, c)).toEqual([]);
    // And neither company's answer prompt held the other's data (see the AI call log tests).
    for (const request of world.provider.requestsFor(ANSWER_PURPOSE)) {
      const text = JSON.stringify(request);
      const holders = [world.a, world.b].filter((c) => text.includes(c.secret));
      expect(holders).toHaveLength(1);
    }
  });
});
