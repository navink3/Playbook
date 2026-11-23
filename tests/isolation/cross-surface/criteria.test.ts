/**
 * WP-36: one named test for each of the acceptance criteria in PLAN.md section 1.4 that a program
 * can prove through the REST API, the MCP server and the connector runtime (criterion 8 is in
 * surfaces.test.ts, criterion 9's journey in tests/e2e/journey.spec.ts). Each works as a program
 * with an access token would, against real PostgreSQL as hub_app; anything the API cannot do
 * yet is set up through @hub/core as the organisation's own people.
 *
 * Organisations: Fennick Advisory (the expert), Saltash Ropeworks (the company) and Gorsedale Hub
 * Staff (an operator organisation).
 *
 * A test that finds a defect is it.fails, named with its defect number (see
 * docs/operations/test-report.md), so the suite passes and the test flips once it is fixed.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@hub/automation';
import { createConnection, createConnectorRuntime, grantTools } from '@hub/connectors';
import { findBannedTerms, HubError, type AutomationSpec } from '@hub/contracts';
import { createDataset, putBrainEntry, setAiGateway, stopJobQueue } from '@hub/core';
import { entriesAt, expectStatus, newRepository, release, writeVersion } from './rest.js';
import {
  callTool,
  createApiHarness,
  toolErrorCode,
  type ApiHarness,
  type Organisation,
} from './web.js';

let h: ApiHarness;
let expert: Organisation;
let company: Organisation;
let operator: Organisation;
let t: {
  expertOwner: string;
  expertEditor: string;
  companyOwner: string;
  companyEditor: string;
  companyApprover: string;
  companyViewer: string;
  operatorOwner: string;
};

const run = randomBytes(3).toString('hex');

beforeAll(async () => {
  h = await createApiHarness();
  expert = await h.organisation({ name: 'Fennick Advisory' });
  company = await h.organisation({ name: 'Saltash Ropeworks' });
  operator = await h.organisation({ name: 'Gorsedale Hub Staff', operator: true });
  t = {
    expertOwner: await h.token(expert.owner),
    expertEditor: await h.token(expert.editor),
    companyOwner: await h.token(company.owner),
    companyEditor: await h.token(company.editor),
    companyApprover: await h.token(company.approver),
    companyViewer: await h.token(company.viewer),
    operatorOwner: await h.token(operator.owner),
  };
}, 120_000);

afterAll(async () => {
  setAiGateway(undefined);
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

const principle = (name: string, statement: string) => ({
  typeId: 'hub.principle',
  data: { name, statement },
});
const rule = (name: string, when: string, then: string) => ({
  typeId: 'hub.decision-rule',
  data: { name, when, then },
});

/** The error body of a refused request. */
interface ErrorBody {
  code: string;
  message: string;
  field?: string;
  details?: { issues?: { field: string; code: string; message: string }[] };
}

/** A public playbook of the expert's with a principle and a rule, released as 1.0. */
async function playbook(name: string, options: { acceptsContributions?: boolean } = {}) {
  const repositoryId = await newRepository(h, t.expertOwner, {
    name,
    summary: 'Collect cash sooner.',
    visibility: 'public',
  });
  if (options.acceptsContributions)
    expectStatus(
      await h.call('PATCH', `/repositories/${repositoryId}`, {
        token: t.expertOwner,
        body: { acceptsContributions: true },
      }),
      200,
    );
  const first = await writeVersion(h, t.expertEditor, repositoryId, 'First version', [
    principle('Cash before profit', 'Fix the cash cycle before chasing margin.'),
    rule('Chase overdue invoices', 'An invoice is 30 days overdue.', 'Call the customer.'),
  ]);
  const releaseId = await release(h, t.expertOwner, repositoryId, '1.0');
  return {
    repositoryId,
    releaseId,
    principleId: first.entryIds[0]!,
    ruleId: first.entryIds[1]!,
  };
}

/** Forks a release into the company through the API; the fork's id. */
async function fork(repositoryId: string, releaseId: string): Promise<string> {
  const forked = await h.call('POST', `/repositories/${repositoryId}/forks`, {
    token: t.companyOwner,
    body: { releaseId, acceptLicence: true, slug: `fork-${randomUUID().slice(0, 8)}` },
  });
  expectStatus(forked, 201, 'fork');
  return (forked.body as { id: string }).id;
}

describe('acceptance criteria', () => {
  it('criterion 1: any past state can be viewed; any two versions compared in plain language', async () => {
    const repositoryId = await newRepository(h, t.expertOwner, { name: 'Fennick working capital' });
    const v1 = await writeVersion(h, t.expertEditor, repositoryId, 'First principle and metric', [
      principle('Cash before profit', 'Fix the cash cycle before chasing margin.'),
      {
        typeId: 'hub.metric',
        data: { name: 'Days sales outstanding', definition: 'Days taken to collect payment.' },
      },
    ]);
    await release(h, t.expertOwner, repositoryId, '1.0');
    const [principleId, metricId] = v1.entryIds as [string, string];
    const v2 = await writeVersion(h, t.expertEditor, repositoryId, 'Sharpened the principle', [
      {
        entryId: principleId,
        ...principle('Cash before profit', 'Fix the cash cycle first, then chase margin.'),
      },
    ]);
    const v3 = await writeVersion(
      h,
      t.expertEditor,
      repositoryId,
      'Took out the metric, added a rule',
      [rule('Chase overdue invoices', 'An invoice is 30 days overdue.', 'Call the customer.')],
      [metricId],
    );

    // Every past state opens exactly as it was, by version and by release number.
    const at1 = await entriesAt(h, t.expertOwner, repositoryId, v1.versionId);
    expect([...at1.keys()].sort()).toEqual(['Cash before profit', 'Days sales outstanding']);
    expect(at1.get('Cash before profit')?.statement).toBe(
      'Fix the cash cycle before chasing margin.',
    );
    expect(await entriesAt(h, t.expertOwner, repositoryId, '1.0')).toEqual(at1);
    const at2 = await entriesAt(h, t.expertOwner, repositoryId, v2.versionId);
    expect(at2.get('Cash before profit')?.statement).toBe(
      'Fix the cash cycle first, then chase margin.',
    );
    const at3 = await entriesAt(h, t.expertOwner, repositoryId, v3.versionId);
    expect([...at3.keys()].sort()).toEqual(['Cash before profit', 'Chase overdue invoices']);
    const old = await h.call(
      'GET',
      `/repositories/${repositoryId}/entries/${metricId}?at=${v1.versionId}`,
      { token: t.expertOwner },
    );
    expectStatus(old, 200, 'a removed entry at an old version');
    const history = await h.call('GET', `/repositories/${repositoryId}/versions`, {
      token: t.expertOwner,
    });
    const messages = (history.body as { items: { message: string }[] }).items.map((v) => v.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        'First principle and metric',
        'Sharpened the principle',
        'Took out the metric, added a rule',
      ]),
    );

    // Any two versions compared: every change, each in a plain sentence naming the entry.
    const compared = await h.call(
      'GET',
      `/repositories/${repositoryId}/compare?from=${v1.versionId}&to=${v3.versionId}`,
      { token: t.expertOwner },
    );
    expectStatus(compared, 200, 'compare');
    const comparison = compared.body as {
      changes: { title: string; change: string }[];
      summary: string[];
    };
    expect(
      comparison.changes.map((c) => `${c.change} ${c.title}`).sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      'added Chase overdue invoices',
      'changed Cash before profit',
      'removed Days sales outstanding',
    ]);
    const summary = comparison.summary.join('\n');
    for (const title of ['Chase overdue invoices', 'Cash before profit', 'Days sales outstanding'])
      expect(summary).toContain(title);
    expect(summary).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{40}|hub\.[a-z-]+/);
    expect(findBannedTerms(summary)).toEqual([]);
    // Between releases too, and either way round.
    const backwards = await h.call(
      'GET',
      `/repositories/${repositoryId}/compare?from=${v3.versionId}&to=1.0`,
      { token: t.expertOwner },
    );
    expectStatus(backwards, 200, 'compare backwards');
    expect((backwards.body as { summary: string[] }).summary.length).toBeGreaterThan(0);
  });

  it('criterion 2: a fork records its source and version; a release is pulled into a customised fork, overlaps resolved, nothing overwritten silently', async () => {
    const source = await playbook('Fennick cash playbook');
    const forkId = await fork(source.repositoryId, source.releaseId);

    const origin = await h.call('GET', `/repositories/${forkId}/source`, { token: t.companyOwner });
    expectStatus(origin, 200, 'fork source');
    expect(origin.text).toContain(source.repositoryId);
    expect(origin.text).toContain('"1.0"');

    // The company customises its fork; the expert then changes the same field and releases 1.1.
    await writeVersion(h, t.companyEditor, forkId, 'Our emphasis', [
      {
        entryId: source.principleId,
        ...principle('Cash before profit', 'Fix the cash cycle first, starting with top accounts.'),
      },
    ]);
    await writeVersion(h, t.expertEditor, source.repositoryId, 'Quarterly margin, weekly chase', [
      {
        entryId: source.principleId,
        ...principle('Cash before profit', 'Fix the cash cycle, then review margin each quarter.'),
      },
      {
        entryId: source.ruleId,
        ...rule('Chase overdue invoices', 'An invoice is 30 days overdue.', 'Call every Monday.'),
      },
    ]);
    const release11 = await release(h, t.expertOwner, source.repositoryId, '1.1');
    const before = await entriesAt(h, t.companyOwner, forkId);

    const previewed = await h.call('POST', `/repositories/${forkId}/updates/preview`, {
      token: t.companyEditor,
      body: { toReleaseId: release11 },
    });
    expectStatus(previewed, 200, 'preview');
    const preview = previewed.body as {
      updateId: string;
      incoming: { entryId: string; conflicts?: boolean }[];
      conflicts: { id: string; entryId: string; ours: unknown; theirs: unknown }[];
    };
    expect(preview.incoming.map((c) => c.entryId).sort()).toEqual(
      [source.principleId, source.ruleId].sort(),
    );
    const overlap = preview.conflicts.find((c) => c.entryId === source.principleId);
    expect(overlap).toMatchObject({
      ours: 'Fix the cash cycle first, starting with top accounts.',
      theirs: 'Fix the cash cycle, then review margin each quarter.',
    });
    // Previewing changed nothing.
    expect(await entriesAt(h, t.companyOwner, forkId)).toEqual(before);

    // Applying without a choice for every change, or without resolving the overlap, is refused.
    const apply = (body: Record<string, unknown>) =>
      h.call('POST', `/repositories/${forkId}/updates`, {
        token: t.companyEditor,
        body: { updateId: preview.updateId, ...body },
      });
    const undecided = await apply({ decisions: [] });
    expect(undecided.status, undecided.text).toBe(422);
    const issues = (undecided.body as ErrorBody).details?.issues?.map((i) => i.message) ?? [];
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"Cash before profit"'),
        expect.stringContaining('"Chase overdue invoices"'),
      ]),
    );
    const unresolved = await apply({
      decisions: [
        { entryId: source.principleId, decision: 'accept' },
        { entryId: source.ruleId, decision: 'accept' },
      ],
    });
    // The overlap needs a resolution: refused as a conflict, naming it.
    expect(unresolved.status, unresolved.text).toBe(409);
    expect(unresolved.text).toContain(overlap!.id);
    expect(await entriesAt(h, t.companyOwner, forkId)).toEqual(before);

    // Resolved by hand, one change taken and one declined.
    const resolved = 'Fix the cash cycle first, starting with top accounts; margin each quarter.';
    const applied = await apply({
      decisions: [
        { entryId: source.principleId, decision: 'accept' },
        { entryId: source.ruleId, decision: 'decline' },
      ],
      resolutions: [{ conflictId: overlap!.id, choice: 'edited', value: resolved }],
    });
    expectStatus(applied, 201, 'apply');
    const after = await entriesAt(h, t.companyOwner, forkId);
    expect(after.get('Cash before profit')?.statement).toBe(resolved);
    expect(after.get('Chase overdue invoices')?.then).toBe('Call the customer.');
    const now = await h.call('GET', `/repositories/${forkId}/source`, { token: t.companyOwner });
    expect(now.text).toContain('"1.1"');
  });

  it('criterion 3: a contribution back contains knowledge only', async () => {
    const source = await playbook('Fennick contributions playbook', { acceptsContributions: true });
    const forkId = await fork(source.repositoryId, source.releaseId);
    const secret = `saltash-${run}`;
    const { entryIds } = await writeVersion(h, t.companyEditor, forkId, `Our ${secret} changes`, [
      {
        entryId: source.ruleId,
        ...rule('Chase overdue invoices', 'An invoice is 30 days overdue.', 'Call and email.'),
      },
      principle('Weekly cash huddle', 'Review cash with the team every week.'),
      {
        typeId: 'hub.private-note',
        data: {
          name: `Board note ${secret}`,
          about: { entryId: source.principleId },
          body: `Our ${secret} margin target is 14 per cent.`,
        },
      },
    ]);
    const [, huddleId, noteId] = entryIds as [string, string, string];

    const previewed = await h.call('POST', `/repositories/${forkId}/contributions/preview`, {
      token: t.companyEditor,
      body: { entryIds: [source.ruleId, huddleId, noteId] },
    });
    expectStatus(previewed, 200, 'contribution preview');
    const preview = previewed.body as {
      contentId: string;
      entries: { entryId: string; typeId: string }[];
      removed: { entryId: string }[];
      blocked: unknown[];
    };
    expect(preview.entries.map((e) => e.entryId).sort()).toEqual([source.ruleId, huddleId].sort());
    expect(preview.removed.map((r) => r.entryId)).toContain(noteId);
    expect(preview.blocked).toEqual([]);

    const sent = await h.call('POST', `/repositories/${forkId}/contributions`, {
      token: t.companyEditor,
      body: {
        entryIds: [source.ruleId, huddleId, noteId],
        title: 'Email as well as call',
        expectedContentId: preview.contentId,
      },
    });
    expectStatus(sent, 201, 'contribution');
    const number = (sent.body as { number: number }).number;

    // What reached the expert: knowledge only, nothing of the company's note or its messages.
    const seen = [
      await h.call('GET', `/repositories/${source.repositoryId}/change-requests/${number}`, {
        token: t.expertOwner,
      }),
      await h.call(
        'GET',
        `/repositories/${source.repositoryId}/change-requests/${number}/changes`,
        { token: t.expertOwner },
      ),
    ];
    for (const result of seen) {
      expectStatus(result, 200);
      expect(result.text).not.toContain(secret);
      expect(result.text).not.toContain(noteId);
      expect(result.text).not.toContain('hub.private-note');
    }
    expect(seen[1]!.text).toContain('Call and email.');
    expect(seen[1]!.text).toContain('Weekly cash huddle');
    // Nothing of the note is stored anywhere in the expert's repository.
    const stored = await h.owner.query<{ row: string }>(
      `select row_to_json(o)::text as row from objects o where org_id = $1`,
      [expert.id],
    );
    for (const { row } of stored.rows) expect(row).not.toContain(secret);
  });

  it('criterion 4: invalid data (wrong type, missing field, unknown unit) is rejected with a clear error, from a person, a connector or an agent', async () => {
    const repositoryId = await newRepository(h, t.companyOwner, { name: 'Saltash methods' });
    const draft = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
      token: t.companyEditor,
      body: {},
    });
    const draftId = (draft.body as { id: string }).id;
    const bad = {
      'wrong type': {
        typeId: 'hub.principle',
        typeVersion: 1,
        data: { name: 'Cash first', statement: 42 },
      },
      'missing field': { typeId: 'hub.principle', typeVersion: 1, data: { name: 'Cash first' } },
      'unknown unit': {
        typeId: 'hub.step',
        typeVersion: 1,
        data: {
          name: 'Count the stock',
          instruction: 'Count every shelf.',
          typicalDuration: { value: 3, unit: 'fortnights-ish' },
        },
      },
    };
    const expected: Record<keyof typeof bad, string> = {
      'wrong type': '/data/statement',
      'missing field': '/data/statement',
      'unknown unit': '/data/typicalDuration/unit',
    };

    // A person, through the API.
    for (const [what, body] of Object.entries(bad) as [keyof typeof bad, unknown][]) {
      const result = await h.call(
        'PUT',
        `/repositories/${repositoryId}/drafts/${draftId}/entries/${randomUUID()}`,
        { token: t.companyEditor, body },
      );
      expect(result.status, `${what}: ${result.text}`).toBe(422);
      const error = result.body as ErrorBody;
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.details?.issues?.map((i) => i.field)).toContain(expected[what]);
      expect(error.details?.issues?.every((i) => i.message.length > 10)).toBe(true);
    }

    // An agent, through MCP.
    const agentId = await h.agent(company);
    const agentToken = await h.token(company.editor, ['read', 'write'], agentId);
    const agentDraft = await callTool(h.db, agentToken, 'create_draft', {
      repositoryId,
      body: {},
    });
    const agentDraftId = (JSON.parse(agentDraft.result.content[0]!.text) as { id: string }).id;
    for (const [what, body] of Object.entries(bad) as [keyof typeof bad, unknown][]) {
      const { result } = await callTool(h.db, agentToken, 'put_draft_entry', {
        repositoryId,
        draftId: agentDraftId,
        entryId: randomUUID(),
        body,
      });
      expect(toolErrorCode(result), what).toBe('VALIDATION_FAILED');
      expect(result.content[0]!.text, what).toContain(expected[what]);
    }

    // A connector: the built-in test app, through the connector runtime.
    const { connection } = await createConnection(h.db, company.owner, {
      connectorId: 'hub-test',
      name: 'Saltash test app',
      credentials: { apiKey: 'a-long-test-key' },
    });
    await grantTools(h.db, company.owner, {
      connectionId: connection.id,
      toolIds: ['create-record', 'list-records'],
    });
    const runtime = createConnectorRuntime({ db: h.db, actor: company.owner });
    const refused = await runtime
      .callTool(company.id, connection.id, 'create-record', { title: 42 }, { mode: 'live' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(refused).toBeInstanceOf(HubError);
    expect((refused as HubError).code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify((refused as HubError).details)).toContain('/title');

    // And nothing invalid was stored.
    const saved = await h.call('GET', `/repositories/${repositoryId}/drafts/${draftId}`, {
      token: t.companyEditor,
    });
    expect(saved.text).not.toContain('Count the stock');
  });

  it('criterion 5: every fact links to its source; every piece of knowledge shows its author', async () => {
    // Knowledge: each entry of a playbook, read by another company, shows who wrote it.
    const source = await playbook('Fennick authorship playbook');
    const listed = await h.call(
      'GET',
      `/repositories/${source.repositoryId}/entries?withAuthorship=true`,
      { token: t.companyViewer },
    );
    expectStatus(listed, 200);
    const entries = (listed.body as { items: { title: string; authorship?: unknown }[] }).items;
    expect(entries).toHaveLength(2);
    for (const entry of entries)
      expect(entry.authorship, entry.title).toMatchObject({ createdBy: { id: expert.editor.id } });

    // A fact: with no source, refused; with one, every reader sees it resolved.
    await expect(
      putBrainEntry(h.db, company.editor, {
        entry: { typeId: 'hub.company.fact', data: { name: 'Largest customer', statement: 'X' } },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const { dataset } = await createDataset(h.db, company.editor, {
      name: 'Saltash customer sales',
      fileName: 'sales.csv',
      bytes: new Uint8Array(Buffer.from('Customer,Amount\nAcme,1200\nBolt,800\n', 'utf8')),
    });
    const put = await putBrainEntry(h.db, company.editor, {
      entry: {
        typeId: 'hub.company.fact',
        data: { name: 'Largest customer', statement: 'Acme buys the most from us.' },
      },
      provenance: {
        basis: 'verified-fact',
        sources: [{ kind: 'dataset', datasetId: dataset.id, version: 1 }],
      },
    });
    const draft = `/repositories/${put.repositoryId}/drafts/${put.draftId}`;
    expectStatus(
      await h.call('POST', `${draft}/versions`, {
        token: t.companyEditor,
        body: { message: 'Largest customer' },
      }),
      201,
    );
    expectStatus(await h.call('POST', `${draft}/publish`, { token: t.companyOwner }), 200);
    const facts = await h.call(
      'GET',
      `/repositories/${put.repositoryId}/entries?withProvenance=true&withAuthorship=true`,
      { token: t.companyViewer },
    );
    expectStatus(facts, 200);
    const fact = (
      facts.body as {
        items: {
          title: string;
          basis?: string;
          sources?: { href?: string; label: string; accessible: boolean }[];
          authorship?: { createdBy?: { id: string } };
        }[];
      }
    ).items.find((e) => e.title === 'Largest customer');
    expect(fact?.basis).toBe('verified-fact');
    expect(fact?.sources).toEqual([
      expect.objectContaining({
        label: 'Saltash customer sales, version 1',
        accessible: true,
        href: `/data/${dataset.id}`,
      }),
    ]);
    expect(fact?.authorship?.createdBy?.id).toBe(company.editor.id);
  });

  it.fails(
    'D-02 criterion 5: a Company Brain fact written through the API without a source never reaches the Company Brain',
    async () => {
      const brain = await h.call('GET', `/organisations/${company.id}/brain`, {
        token: t.companyEditor,
      });
      expectStatus(brain, 200);
      const brainId = (brain.body as { repository: { id: string } }).repository.id;
      const draft = await h.call('POST', `/repositories/${brainId}/drafts`, {
        token: t.companyEditor,
        body: {},
      });
      expectStatus(draft, 201);
      const path = `/repositories/${brainId}/drafts/${(draft.body as { id: string }).id}`;
      // Through the API (and so MCP put_draft_entry) the fact goes in with no basis and no source:
      // it is saved as an assumption with no source instead of being refused.
      const put = await h.call('PUT', `${path}/entries/${randomUUID()}`, {
        token: t.companyEditor,
        body: {
          typeId: 'hub.company.fact',
          typeVersion: 1,
          data: { name: 'Unsourced claim', statement: 'Nobody knows where this came from.' },
        },
      });
      if (put.status === 422) return;
      await h.call('POST', `${path}/versions`, {
        token: t.companyEditor,
        body: { message: 'Unsourced' },
      });
      const published = await h.call('POST', `${path}/publish`, { token: t.companyOwner });
      if (published.status >= 400) return;
      const facts = await h.call('GET', `/repositories/${brainId}/entries?withProvenance=true`, {
        token: t.companyViewer,
      });
      const fact = (facts.body as { items: { title: string; sources?: unknown[] }[] }).items.find(
        (e) => e.title === 'Unsourced claim',
      );
      expect(fact, 'the unsourced fact is in the Company Brain').toBeUndefined();
    },
  );

  it('criterion 6: an automation is a versioned spec, cannot run before approval, and each run is logged and attributed', async () => {
    const repositoryId = await newRepository(h, t.companyOwner, { name: 'Saltash automations' });
    const spec = (expression: string): AutomationSpec => ({
      specVersion: 1,
      name: 'Weekly rope order totals',
      trigger: { kind: 'manual' },
      inputs: [],
      steps: [{ id: 'total', kind: 'calculate', label: 'Add up', config: { expression } }],
    });
    const created = await h.call('POST', `/organisations/${company.id}/automations`, {
      token: t.companyEditor,
      body: { repositoryId, name: 'Weekly rope order totals', spec: spec('1200 + 300') },
    });
    expectStatus(created, 201, 'create automation');
    const automationId = (created.body as { id: string }).id;

    // Not approved: no live run, for anyone, and no approval before a test.
    for (const token of [t.companyEditor, t.companyOwner, t.companyApprover]) {
      const refused = await h.call('POST', `/automations/${automationId}/runs`, {
        token,
        body: {},
      });
      expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);
    }
    expect(
      (await h.call('POST', `/automations/${automationId}/approve`, { token: t.companyApprover }))
        .status,
    ).toBeGreaterThanOrEqual(400);

    // Tested, then approved by someone who did not build it, then switched on.
    const runner = createRunner({
      executors: builtInStepExecutors() as AnyStepExecutor[],
      createServices: (db, actor, record) => createStepServices(db, actor, record),
    });
    const tested = await h.call('POST', `/automations/${automationId}/test-runs`, {
      token: t.companyEditor,
      body: {},
    });
    expectStatus(tested, 201, 'test run');
    const testRunId = (tested.body as { id: string }).id;
    expect((await runner.advance(h.db, { orgId: company.id, runId: testRunId })).outcome).toBe(
      'succeeded',
    );
    const selfApproval = await h.call('POST', `/automations/${automationId}/approve`, {
      token: t.companyEditor,
    });
    expect(selfApproval.status).toBeGreaterThanOrEqual(400);
    expectStatus(
      await h.call('POST', `/automations/${automationId}/approve`, { token: t.companyApprover }),
      200,
      'approve',
    );
    expect(
      (await h.call('POST', `/automations/${automationId}/runs`, { token: t.companyEditor }))
        .status,
    ).toBeGreaterThanOrEqual(400);
    expectStatus(
      await h.call('POST', `/automations/${automationId}/activate`, { token: t.companyApprover }),
      200,
      'activate',
    );

    // A live run, logged with who started it, who approved the workflow and its version.
    const started = await h.call('POST', `/automations/${automationId}/runs`, {
      token: t.companyEditor,
      body: {},
    });
    expectStatus(started, 201, 'run');
    const runId = (started.body as { id: string }).id;
    expect((await runner.advance(h.db, { orgId: company.id, runId })).outcome).toBe('succeeded');
    const record = await h.call('GET', `/runs/${runId}`, { token: t.companyViewer });
    expectStatus(record, 200);
    expect(record.body).toMatchObject({
      mode: 'live',
      status: 'succeeded',
      startedBy: { id: company.editor.id },
    });
    // The run is attributed to the workflow version that ran, which is the approved one.
    const automation = await h.call('GET', `/automations/${automationId}`, {
      token: t.companyViewer,
    });
    expect(automation.text).toContain(company.approver.id);
    expect(automation.text).toContain((record.body as { specCommitId: string }).specCommitId);
    const audit = await h.owner.query<{ action: string; actor_id: string; resource_id: string }>(
      `select action, actor_id, resource_id from audit_log where org_id = $1 and resource_id in ($2, $3)`,
      [company.id, automationId, runId],
    );
    expect(audit.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actor_id: company.editor.id }),
        expect.objectContaining({ actor_id: company.approver.id }),
      ]),
    );

    // The spec is versioned: changing it makes a new version and it needs approval again.
    const versionsBefore = await h.call('GET', `/repositories/${repositoryId}/versions`, {
      token: t.companyViewer,
    });
    const changed = await h.call('PUT', `/automations/${automationId}/spec`, {
      token: t.companyEditor,
      body: { spec: spec('1200 + 400'), message: 'Counted the extra order' },
    });
    expectStatus(changed, 200, 'change spec');
    expect((changed.body as { state: string }).state).not.toBe('active');
    const versionsAfter = await h.call('GET', `/repositories/${repositoryId}/versions`, {
      token: t.companyViewer,
    });
    expect((versionsAfter.body as { items: unknown[] }).items.length).toBe(
      (versionsBefore.body as { items: unknown[] }).items.length + 1,
    );
    const again = await h.call('POST', `/automations/${automationId}/runs`, {
      token: t.companyEditor,
      body: {},
    });
    expect(again.status).toBeGreaterThanOrEqual(400);
  });

  it('criterion 6: an organisation reads its own audit log through the API', async () => {
    const result = await h.call('GET', `/organisations/${company.id}/audit`, {
      token: t.companyOwner,
    });
    expect(result.status, result.text).toBe(200);
    // Who approved the automation is there, and nothing of another organisation's.
    const approvals = await h.call(
      'GET',
      `/organisations/${company.id}/audit?action=automation.approve`,
      { token: t.companyOwner },
    );
    const items = (approvals.body as { items: { actor: { id: string; orgId: string } }[] }).items;
    expect(items.map((e) => e.actor.id)).toContain(company.approver.id);
    expect(items.every((e) => e.actor.orgId === company.id)).toBe(true);
  });

  it('criterion 7: a new entry type, playbook or automation recipe is published as data, with no code change', async () => {
    // An entry type, published by an operator, is usable at once by a company.
    const typeId = `gorsedale.rope-grade-${run}`;
    const published = await h.call('POST', '/operators/entry-types', {
      token: t.operatorOwner,
      body: {
        id: typeId,
        version: 1,
        label: 'Rope grade',
        pluralLabel: 'Rope grades',
        description: 'A grade of rope and what it is good for.',
        category: 'knowledge',
        sharingClass: 'knowledge',
        allowedIn: ['knowledge'],
        titleField: 'name',
        fields: [
          { key: 'name', label: 'Name', kind: 'text', required: true },
          { key: 'breakingLoad', label: 'Breaking load', kind: 'quantity', dimension: 'mass' },
        ],
      },
    });
    expectStatus(published, 201, 'publish entry type');
    const repositoryId = await newRepository(h, t.companyOwner, { name: 'Saltash rope grades' });
    await writeVersion(h, t.companyEditor, repositoryId, 'Our grades', [
      { typeId, data: { name: 'Marine grade', breakingLoad: { value: 900, unit: 'kg' } } },
    ]);
    expect((await entriesAt(h, t.companyViewer, repositoryId)).get('Marine grade')).toBeTruthy();
    const wrong = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
      token: t.companyEditor,
      body: {},
    });
    const invalid = await h.call(
      'PUT',
      `/repositories/${repositoryId}/drafts/${(wrong.body as { id: string }).id}/entries/${randomUUID()}`,
      {
        token: t.companyEditor,
        body: {
          typeId,
          typeVersion: 1,
          data: { name: 'Bad', breakingLoad: { value: 9, unit: 'm' } },
        },
      },
    );
    expect(invalid.status, invalid.text).toBe(422);

    // A playbook, as data: an exported folder of Markdown files imported into a new repository.
    const imported = await newRepository(h, t.expertOwner, { name: 'Fennick imported playbook' });
    const form = new FormData();
    form.set(
      'file',
      new File(
        [
          '---\nformat: hub-entry-v1\ntype: hub.principle\ntypeVersion: 1\ndata:\n  name: Imported principle\n  statement: Written in a text editor, published as data.\n---\n',
        ],
        'principle.md',
        { type: 'text/markdown' },
      ),
    );
    const result = await h.call('POST', `/repositories/${imported}/import`, {
      token: t.expertEditor,
      form,
    });
    expectStatus(result, 201, 'import');
    expect(result.text).toContain('Imported principle');

    // An automation recipe, as data: a playbook entry with a workflow template becomes a draft
    // automation for a company that forks it and links its data, with no AI and no code.
    const recipeSource = await newRepository(h, t.expertOwner, {
      name: 'Fennick stock playbook',
      visibility: 'public',
    });
    const requirementId = randomUUID();
    const recipeId = randomUUID();
    await writeVersion(h, t.expertEditor, recipeSource, 'Stock recipe', [
      {
        entryId: requirementId,
        typeId: 'hub.data-requirement',
        data: { name: 'Stock on hand', description: 'Coils in the store.', dataKind: 'number' },
      },
      {
        entryId: recipeId,
        typeId: 'hub.automation-recipe',
        data: {
          name: 'Stock alert',
          purpose: 'Warn the buyer when stock runs low.',
          requires: [{ entryId: requirementId }],
          specTemplate: {
            specVersion: 1,
            name: 'Stock alert',
            trigger: { kind: 'manual' },
            inputs: [
              {
                key: 'stock',
                label: 'Stock on hand',
                kind: 'number',
                binding: { kind: 'requirement', entryId: requirementId },
              },
            ],
            steps: [
              {
                id: 'warn',
                kind: 'notify',
                label: 'Warn the buyer',
                config: { recipients: { roles: ['editor'] }, message: 'Stock is running low.' },
              },
            ],
          },
        },
      },
    ]);
    const recipeRelease = await release(h, t.expertOwner, recipeSource, '1.0');
    const forkId = await fork(recipeSource, recipeRelease);
    const fact = await putBrainEntry(h.db, company.editor, {
      entry: {
        typeId: 'hub.company.fact',
        data: { name: 'Coils in store', statement: 'We hold 120 coils.' },
      },
      provenance: {
        basis: 'verified-fact',
        sources: [
          { kind: 'person', userId: company.editor.id, statedAt: new Date().toISOString() },
        ],
      },
    });
    const draft = `/repositories/${fact.repositoryId}/drafts/${fact.draftId}`;
    await h.call('POST', `${draft}/versions`, {
      token: t.companyEditor,
      body: { message: 'Coils' },
    });
    await h.call('POST', `${draft}/publish`, { token: t.companyOwner });
    const linked = await h.call(
      'PUT',
      `/repositories/${forkId}/adaptation/links/${requirementId}`,
      {
        token: t.companyEditor,
        body: { source: { kind: 'brain-entry', entryId: fact.entryId } },
      },
    );
    expect([200, 201], linked.text).toContain(linked.status);
    const generated = await h.call('POST', `/organisations/${company.id}/automations/generate`, {
      token: t.companyEditor,
      body: { from: 'recipe', forkRepositoryId: forkId, recipeEntryId: recipeId },
    });
    expectStatus(generated, 201, 'generate from recipe');
    expect(generated.body).toMatchObject({ aiUsed: false, automation: { state: 'draft' } });
  });

  it('criterion 9: core modules have tests', () => {
    const root = join(import.meta.dirname, '..', '..', '..');
    const filesUnder = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? filesUnder(path) : [path];
      });
    const tests = (dir: string) => filesUnder(dir).filter((f) => /\.test\.tsx?$/.test(f));

    // Every package and app has tests of its own.
    for (const group of ['packages', 'apps'])
      for (const name of readdirSync(join(root, group))) {
        const dir = join(root, group, name);
        if (!statSync(dir).isDirectory()) continue;
        expect(tests(dir).length, `${group}/${name}`).toBeGreaterThan(0);
      }

    // Every module of packages/core has a test that calls something it exports.
    const core = join(root, 'packages', 'core');
    const testText = tests(core)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const modules = readdirSync(join(core, 'src')).filter((m) =>
      statSync(join(core, 'src', m)).isDirectory(),
    );
    expect(modules.length).toBeGreaterThan(20);
    const untested: string[] = [];
    for (const module of modules) {
      const files = filesUnder(join(core, 'src', module)).filter((f) => /\.tsx?$/.test(f));
      const names = new Set<string>();
      for (const file of files)
        for (const match of readFileSync(file, 'utf8').matchAll(
          /export\s+(?:async\s+)?(?:const|function|class)\s+([A-Za-z0-9_]+)/g,
        ))
          names.add(match[1]!);
      const named = tests(core).some((f) => f.split('/').pop()!.startsWith(module));
      const used = named || [...names].some((name) => new RegExp(`\\b${name}\\b`).test(testText));
      if (!used) untested.push(module);
    }
    expect(untested).toEqual([]);
  });
});
