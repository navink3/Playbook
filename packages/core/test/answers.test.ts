/**
 * Cited answers (WP-28) against real PostgreSQL as hub_app. Acceptance tests 1 to 4, then the
 * rules around them. Core reaches AI through its gateway (change request 022): tests that need a
 * model register one backed by a provider for the tests, removed after each test.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  ScriptedProvider,
  createAiGateway,
  listAiCalls,
  type AiProvider,
  type ProviderRequest,
  type ProviderResult,
} from '@hub/ai';
import type { Actor } from '@hub/contracts';
import { schema, withActor } from '@hub/db';
import {
  ANSWER_PURPOSE,
  NOT_ENOUGH_INFORMATION,
  askQuestion,
  assertCitedAnswer,
  answerIssues,
  createDraft,
  createRelease,
  ensureBrain,
  getAnswer,
  getEntry,
  matchEntries,
  putDraftEntry,
  setAiGateway,
  stem,
  termsOf,
  type AnswerView,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import {
  createRepositoryHarness,
  principle,
  type RepositoryHarness,
} from './repositories-fixtures.js';

/**
 * A provider for the tests that builds its answer from the prompt: `find(title)` is the id of the
 * source block whose title starts with that entry title. Every request is kept.
 */
class AnsweringProvider implements AiProvider {
  readonly name = 'scripted';
  readonly connected = true;
  readonly requests: ProviderRequest[] = [];

  constructor(private readonly answer: (find: (title: string) => string) => unknown) {}

  async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
    this.requests.push(request);
    const find = (title: string) => {
      const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = new RegExp(`<source id="(source-\\d+)"[^>]*>\\nTitle: ${escaped} \\(`).exec(
        request.context,
      );
      if (!match) throw new Error(`No source titled "${title}" in the prompt.`);
      return match[1]!;
    };
    return {
      text: JSON.stringify(this.answer(find)),
      model: 'scripted',
      usage: { inputTokens: 0, outputTokens: 0 },
      costUsd: 0,
      refused: false,
    };
  }
}

/** A Company Brain fact needs an explicit basis and source (test report D-02): the person states it. */
const statedBy = (userId: string) => ({
  basis: 'assumption' as const,
  sources: [{ kind: 'person' as const, userId, statedAt: new Date().toISOString() }],
});
let h: RepositoryHarness;
/** Org A's public playbook: released 1.0, then changed on its main version. */
let playbook: {
  id: string;
  releaseCommit: string;
  mainCommit: string;
  ids: Record<string, string>;
};
/** Org A's private repository and Company Brain; org B's Company Brain. */
let privateId: string;
let brainA: { id: string; factId: string };
let brainB: { id: string; factId: string };

const rule = (then: string) => ({
  typeId: 'hub.decision-rule',
  data: {
    name: 'Approve large discounts',
    when: 'A customer asks for a discount above 10%.',
    then,
  },
});

beforeAll(async () => {
  h = await createRepositoryHarness();
  const repository = await h.newRepository(h.org.owner, {
    name: 'Discount playbook',
    visibility: 'public',
  });
  const first = await h.write(h.org.editor, repository.id, [
    rule('The sales director approves it.'),
    principle('Cash before profit', 'Fix the cash cycle before chasing profit.'),
    principle('Keep suppliers close', 'Talk to your key suppliers every month.'),
  ]);
  const [ruleId, cashId, suppliersId] = first.entryIds as [string, string, string];
  const release = await createRelease(h.db, h.org.owner, {
    repositoryId: repository.id,
    version: '1.0',
  });
  // After the release: a changed rule and an unreleased entry on main, and an unsaved draft.
  const second = await h.write(h.org.editor, repository.id, [
    { entryId: ruleId, ...rule('The finance director approves it.') },
    principle('Zebra pricing', 'An unreleased zebra pricing secret.'),
  ]);
  const draft = await createDraft(h.db, h.org.editor, { repositoryId: repository.id });
  await putDraftEntry(h.db, h.org.editor, {
    repositoryId: repository.id,
    draftId: draft.id,
    entry: principle('Draft zebra discount', 'A zebra discount nobody has saved.'),
  });
  playbook = {
    id: repository.id,
    releaseCommit: release.commitId,
    mainCommit: second.version.id,
    ids: { rule: ruleId, cash: cashId, suppliers: suppliersId, zebra: second.entryIds[1]! },
  };

  const hidden = await h.newRepository(h.org.owner, { name: 'Private margins' });
  await h.write(h.org.editor, hidden.id, [
    principle('Zebra margins', 'Private zebra knowledge about discounts.'),
  ]);
  privateId = hidden.id;

  const a = await ensureBrain(h.db, h.org.owner);
  const aFact = await h.write(h.org.owner, a.id, [
    {
      typeId: 'hub.company.fact',
      data: {
        name: 'Zebra supplier contract',
        statement: 'Our zebra supplier contract renews in March.',
      },
      provenance: statedBy(h.org.owner.id),
    },
  ]);
  brainA = { id: a.id, factId: aFact.entryIds[0]! };
  const b = await ensureBrain(h.db, h.outside.owner);
  const bFact = await h.write(h.outside.owner, b.id, [
    {
      typeId: 'hub.company.fact',
      data: { name: 'Discount policy', statement: 'We never give discounts above 15%.' },
      provenance: statedBy(h.outside.owner.id),
    },
  ]);
  brainB = { id: b.id, factId: bFact.entryIds[0]! };
}, 120_000);

afterEach(() => setAiGateway(undefined));

afterAll(async () => {
  await h?.close();
});

const ask = (actor: Actor, question: string, scope = { kind: 'repository', repositoryId: '' }) =>
  askQuestion(h.db, actor, { scope, question });
const askPlaybook = (actor: Actor, question: string) =>
  ask(actor, question, { kind: 'repository', repositoryId: playbook.id });

/**
 * The entry a link opens: its path and version, read back through getEntry as the reader. A
 * Company Brain fact opens on its own screen, which reads ?at= too (change request 030 C), from
 * the reader's own Company Brain.
 */
async function open(actor: Actor, href: string, brainId?: string) {
  const url = new URL(href, 'http://hub.invalid');
  const repository = /^\/repositories\/([^/]+)\/entries\/([^/]+)$/.exec(url.pathname);
  const fact = /^\/company\/entries\/([^/]+)$/.exec(url.pathname);
  expect(repository ?? fact, href).not.toBeNull();
  const at = url.searchParams.get('at');
  expect(at).toBeTruthy();
  if (fact) {
    expect(brainId, href).toBeTruthy();
    return getEntry(h.db, actor, { repositoryId: brainId!, entryId: fact[1]!, at: at! });
  }
  return getEntry(h.db, actor, {
    repositoryId: repository![1]!,
    entryId: repository![2]!,
    at: at!,
  });
}

function sourcesOf(answer: AnswerView) {
  return answer.statements.flatMap((s) => s.sources);
}

describe('cited answers (WP-28)', () => {
  it('1. An answer containing an unsourced statement fails validation', async () => {
    // The check itself: a statement with no source, or a source not retrieved, is refused.
    const cited = {
      kind: 'entry' as const,
      repositoryId: playbook.id,
      entryId: playbook.ids.rule!,
      commitId: playbook.mainCommit,
    };
    const unsourced = {
      statements: [
        { text: 'The finance director approves large discounts.', sources: [cited] },
        { text: 'Discounts are bad for margins.', sources: [] },
      ],
      insufficient: false,
    };
    const error = await expectHubError(
      Promise.resolve().then(() => assertCitedAnswer(unsourced)),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toEqual([
      expect.objectContaining({ field: '/statements/1/sources', code: 'required' }),
    ]);
    expect(
      answerIssues(
        {
          statements: [{ text: 'Made up.', sources: [{ ...cited, entryId: 'elsewhere' }] }],
          insufficient: false,
        },
        new Set([`${cited.repositoryId}:${cited.entryId}:${cited.commitId}`]),
      ),
    ).toEqual([
      expect.objectContaining({ field: '/statements/0/sources/0', code: 'invalid-reference' }),
    ]);
    expect(() =>
      assertCitedAnswer({ statements: unsourced.statements.slice(0, 1), insufficient: false }),
    ).not.toThrow();

    // Through the service: the model's unsourced statement, and one citing a source it was never
    // given, are dropped; only the cited statement is given and kept.
    const provider = new AnsweringProvider((find) => ({
      statements: [
        {
          text: 'The finance director approves discounts above 10%.',
          citations: [find('Approve large discounts')],
        },
        { text: 'Discounts always hurt margins.', citations: [] },
        { text: 'The board signs off every discount.', citations: ['source-99'] },
      ],
    }));
    setAiGateway(createAiGateway({ provider }));
    const answer = await askPlaybook(h.org.editor, 'Who approves large discounts?');
    expect(provider.requests).toHaveLength(1);
    // The publisher's repository name never reaches the model's instructions (security review
    // S-06, the answers part): only the asker's own question does.
    const request = provider.requests[0]!;
    expect(`${request.system}\n${request.task}`).not.toContain('Discount playbook');
    expect(request.task).toContain('Who approves large discounts?');
    expect(answer).toMatchObject({ insufficient: false, aiUsed: true });
    expect(answer.statements.map((s) => s.text)).toEqual([
      'The finance director approves discounts above 10%.',
    ]);
    expect(answer.statements[0]!.sources).toEqual([cited]);
    const stored = await getAnswer(h.db, h.org.editor, { answerId: answer.id });
    expect(stored.statements.map((s) => s.text)).toEqual(answer.statements.map((s) => s.text));
    expect(stored.statements.every((s) => s.sources.length > 0)).toBe(true);

    // Nothing sourced at all: not enough information, nothing generated is shown.
    setAiGateway(
      createAiGateway({
        provider: new AnsweringProvider(() => ({
          statements: [{ text: 'Discounts always hurt margins.', citations: [] }],
        })),
      }),
    );
    const none = await askPlaybook(h.org.editor, 'Who approves large discounts?');
    expect(none).toMatchObject({
      statements: [],
      insufficient: true,
      aiUsed: true,
      message: NOT_ENOUGH_INFORMATION,
    });
  });

  it('2. Content from another organisation is never retrieved', async () => {
    const outsider = h.outside.editor;
    const provider = new AnsweringProvider((find) => ({
      statements: [
        {
          text: 'The sales director approves large discounts.',
          citations: [find('Approve large discounts')],
        },
      ],
    }));
    setAiGateway(createAiGateway({ provider }));

    // Another company reads the public playbook's release only: not its main version, its new
    // entry, its draft, nor anything else of the publisher.
    const answer = await askPlaybook(outsider, 'Who approves zebra discounts?');
    expect(provider.requests).toHaveLength(1);
    const prompt = provider.requests[0]!.context;
    expect(prompt).toContain('The sales director approves it.');
    for (const hidden of [
      'finance director',
      'Zebra pricing',
      'Draft zebra',
      'Zebra margins',
      'zebra supplier',
    ])
      expect(prompt).not.toContain(hidden);
    expect(sourcesOf(answer)).toEqual([
      {
        kind: 'entry',
        repositoryId: playbook.id,
        entryId: playbook.ids.rule,
        commitId: playbook.releaseCommit,
      },
    ]);
    const calls = await withActor(h.db, outsider, (tx) =>
      listAiCalls(tx, h.outside.id, { purpose: ANSWER_PURPOSE }),
    );
    expect(calls).toHaveLength(1);
    for (const source of calls[0]!.sources)
      expect(source).toMatchObject({
        kind: 'entry',
        repositoryId: playbook.id,
        commitId: playbook.releaseCommit,
      });
    setAiGateway(undefined);

    // Words found only in unreleased content find nothing outside.
    expect(await askPlaybook(outsider, 'zebra')).toMatchObject({
      statements: [],
      insufficient: true,
    });
    // The publisher sees its own main version.
    expect((await askPlaybook(h.org.viewer, 'zebra')).statements.map((s) => s.text)).toEqual([
      'Zebra pricing',
    ]);

    // Another organisation's private repository and Company Brain cannot be asked at all.
    await expectHubError(
      ask(outsider, 'zebra', { kind: 'repository', repositoryId: privateId }),
      'NOT_FOUND',
    );
    await expectHubError(
      ask(outsider, 'zebra', { kind: 'brain', repositoryId: brainA.id }),
      'NOT_FOUND',
    );
    await expectHubError(
      ask(outsider, 'zebra', { kind: 'repository', repositoryId: brainA.id }),
      'NOT_FOUND',
    );
    for (const actor of [h.outside.owner, h.outside.viewer, await h.agentFor(h.outside.editor)])
      await expectHubError(
        ask(actor, 'zebra supplier', { kind: 'brain', repositoryId: brainA.id }),
        'NOT_FOUND',
      );

    // Its own Company Brain gives only its own facts.
    const own = await ask(outsider, 'zebra supplier discounts', {
      kind: 'brain',
      repositoryId: brainB.id,
    });
    expect(own.statements.map((s) => s.text)).toEqual(['Discount policy']);
    expect(sourcesOf(own).every((s) => s.repositoryId === brainB.id)).toBe(true);

    // Answers stay with the person who asked: nobody else reads them, in or out of the company.
    const mine = await ask(h.org.owner, 'zebra supplier', {
      kind: 'brain',
      repositoryId: brainA.id,
    });
    expect(mine.statements.map((s) => s.text)).toEqual(['Zebra supplier contract']);
    for (const actor of [outsider, h.outside.owner, h.org.viewer])
      await expectHubError(getAnswer(h.db, actor, { answerId: mine.id }), 'NOT_FOUND');
    const seen = await withActor(h.db, outsider, (tx) => tx.select().from(schema.answerQueries));
    expect(seen.every((row) => row.orgId === h.outside.id)).toBe(true);
    expect(seen.map((row) => row.id)).not.toContain(mine.id);
  });

  it('3. Every source link opens the cited entry at the cited version', async () => {
    setAiGateway(
      createAiGateway({
        provider: new AnsweringProvider((find) => ({
          statements: [
            {
              text: 'Large discounts need a director, and cash comes before profit.',
              citations: [find('Approve large discounts'), find('Cash before profit')],
            },
          ],
        })),
      }),
    );
    const inside = await askPlaybook(h.org.editor, 'Who approves discounts, and what about cash?');
    setAiGateway(undefined);
    const outside = await askPlaybook(h.outside.viewer, 'Who approves discounts?');
    const brain = await ask(h.org.editor, 'When does the zebra supplier contract renew?', {
      kind: 'brain',
      repositoryId: brainA.id,
    });

    // What each cited entry said when the question was asked.
    const cited = new Map<string, unknown>();
    for (const [answer, reader] of [
      [inside, h.org.editor],
      [outside, h.outside.viewer],
      [brain, h.org.editor],
    ] as const) {
      expect(answer.statements.length).toBeGreaterThan(0);
      for (const statement of answer.statements) {
        expect(statement.resolvedSources).toHaveLength(statement.sources.length);
        for (const [i, link] of statement.resolvedSources.entries()) {
          const source = statement.sources[i]!;
          expect(link).toMatchObject({ accessible: true, source });
          // A Company Brain fact opens on its own screen at the version cited.
          expect(link.href).toBe(
            source.repositoryId === brainA.id
              ? `/company/entries/${source.entryId}?at=${source.commitId}`
              : `/repositories/${source.repositoryId}/entries/${source.entryId}?at=${source.commitId}`,
          );
          const entry = await open(reader, link.href!, brainA.id);
          expect(entry).toMatchObject({ id: source.entryId, versionId: source.commitId });
          expect(link.label).toContain(entry.title);
          cited.set(link.href!, entry.data);
        }
      }
    }
    expect(
      (await open(h.org.editor, inside.statements[0]!.resolvedSources[0]!.href!)).data.then,
    ).toBe('The finance director approves it.');
    expect(
      (await open(h.outside.viewer, outside.statements[0]!.resolvedSources[0]!.href!)).data.then,
    ).toBe('The sales director approves it.');

    // The cited entries change afterwards; every link still opens them as cited.
    await h.write(h.org.editor, playbook.id, [
      { entryId: playbook.ids.rule, ...rule('The managing director approves it.') },
    ]);
    await h.write(h.org.owner, brainA.id, [
      {
        entryId: brainA.factId,
        typeId: 'hub.company.fact',
        data: {
          name: 'Zebra supplier contract',
          statement: 'Our zebra supplier contract renews in June.',
        },
        provenance: statedBy(h.org.owner.id),
      },
    ]);
    expect(
      (
        await getEntry(h.db, h.org.editor, {
          repositoryId: playbook.id,
          entryId: playbook.ids.rule!,
        })
      ).data.then,
    ).toBe('The managing director approves it.');
    for (const [answer, reader] of [
      [inside, h.org.editor],
      [outside, h.outside.viewer],
      [brain, h.org.editor],
    ] as const) {
      const again = await getAnswer(h.db, reader, { answerId: answer.id });
      for (const statement of again.statements)
        for (const link of statement.resolvedSources) {
          expect(cited.has(link.href!)).toBe(true);
          expect((await open(reader, link.href!, brainA.id)).data).toEqual(cited.get(link.href!));
        }
    }
    // Put the rule back as the later tests expect it.
    await h.write(h.org.editor, playbook.id, [
      { entryId: playbook.ids.rule, ...rule('The finance director approves it.') },
    ]);
  });

  it('4. With no key, matching entries are returned', async () => {
    // No model at all: the matching entries, best first, each in its own words with its link.
    const answer = await askPlaybook(h.org.editor, 'Who approves large discounts?');
    expect(answer).toMatchObject({ aiUsed: false, insufficient: false, aiCallId: null });
    expect(answer.statements.map((s) => s.text)).toEqual(['Approve large discounts']);
    expect(answer.statements[0]!.resolvedSources[0]!.href).toBe(
      `/repositories/${playbook.id}/entries/${playbook.ids.rule}?at=${answer.statements[0]!.sources[0]!.commitId}`,
    );
    const several = await askPlaybook(h.org.editor, 'cash and suppliers');
    expect(several.statements.map((s) => s.text).sort()).toEqual([
      'Cash before profit',
      'Keep suppliers close',
    ]);

    // The app's gateway with no key: the same, and the call is logged as not connected.
    const provider = new ScriptedProvider({ connected: false });
    setAiGateway(createAiGateway({ provider }));
    const logged = await askPlaybook(h.org.viewer, 'cash before profit');
    expect(logged).toMatchObject({ aiUsed: false, insufficient: false });
    expect(logged.statements.map((s) => s.text)).toEqual(['Cash before profit']);
    const calls = await withActor(h.db, h.org.viewer, (tx) =>
      listAiCalls(tx, h.org.id, { purpose: ANSWER_PURPOSE }),
    );
    expect(calls.filter((c) => c.status === 'not-connected')).toEqual([
      expect.objectContaining({ actorId: h.org.viewer.id }),
    ]);
    expect(provider.requests).toHaveLength(0);

    // Nothing matches: not enough information.
    expect(await askPlaybook(h.org.editor, 'What is this about?')).toMatchObject({
      statements: [],
      insufficient: true,
      message: NOT_ENOUGH_INFORMATION,
    });
  });
});

describe('cited answers: rules', () => {
  it('a read-only access token gets the matching entries; the model is not asked', async () => {
    const provider = new ScriptedProvider();
    setAiGateway(createAiGateway({ provider }));
    const answer = await askQuestion(
      h.db,
      h.org.viewer,
      { scope: { kind: 'repository', repositoryId: playbook.id }, question: 'cash before profit' },
      { tokenScopes: ['read'] },
    );
    expect(answer).toMatchObject({ aiUsed: false });
    expect(answer.statements.map((s) => s.text)).toEqual(['Cash before profit']);
    expect(provider.requests).toHaveLength(0);
  });

  it('agents ask for their person, and their answers are the person’s', async () => {
    const agent = await h.agentFor(h.org.editor);
    const answer = await askPlaybook(agent, 'cash');
    expect(answer.statements.map((s) => s.text)).toEqual(['Cash before profit']);
    expect((await getAnswer(h.db, h.org.editor, { answerId: answer.id })).id).toBe(answer.id);
  });

  it('refuses a question that is empty or too long, and a scope of the wrong kind', async () => {
    for (const question of ['', '   ', 'x'.repeat(2001)])
      await expectHubError(askPlaybook(h.org.editor, question), 'VALIDATION_FAILED');
    const error = await expectHubError(
      ask(h.org.editor, 'cash', { kind: 'brain', repositoryId: playbook.id }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toEqual([expect.objectContaining({ field: '/scope/kind' })]);
    await expectHubError(
      ask(h.org.editor, 'cash', { kind: 'repository', repositoryId: brainA.id }),
      'VALIDATION_FAILED',
    );
    await expectHubError(
      askQuestion(h.db, h.org.editor, { scope: { kind: 'repository' }, question: 'cash' }),
      'VALIDATION_FAILED',
    );
  });

  it('a repository with no release cannot be asked from outside', async () => {
    const unreleased = await h.newRepository(h.org.owner, {
      name: 'Unreleased',
      visibility: 'public',
    });
    await h.write(h.org.editor, unreleased.id, [principle('Cash first')]);
    await expectHubError(
      ask(h.outside.editor, 'cash', { kind: 'repository', repositoryId: unreleased.id }),
      'NOT_FOUND',
    );
  });

  it('a model that gives no usable answer leaves nothing stored', async () => {
    setAiGateway(
      createAiGateway({
        provider: new ScriptedProvider().queue(
          ANSWER_PURPOSE,
          { output: { nonsense: true } },
          { output: { statements: 'no' } },
        ),
      }),
    );
    const before = await withActor(h.db, h.org.approver, (tx) =>
      tx.select().from(schema.answerQueries),
    );
    await expectHubError(askPlaybook(h.org.approver, 'cash'), 'AI_OUTPUT_INVALID');
    const after = await withActor(h.db, h.org.approver, (tx) =>
      tx.select().from(schema.answerQueries),
    );
    expect(after).toHaveLength(before.length);
  });

  it('retrieval folds case, accents and endings, and ranks titles first', () => {
    expect(termsOf('What are the PRICES, pricing and priced café?')).toEqual([
      'pric',
      'pric',
      'pric',
      'cafe',
    ]);
    expect(stem('suppliers')).toBe('supplier');
    expect(stem('policies')).toBe('policy');
    const entries = [
      {
        id: '1',
        title: 'Chasing tone',
        typeLabel: 'Principle',
        data: { statement: 'Mention the supplier.' },
      },
      {
        id: '2',
        title: 'Supplier reviews',
        typeLabel: 'Step',
        data: { instructions: 'Review them.' },
      },
      { id: '3', title: 'Unrelated', typeLabel: 'Metric', data: { name: 'Unrelated' } },
    ];
    expect(matchEntries('How do we review suppliers?', entries, 10).map((m) => m.entry.id)).toEqual(
      ['2', '1'],
    );
    expect(matchEntries('principles', entries, 10).map((m) => m.entry.id)).toEqual(['1']);
    expect(matchEntries('the and of', entries, 10)).toEqual([]);
  });
});
