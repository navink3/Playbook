/**
 * AI-assisted authoring against real PostgreSQL as hub_app, with the scripted provider. Storage is
 * a temporary folder, never ./storage.
 *
 * Core reaches AI through its gateway: each test that needs a model registers one backed by the
 * scripted provider, and the gateway is removed after each test.
 */
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { INACCESSIBLE_SOURCE_LABEL, type Actor, type SourceRef } from '@playbook/contracts';
import { withActor, schema } from '@playbook/db';
import { ScriptedProvider, createAiGateway, generateStructured, listAiCalls } from '@playbook/ai';
import {
  CAPTURE_QUESTIONS,
  EXTRACTION_PURPOSE,
  UNCITED_LABEL,
  acceptCitedItems,
  addCaptureMaterial,
  answerCaptureQuestion,
  configureFileStorage,
  createCaptureSession,
  createDraftFromProposal,
  createRelease,
  decideProposalItem,
  extractProposals,
  getCaptureSession,
  getEntry,
  getProposal,
  listCaptureSessions,
  listDrafts,
  listEntries,
  listProposals,
  locateQuote,
  publishDraft,
  readCaptureAnswerSource,
  saveVersion,
  setAiGateway,
  setVisibility,
  splitText,
  uploadFile,
  writeProposalItem,
  createLocalFileStorage,
  type CaptureSession,
  type Proposal,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { temporaryStorageRoot } from './files-fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

const ANSWERS = {
  problem:
    'Mid-sized distributors lose margin because nobody owns pricing. When it works, gross margin rises by two points within a quarter.',
  decisions:
    'When a customer asks for a discount above 10%, the sales director must approve it. Otherwise the account manager decides.',
  steps:
    'First, export last quarter’s invoices. Second, rank customers by margin. Third, agree new price lists with each account manager.',
};

const DOCUMENT =
  'Pricing review guide\n\nReview list prices every quarter against the cost of goods.\n\n' +
  'Never cut a list price without checking the margin it leaves.';

let h: RepositoryHarness;
let storage: { root: string; remove(): Promise<void> };
let expert: Actor;
let colleague: Actor;
let viewer: Actor;
let outsider: Actor;
let repositoryId: string;

beforeAll(async () => {
  h = await createRepositoryHarness();
  storage = await temporaryStorageRoot();
  configureFileStorage(createLocalFileStorage(join(storage.root, 'store')));
  expert = h.org.editor;
  colleague = h.org.approver;
  viewer = h.org.viewer;
  outsider = h.outside.owner;
  repositoryId = (await h.newRepository(h.org.owner, { name: 'Pricing for distributors' })).id;
});

afterEach(() => setAiGateway(undefined));

afterAll(async () => {
  configureFileStorage(null);
  await h?.close();
  await storage?.remove();
});

/** A new interview with three answers and one document. */
async function interview(): Promise<CaptureSession> {
  let session = await createCaptureSession(h.db, expert, { repositoryId });
  for (const [questionKey, answer] of Object.entries(ANSWERS))
    session = await answerCaptureQuestion(h.db, expert, {
      sessionId: session.id,
      questionKey,
      answer,
    });
  const file = await uploadFile(h.db, expert, {
    fileName: 'Pricing review guide.txt',
    bytes: new Uint8Array(Buffer.from(DOCUMENT, 'utf8')),
  });
  return addCaptureMaterial(h.db, expert, { sessionId: session.id, fileId: file.id });
}

function answerId(session: CaptureSession, key: keyof typeof ANSWERS): string {
  return session.answers.find((a) => a.questionKey === key)!.id;
}

/** The text a source pointer points at, read as the owner of the material. */
async function textAt(source: SourceRef): Promise<string> {
  return withActor(h.db, expert, async (tx) => {
    if (source.kind === 'capture-answer') {
      const rows = await tx.select().from(schema.captureAnswers);
      const answer = rows.find((r) => r.id === source.answerId)!.answer;
      return answer.slice(source.location!.start, source.location!.end);
    }
    if (source.kind === 'file') {
      const rows = await tx.select().from(schema.fileTexts);
      const text = rows.find((r) => r.fileId === source.fileId)!.text;
      return text.slice(source.location!.start, source.location!.end);
    }
    throw new Error(`Unexpected source ${source.kind}`);
  });
}

const fold = (s: string) => s.replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The scripted answer: sources are the three answers in order (source-1 to source-3), then the
 * document's one piece (source-4).
 */
const SCRIPTED = {
  items: [
    {
      typeId: 'hub.overview',
      data: {
        name: 'Pricing for distributors',
        problem: 'Nobody owns pricing, so margin leaks.',
        outcome: 'Gross margin rises by two points within a quarter.',
      },
      citations: [
        {
          sourceId: 'source-1',
          quote: 'Mid-sized distributors lose margin because nobody owns pricing.',
        },
      ],
    },
    {
      typeId: 'hub.decision-rule',
      data: {
        name: 'Approve large discounts',
        when: 'A customer asks for a discount above 10%.',
        then: 'The sales director approves it.',
        otherwise: 'The account manager decides.',
      },
      citations: [
        // Copied with straight quotes, different spacing and case: still found.
        { sourceId: 'source-2', quote: 'when a customer asks for a  discount above 10%,' },
        // A quote that is not in the source it names: dropped.
        { sourceId: 'source-2', quote: 'The finance team approves every discount.' },
      ],
    },
    {
      typeId: 'hub.step',
      data: { name: 'Export invoices', instructions: 'Export last quarter’s invoices.' },
      citations: [{ sourceId: 'source-3', quote: "First, export last quarter's invoices." }],
    },
    {
      typeId: 'hub.principle',
      data: { name: 'Protect the margin', statement: 'Check the margin before cutting a price.' },
      citations: [
        {
          sourceId: 'source-4',
          quote: 'Never cut a list price without checking the margin it leaves.',
        },
      ],
    },
    {
      // Invented: its only citation names a source that does not exist.
      typeId: 'hub.principle',
      data: { name: 'Price in euros', statement: 'Always quote prices in euros.' },
      citations: [{ sourceId: 'source-9', quote: 'Always quote prices in euros.' }],
    },
    {
      // No citation at all.
      typeId: 'hub.applicability-condition',
      data: {
        name: 'Fails in a price war',
        effect: 'fails-when',
        description: 'A competitor undercuts every price.',
      },
      citations: [],
    },
  ],
};

async function extracted(session: CaptureSession, output: unknown = SCRIPTED) {
  const provider = new ScriptedProvider().queue(EXTRACTION_PURPOSE, { output });
  setAiGateway(createAiGateway({ provider }));
  const proposal = await extractProposals(h.db, expert, { sessionId: session.id });
  return { proposal, provider };
}

const byName = (proposal: Proposal, name: string) =>
  proposal.items.find((i) => i.data.name === name)!;

describe('guided capture', () => {
  it('asks the interview questions with the entry types they lead to, and keeps answers as given', async () => {
    const session = await createCaptureSession(h.db, expert, { repositoryId });
    expect(session.questions.map((q) => q.key)).toEqual(CAPTURE_QUESTIONS.map((q) => q.key));
    expect(session.questions.find((q) => q.key === 'decisions')!.typeIds).toEqual([
      'hub.decision-rule',
    ]);
    expect(session.questions.every((q) => !q.answered && q.typeIds.length > 0)).toBe(true);

    const first = await answerCaptureQuestion(h.db, expert, {
      sessionId: session.id,
      questionKey: 'steps',
      answer: 'Start with the invoices.',
    });
    const second = await answerCaptureQuestion(h.db, expert, {
      sessionId: session.id,
      questionKey: 'steps',
      answer: 'Then rank the customers.',
    });
    expect(first.answers).toHaveLength(1);
    expect(second.answers.map((a) => a.answer)).toEqual([
      'Start with the invoices.',
      'Then rank the customers.',
    ]);
    expect(second.questions.find((q) => q.key === 'steps')!.answered).toBe(true);

    const bad = await expectPlaybookError(
      answerCaptureQuestion(h.db, expert, {
        sessionId: session.id,
        questionKey: 'favourite-colour',
        answer: '   ',
      }),
      'VALIDATION_FAILED',
    );
    expect(bad.details?.issues?.map((i) => i.field).sort()).toEqual(['/answer', '/questionKey']);

    // A viewer cannot start an interview; a colleague can read one but not answer it.
    await expectPlaybookError(createCaptureSession(h.db, viewer, { repositoryId }), 'FORBIDDEN');
    expect((await getCaptureSession(h.db, colleague, { sessionId: session.id })).id).toBe(
      session.id,
    );
    await expectPlaybookError(
      answerCaptureQuestion(h.db, colleague, {
        sessionId: session.id,
        questionKey: 'steps',
        answer: 'Mine.',
      }),
      'FORBIDDEN',
    );
    const listed = await listCaptureSessions(h.db, expert, { repositoryId });
    expect(listed.find((s) => s.id === session.id)?.answerCount).toBe(2);
  });

  it('only playbooks of the organisation take an interview, and documents need readable text', async () => {
    const brain = await h.newRepository(h.org.owner, { name: 'Our brain', kind: 'brain' });
    await expectPlaybookError(
      createCaptureSession(h.db, expert, { repositoryId: brain.id }),
      'VALIDATION_FAILED',
    );
    const session = await createCaptureSession(h.db, expert, { repositoryId });
    const theirs = await uploadFile(h.db, outsider, {
      fileName: 'theirs.txt',
      bytes: new Uint8Array(Buffer.from('Their own pricing notes.', 'utf8')),
    });
    const refused = await expectPlaybookError(
      addCaptureMaterial(h.db, expert, { sessionId: session.id, fileId: theirs.id }),
      'VALIDATION_FAILED',
    );
    expect(refused.details?.issues?.[0]?.code).toBe('invalid-reference');
  });

  it('splits documents into excerpt-sized pieces and finds quotes ignoring case, spacing and curly quotes', () => {
    const text = `${'a'.repeat(1500)}\n\n${'b'.repeat(1500)}\n\n${'c'.repeat(100)}`;
    const pieces = splitText(text);
    expect(pieces.length).toBe(2);
    expect(pieces[0]).toEqual({ start: 0, end: 1502 });
    expect(pieces.every((p) => p.end - p.start <= 2000)).toBe(true);
    expect(pieces.at(-1)!.end).toBe(text.length);

    const answer = 'First, export last quarter’s   invoices.\nSecond, rank customers.';
    const found = locateQuote(answer, '"first, export last quarter\'s invoices."');
    expect(found).not.toBeNull();
    expect(answer.slice(found!.start, found!.end)).toBe('First, export last quarter’s   invoices.');
    expect(locateQuote(answer, 'Third, agree new price lists.')).toBeNull();
    expect(locateQuote(answer, 'rank')).toBeNull(); // too short to count
  });
});

describe('extraction', () => {
  it('Every proposed item carries a citation that exists in the source material', async () => {
    const session = await interview();
    const { proposal, provider } = await extracted(session);

    // The material reached the model inside source blocks, and only the session's material.
    const [request] = provider.requestsFor(EXTRACTION_PURPOSE);
    expect(request!.modelTier).toBe('complex');
    for (const answer of Object.values(ANSWERS))
      expect(request!.context).toContain(answer.replace(/&/g, '&amp;'));
    expect(request!.context).toContain('Never cut a list price');
    expect(request!.context.match(/<source id=/g)).toHaveLength(4);

    expect(proposal.items).toHaveLength(6);
    const cited = proposal.items.filter((i) => i.cited);
    expect(cited.map((i) => i.data.name).sort()).toEqual([
      'Approve large discounts',
      'Export invoices',
      'Pricing for distributors',
      'Protect the margin',
    ]);
    const quotes: Record<string, string> = {
      'Pricing for distributors': 'Mid-sized distributors lose margin because nobody owns pricing.',
      'Approve large discounts': 'when a customer asks for a discount above 10%,',
      'Export invoices': "First, export last quarter's invoices.",
      'Protect the margin': 'Never cut a list price without checking the margin it leaves.',
    };
    for (const item of cited) {
      expect(item.sources.length).toBeGreaterThan(0);
      for (const source of item.sources) {
        // Pointers only: the session's answer or document and a position, never quoted text.
        expect(['capture-answer', 'file']).toContain(source.kind);
        if (source.kind === 'capture-answer') {
          expect(source.sessionId).toBe(session.id);
          expect(Object.keys(source).sort()).toEqual(['answerId', 'kind', 'location', 'sessionId']);
        }
        if (source.kind === 'file') {
          expect(session.materials.map((m) => m.id)).toContain(source.fileId);
          expect(Object.keys(source).sort()).toEqual(['fileId', 'kind', 'location']);
        }
        expect(fold(await textAt(source))).toBe(fold(quotes[item.data.name as string]!));
      }
      // The excerpt is read at display time, from the material.
      expect(fold(item.resolvedSources[0]!.excerpt!)).toBe(fold(quotes[item.data.name as string]!));
    }
    // The invented quote was dropped; the rule keeps its real citation only.
    expect(byName(proposal, 'Approve large discounts').sources).toHaveLength(1);
    expect(byName(proposal, 'Approve large discounts').sources[0]).toMatchObject({
      kind: 'capture-answer',
      answerId: answerId(session, 'decisions'),
    });
    // What is stored holds no quoted text.
    const stored = await withActor(h.db, expert, (tx) =>
      tx.select().from(schema.extractionProposals),
    );
    const row = stored.find((r) => r.id === proposal.id)!;
    expect(JSON.stringify(row.items)).not.toContain('Mid-sized distributors lose margin');
    expect(row.aiCallId).toBe(proposal.aiCallId);
    const calls = await withActor(h.db, expert, (tx) => listAiCalls(tx, expert.orgId));
    expect(calls.find((c) => c.id === proposal.aiCallId)?.purpose).toBe(EXTRACTION_PURPOSE);
  });

  it('An uncited item is flagged and excluded by default', async () => {
    const session = await interview();
    const { proposal } = await extracted(session);
    const uncited = proposal.items.filter((i) => !i.cited);
    expect(uncited.map((i) => i.data.name).sort()).toEqual([
      'Fails in a price war',
      'Price in euros',
    ]);
    expect(uncited.every((i) => i.sources.length === 0 && i.decision === 'pending')).toBe(true);
    expect(UNCITED_LABEL).toBe('Suggestion, not from your material');

    // Accepting everything from the material leaves the suggestions out.
    const accepted = await acceptCitedItems(h.db, expert, {
      sessionId: session.id,
      proposalId: proposal.id,
    });
    expect(accepted.items.filter((i) => i.decision === 'accepted')).toHaveLength(4);
    expect(accepted.items.filter((i) => !i.cited).every((i) => i.decision === 'pending')).toBe(
      true,
    );
    const draft = await createDraftFromProposal(h.db, expert, {
      sessionId: session.id,
      proposalId: proposal.id,
    });
    const titles = draft.pendingChanges.map((c) => c.title).sort();
    expect(titles).toEqual([
      'Approve large discounts',
      'Export invoices',
      'Pricing for distributors',
      'Protect the margin',
    ]);

    // A suggestion goes in only when the person accepts it, and then it rests on them.
    const suggestion = byName(accepted, 'Fails in a price war');
    await decideProposalItem(h.db, expert, {
      sessionId: session.id,
      proposalId: proposal.id,
      itemId: suggestion.id,
      decision: 'accepted',
    });
    const again = await createDraftFromProposal(h.db, expert, {
      sessionId: session.id,
      proposalId: proposal.id,
    });
    expect(again.id).toBe(draft.id);
    expect(again.pendingChanges.map((c) => c.title)).toContain('Fails in a price war');
    expect(again.pendingChanges.map((c) => c.title)).not.toContain('Price in euros');
  });

  it('Nothing reaches the repository without the creator accepting it', async () => {
    const before = await listEntries(h.db, expert, { repositoryId });
    const draftsBefore = (await listDrafts(h.db, expert, { repositoryId })).length;
    const session = await interview();
    const { proposal } = await extracted(session);
    const ids = { sessionId: session.id, proposalId: proposal.id };

    // Extraction wrote nothing: no entry and no draft.
    expect((await listEntries(h.db, expert, { repositoryId })).versionId).toBe(before.versionId);
    expect((await listDrafts(h.db, expert, { repositoryId })).length).toBe(draftsBefore);
    // With nothing accepted there is nothing to put into a draft.
    await expectPlaybookError(createDraftFromProposal(h.db, expert, ids), 'VALIDATION_FAILED');

    const rule = byName(proposal, 'Approve large discounts');
    const step = byName(proposal, 'Export invoices');
    const principle = byName(proposal, 'Protect the margin');
    // Nobody but the interviewer decides, and an AI agent never accepts.
    await expectPlaybookError(
      decideProposalItem(h.db, colleague, { ...ids, itemId: rule.id, decision: 'accepted' }),
      'FORBIDDEN',
    );
    const agent = await h.agentFor(h.org.editor);
    await expectPlaybookError(
      decideProposalItem(h.db, agent, { ...ids, itemId: rule.id, decision: 'accepted' }),
      'AGENT_NOT_ALLOWED',
    );
    await expectPlaybookError(createDraftFromProposal(h.db, agent, ids), 'AGENT_NOT_ALLOWED');

    // Accepting checks the entry; an edit that breaks it is refused beside its field.
    const broken = await expectPlaybookError(
      decideProposalItem(h.db, expert, {
        ...ids,
        itemId: step.id,
        decision: 'edited',
        data: { name: 'Export invoices' },
      }),
      'VALIDATION_FAILED',
    );
    expect(broken.details?.issues?.map((i) => i.field)).toEqual(['/data/instructions']);

    await decideProposalItem(h.db, expert, { ...ids, itemId: rule.id, decision: 'accepted' });
    await decideProposalItem(h.db, expert, {
      ...ids,
      itemId: step.id,
      decision: 'edited',
      data: {
        name: 'Export the invoices',
        instructions: 'Export last quarter’s invoices as a spreadsheet.',
      },
    });
    await decideProposalItem(h.db, expert, { ...ids, itemId: principle.id, decision: 'rejected' });

    const draft = await createDraftFromProposal(h.db, expert, ids);
    expect(draft.title).toBe('Captured expertise');
    expect(draft.ownerUserId).toBe(expert.id);
    expect(draft.pendingChanges.map((c) => c.title).sort()).toEqual([
      'Approve large discounts',
      'Export the invoices',
    ]);
    // Still only a draft: the repository itself has not changed.
    expect((await listEntries(h.db, expert, { repositoryId })).versionId).toBe(before.versionId);

    // Published by the person, each entry records the AI's part and who accepted it.
    await saveVersion(h.db, expert, {
      repositoryId,
      draftId: draft.id,
      message: 'Captured the discount rule',
    });
    await publishDraft(h.db, h.org.owner, { repositoryId, draftId: draft.id });
    const ruleEntry = await getEntry(h.db, expert, { repositoryId, entryId: rule.id });
    expect(ruleEntry.provenance).toMatchObject({
      basis: 'expert-knowledge',
      ai: 'ai-proposed',
      aiCallId: proposal.aiCallId,
      acceptedBy: expert.id,
      sources: rule.sources,
    });
    const stepEntry = await getEntry(h.db, expert, { repositoryId, entryId: step.id });
    expect(stepEntry.provenance).toMatchObject({ ai: 'ai-proposed-edited', acceptedBy: expert.id });
    expect(stepEntry.data.name).toBe('Export the invoices');
    expect(stepEntry.sources[0]!.excerpt).toContain('export last quarter’s invoices');
    await expectPlaybookError(
      getEntry(h.db, expert, { repositoryId, entryId: principle.id }),
      'NOT_FOUND',
    );

    // Organising again replaces the proposal; the old one cannot be decided any more.
    const { proposal: newer } = await extracted(session);
    expect((await listProposals(h.db, expert, { sessionId: session.id }))[0]!.id).toBe(newer.id);
    expect((await getProposal(h.db, expert, ids)).status).toBe('superseded');
    await expectPlaybookError(
      decideProposalItem(h.db, expert, { ...ids, itemId: rule.id, decision: 'rejected' }),
      'CONFLICT_STALE',
    );
  });

  it("Source material is private to the creator's organisation", async () => {
    const session = await interview();
    const { proposal } = await extracted(session);
    const ids = { sessionId: session.id, proposalId: proposal.id };
    const item = byName(proposal, 'Approve large discounts');
    const answer: SourceRef = {
      kind: 'capture-answer',
      sessionId: session.id,
      answerId: answerId(session, 'decisions'),
    };
    const outsiderAgent = await h.agentFor(h.outside.editor);
    const theirFile = await uploadFile(h.db, outsider, {
      fileName: 'notes.txt',
      bytes: new Uint8Array(Buffer.from('Notes from another company.', 'utf8')),
    });

    for (const actor of [outsider, h.outside.editor, outsiderAgent]) {
      await expectPlaybookError(
        getCaptureSession(h.db, actor, { sessionId: session.id }),
        'NOT_FOUND',
      );
      await expectPlaybookError(listProposals(h.db, actor, { sessionId: session.id }), 'NOT_FOUND');
      await expectPlaybookError(getProposal(h.db, actor, ids), 'NOT_FOUND');
      await expectPlaybookError(
        answerCaptureQuestion(h.db, actor, {
          sessionId: session.id,
          questionKey: 'steps',
          answer: 'x',
        }),
        'NOT_FOUND',
      );
      await expectPlaybookError(
        addCaptureMaterial(h.db, actor, { sessionId: session.id, fileId: theirFile.id }),
        'NOT_FOUND',
      );
      const provider = new ScriptedProvider().queue(EXTRACTION_PURPOSE, { output: SCRIPTED });
      setAiGateway(createAiGateway({ provider }));
      await expectPlaybookError(
        extractProposals(h.db, actor, { sessionId: session.id }),
        'NOT_FOUND',
      );
      expect(provider.requests).toHaveLength(0);
      await expectPlaybookError(
        decideProposalItem(h.db, actor, { ...ids, itemId: item.id, decision: 'accepted' }),
        'NOT_FOUND',
      );
      await expectPlaybookError(
        writeProposalItem(h.db, actor, {
          sessionId: session.id,
          typeId: 'hub.principle',
          data: { name: 'Theirs', statement: 'Theirs.' },
        }),
        'NOT_FOUND',
      );
      await expectPlaybookError(createDraftFromProposal(h.db, actor, ids), 'NOT_FOUND');
      // Their AI cannot read the answers either.
      const other = new ScriptedProvider().queue('test.read', { output: { ok: true } });
      await expectPlaybookError(
        generateStructured(
          h.db,
          actor,
          {
            purpose: 'test.read',
            system: 'Read it.',
            sources: [answer],
            outputSchema: { type: 'object' },
            modelTier: 'routine',
          },
          { provider: other },
        ),
        'NOT_FOUND',
      );
      expect(other.requests).toHaveLength(0);
      await expectPlaybookError(
        withActor(h.db, actor, (tx) =>
          readCaptureAnswerSource(
            tx,
            actor,
            answer as Extract<SourceRef, { kind: 'capture-answer' }>,
          ),
        ),
        'NOT_FOUND',
      );
      // Underneath, row-level security shows them none of it.
      const rows = await withActor(h.db, actor, async (tx) => ({
        sessions: await tx.select().from(schema.captureSessions),
        answers: await tx.select().from(schema.captureAnswers),
        materials: await tx.select().from(schema.captureMaterials),
        proposals: await tx.select().from(schema.extractionProposals),
      }));
      expect(rows.sessions.some((r) => r.id === session.id)).toBe(false);
      expect(rows.answers.some((r) => r.sessionId === session.id)).toBe(false);
      expect(rows.materials.some((r) => r.sessionId === session.id)).toBe(false);
      expect(rows.proposals.some((r) => r.sessionId === session.id)).toBe(false);
    }

    // Published publicly, the entry shows the source as the author's own material outside.
    await decideProposalItem(h.db, expert, { ...ids, itemId: item.id, decision: 'accepted' });
    const draft = await createDraftFromProposal(h.db, expert, ids);
    await saveVersion(h.db, expert, { repositoryId, draftId: draft.id, message: 'Rule' });
    const published = await publishDraft(h.db, h.org.owner, { repositoryId, draftId: draft.id });
    await setVisibility(h.db, h.org.owner, { repositoryId, visibility: 'public' });
    await createRelease(h.db, h.org.owner, {
      repositoryId,
      version: '1.0',
      versionId: published.version.id,
    });
    expect(await listCaptureSessions(h.db, outsider, { repositoryId })).toEqual([]);
    const seen = await getEntry(h.db, outsider, { repositoryId, entryId: item.id });
    expect(seen.sources).toHaveLength(1);
    expect(seen.sources[0]).toMatchObject({ label: INACCESSIBLE_SOURCE_LABEL, accessible: false });
    expect(seen.sources[0]!.excerpt).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain('discount above 10%,');
    // Inside, the same source opens with its excerpt.
    const inside = await getEntry(h.db, viewer, { repositoryId, entryId: item.id });
    expect(inside.sources[0]!.excerpt).toBe('When a customer asks for a discount above 10%,');
  });

  it('With no key, the manual path completes', async () => {
    const session = await interview();
    // No key: extraction refuses, the call is logged, nothing is proposed.
    const offline = new ScriptedProvider({ connected: false });
    setAiGateway(createAiGateway({ provider: offline }));
    await expectPlaybookError(
      extractProposals(h.db, expert, { sessionId: session.id }),
      'AI_NOT_CONNECTED',
    );
    // The environment has no key either, so the default provider refuses the same way.
    setAiGateway(createAiGateway());
    await expectPlaybookError(
      extractProposals(h.db, expert, { sessionId: session.id }),
      'AI_NOT_CONNECTED',
    );
    expect(await listProposals(h.db, expert, { sessionId: session.id })).toEqual([]);
    const calls = await withActor(h.db, expert, (tx) => listAiCalls(tx, expert.orgId));
    expect(
      calls.filter((c) => c.purpose === EXTRACTION_PURPOSE && c.status === 'not-connected').length,
    ).toBeGreaterThanOrEqual(2);

    // The person writes entries beside their answers.
    const decisions = answerId(session, 'decisions');
    const bad = await expectPlaybookError(
      writeProposalItem(h.db, expert, {
        sessionId: session.id,
        typeId: 'hub.decision-rule',
        data: { name: 'Approve large discounts' },
        answerIds: [decisions],
      }),
      'VALIDATION_FAILED',
    );
    expect(bad.details?.issues?.map((i) => i.field).sort()).toEqual(['/data/then', '/data/when']);
    await expectPlaybookError(
      writeProposalItem(h.db, expert, {
        sessionId: session.id,
        typeId: 'hub.company.fact',
        data: { name: 'x' },
      }),
      'VALIDATION_FAILED',
    );
    const written = await writeProposalItem(h.db, expert, {
      sessionId: session.id,
      typeId: 'hub.decision-rule',
      data: {
        name: 'Approve large discounts by hand',
        when: 'A discount above 10% is asked for.',
        then: 'The sales director approves it.',
      },
      answerIds: [decisions],
    });
    expect(written.manual).toBe(true);
    expect(written.aiCallId).toBeNull();
    const handWritten = written.items[0]!;
    expect(handWritten.decision).toBe('accepted');
    expect(handWritten.resolvedSources[0]!.excerpt).toBe(ANSWERS.decisions);

    const draft = await createDraftFromProposal(h.db, expert, {
      sessionId: session.id,
      proposalId: written.id,
    });
    expect(draft.pendingChanges.map((c) => [c.title, c.change])).toEqual([
      ['Approve large discounts by hand', 'added'],
    ]);
    await saveVersion(h.db, expert, { repositoryId, draftId: draft.id, message: 'By hand' });
    await publishDraft(h.db, h.org.owner, { repositoryId, draftId: draft.id });
    const entry = await getEntry(h.db, expert, { repositoryId, entryId: handWritten.id });
    expect(entry.provenance).toMatchObject({
      basis: 'expert-knowledge',
      ai: 'none',
      sources: [{ kind: 'capture-answer', sessionId: session.id, answerId: decisions }],
    });
    expect(entry.provenance?.aiCallId).toBeUndefined();
  });
});
