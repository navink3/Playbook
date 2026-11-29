/**
 * Adaptation against real PostgreSQL as hub_app: the main behaviour, then the rules around it. Core
 * reaches AI through its gateway: tests that need a model register one backed by a provider for the
 * tests, removed after each test.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ScriptedProvider, createAiGateway, listAiCalls } from '@playbook/ai';
import type { SourceRef } from '@playbook/contracts';
import { withActor } from '@playbook/db';
import {
  ADAPTATION_PURPOSE,
  DATA_LINKS_DRAFT_TITLE,
  SETTINGS_DRAFT_TITLE,
  acceptChangeRequest,
  clearParameterValue,
  declineCustomisation,
  getChangeRequestChanges,
  setParameterValue,
  createContribution,
  createDraft,
  createReview,
  getAdaptation,
  getChangeRequest,
  getEntry,
  linkRequirement,
  listDrafts,
  listEntries,
  previewContribution,
  proposeCustomisations,
  publishDraft,
  putDraftEntry,
  saveVersion,
  setAiGateway,
  unlinkRequirement,
  updateRepository,
} from '../src/index.js';
import {
  AnsweringProvider,
  companyWithFork,
  publishPlaybook,
  type Company,
  type Playbook,
} from './adaptation-fixtures.js';
import { stated } from './brain-fixtures.js';
import { expectPlaybookError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

let h: RepositoryHarness;
let playbook: Playbook;

beforeAll(async () => {
  h = await createRepositoryHarness();
  playbook = await publishPlaybook(h);
});

afterEach(() => setAiGateway(undefined));

afterAll(async () => {
  await h?.close();
});

/** Links the three requirements: sales to the dataset, terms to an assumed fact, stock to the app. */
async function linkAll(c: Company) {
  const { ids } = playbook;
  await linkRequirement(h.db, c.org.editor, {
    repositoryId: c.forkId,
    requirementId: ids.sales,
    source: { kind: 'dataset-column', datasetId: c.datasetId, column: 'amount' },
  });
  await linkRequirement(h.db, c.org.editor, {
    repositoryId: c.forkId,
    requirementId: ids.terms,
    source: { kind: 'brain-entry', entryId: c.assumedFact },
  });
  await linkRequirement(h.db, c.org.editor, {
    repositoryId: c.forkId,
    requirementId: ids.stock,
    source: { kind: 'connector-tool', connectionId: c.connectionId, toolId: 'list-records' },
  });
}

/** The ai_calls rows of an organisation, read as one of its people. */
function aiCalls(c: Company) {
  return withActor(h.db, c.org.owner, (tx) =>
    listAiCalls(tx, c.org.id, { purpose: ADAPTATION_PURPOSE }),
  );
}

describe('acceptance', () => {
  it('requirements match the fixture playbook exactly', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const adaptation = await getAdaptation(h.db, c.org.viewer, { repositoryId: c.forkId });

    expect(adaptation.forkRepositoryId).toBe(c.forkId);
    expect(
      adaptation.requirements.map((r) => [r.entryId, r.title, r.essential, r.linked, r.status]),
    ).toEqual([
      [ids.sales, 'Monthly sales by customer', true, false, 'not-linked'],
      [ids.terms, 'Payment terms', false, false, 'not-linked'],
      [ids.stock, 'Stock on hand', false, false, 'not-linked'],
    ]);
    expect(adaptation.parameters.map((p) => [p.entryId, p.title, p.set])).toEqual([
      [ids.tone, 'Chasing tone', false],
      [ids.debtorDays, 'Target debtor days', false],
    ]);
    expect(adaptation.warnings.map((w) => [w.entryId, w.effect, w.kind, w.basis])).toEqual([
      [ids.credit, 'applies-when', 'cannot-check', 'assumption'],
      [ids.cash, 'fails-when', 'fails-when', 'expert-knowledge'],
      [ids.seasonal, 'caution-when', 'cannot-check', 'assumption'],
    ]);
    expect(adaptation.warnings[0]!.reason).toContain('Payment terms');
    expect(adaptation.opportunities).toEqual([
      {
        recipeEntryId: ids.chase,
        title: 'Chase overdue invoices',
        ready: false,
        missing: [ids.sales, ids.terms],
        parametersNotSet: [ids.debtorDays],
      },
      {
        recipeEntryId: ids.alert,
        title: 'Stock alert',
        ready: false,
        missing: [ids.stock],
        parametersNotSet: [],
      },
    ]);
    expect(adaptation.status).toBe('in-progress');
    expect(adaptation.industry).toEqual({ company: null, playbook: ['manufacturing'], fits: null });

    // Linked, every requirement is met and both recipes are possible. Payment terms rest on an
    // assumed fact, so the condition checked with them still warns; sales come from a dataset.
    await linkAll(c);
    const linked = await getAdaptation(h.db, c.org.viewer, { repositoryId: c.forkId });
    expect(linked.requirements.map((r) => [r.entryId, r.status, r.evidenceBasis])).toEqual([
      [ids.sales, 'linked', 'verified-fact'],
      [ids.terms, 'linked', 'assumption'],
      [ids.stock, 'linked', 'verified-fact'],
    ]);
    expect(linked.gaps).toEqual([]);
    expect(linked.warnings.map((w) => [w.entryId, w.kind, w.basis])).toEqual([
      [ids.credit, 'rests-on-assumption', 'assumption'],
      [ids.cash, 'fails-when', 'expert-knowledge'],
      [ids.seasonal, 'caution-when', 'expert-knowledge'],
    ]);
    expect(linked.opportunities.map((o) => [o.recipeEntryId, o.ready, o.missing])).toEqual([
      [ids.chase, true, []],
      [ids.alert, true, []],
    ]);
  });

  it('an unlinked requirement appears in the gap list', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const before = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    // Essential first, then by title.
    expect(before.gaps.map((g) => [g.entryId, g.essential, g.reason])).toEqual([
      [ids.sales, true, 'not-linked'],
      [ids.terms, false, 'not-linked'],
      [ids.stock, false, 'not-linked'],
    ]);
    expect(before.gaps[0]!.message).toContain('cannot be applied without this');

    const out = await linkRequirement(h.db, c.org.editor, {
      repositoryId: c.forkId,
      requirementId: ids.sales,
      source: { kind: 'dataset-column', datasetId: c.datasetId, column: 'amount' },
    });
    expect(out.change).toBe('added');
    expect(out.versionId).toEqual(expect.any(String));
    expect(out.link).toMatchObject({ typeId: 'hub.data-link', companyPrivate: true });
    const after = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(after.gaps.map((g) => g.entryId)).toEqual([ids.terms, ids.stock]);
    expect(after.requirements[0]).toMatchObject({
      entryId: ids.sales,
      linked: true,
      linkIds: [out.link.id],
      link: { id: out.link.id },
    });

    // The dataset disappears: the requirement is back in the list, saying why.
    await h.owner.query('delete from datasets where id = $1', [c.datasetId]);
    const broken = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(broken.gaps[0]).toMatchObject({
      entryId: ids.sales,
      reason: 'link-broken',
      message: expect.stringContaining('dataset that does not exist'),
    });
    expect(broken.requirements[0]).toMatchObject({ status: 'link-broken', linked: false });

    // Removing the link leaves it simply not linked.
    const removed = await unlinkRequirement(h.db, c.org.editor, {
      repositoryId: c.forkId,
      requirementId: ids.sales,
    });
    expect(removed.removedLinkIds).toEqual([out.link.id]);
    const unlinked = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(unlinked.gaps[0]).toMatchObject({ entryId: ids.sales, reason: 'not-linked' });
  });

  it('every AI-proposed customisation carries a basis and a source', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    await linkAll(c);
    const provider = new AnsweringProvider((find) => ({
      customisations: [
        {
          entryId: ids.debtorDays,
          data: { number: 60 },
          reason: 'Customers pay in 60 days today, so 45 is out of reach at first.',
          citations: [find('Target debtor days'), find('Customers pay in 60 days')],
        },
        {
          entryId: ids.review,
          data: { instructions: 'Review the debtor list every Monday with the finance lead.' },
          reason: 'Debtor days were 58 last quarter, so a weekly review is needed.',
          citations: [find('Review debtors'), find('Debtor days last quarter')],
        },
        {
          entryId: ids.tone,
          data: { text: 'Firm' },
          reason: 'The playbook suggests a polite tone; a firmer one may suit.',
          citations: [find('Chasing tone')],
        },
        {
          // Cites a source the model was never given: left out.
          entryId: ids.escalate,
          data: { then: 'The managing director calls the customer.' },
          reason: 'Made up.',
          citations: ['source-999'],
        },
      ],
    }));
    setAiGateway(createAiGateway({ provider }));
    const mainBefore = await listEntries(h.db, c.org.editor, { repositoryId: c.forkId });

    const out = await proposeCustomisations(h.db, c.org.editor, {
      repositoryId: c.forkId,
      scope: 'all',
      instructions: 'We sell to large retailers.',
    });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]!.task).toContain('We sell to large retailers.');
    // The targets are named by id and type only; their titles reach the model as sources.
    const task = provider.requests[0]!.task;
    expect(task).toContain(`- ${ids.debtorDays}: `);
    for (const title of ['Target debtor days', 'Chasing tone', 'Review debtors']) {
      expect(task).not.toContain(title);
      expect(provider.requests[0]!.context).toContain(title);
    }
    expect(out.dropped).toEqual([{ entryId: ids.escalate, reason: 'no-source' }]);
    expect(out.customisations.map((x) => [x.targetEntryId, x.typeId, x.change, x.basis])).toEqual([
      [ids.debtorDays, 'hub.parameter-value', 'added', 'assumption'],
      [ids.review, 'hub.step', 'changed', 'verified-fact'],
      [ids.tone, 'hub.parameter-value', 'added', 'assumption'],
    ]);

    // A change request on the fork, marked as proposed by AI, waiting for review.
    const request = await getChangeRequest(h.db, c.org.viewer, {
      repositoryId: c.forkId,
      number: out.changeRequest.number,
    });
    expect(request).toMatchObject({ status: 'open', aiProposed: true, approvals: 0 });
    expect(request.description).toContain('(Assumption)');
    expect(request.description).toContain('(Verified)');

    // Each entry in it is stored with its basis, at least one source, and the AI call.
    for (const customisation of out.customisations) {
      expect(customisation.sources.length).toBeGreaterThan(0);
      const entry = await getEntry(h.db, c.org.editor, {
        repositoryId: c.forkId,
        entryId: customisation.entryId,
        at: request.headCommitId,
      });
      expect(entry.provenance).toMatchObject({
        basis: customisation.basis,
        ai: 'ai-proposed',
        aiCallId: out.aiCallId,
        acceptedBy: c.org.editor.id,
      });
      expect(entry.provenance!.sources).toEqual(customisation.sources);
      expect(entry.sources.every((s) => s.accessible)).toBe(true);
    }
    const review = out.customisations.find((x) => x.targetEntryId === ids.review)!;
    expect(review.sources).toEqual([
      expect.objectContaining({ kind: 'entry', repositoryId: c.forkId, entryId: ids.review }),
      expect.objectContaining({ kind: 'entry', repositoryId: c.brainId, entryId: c.verifiedFact }),
    ]);

    // Nothing reached the main version: a person reviews first.
    const mainAfter = await listEntries(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(mainAfter.entries).toEqual(mainBefore.entries);
    const adaptation = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(adaptation.parameters.every((p) => !p.set)).toBe(true);
    expect(adaptation.lastProposal).toEqual({
      changeRequestId: request.id,
      number: request.number,
      status: 'open',
    });

    // Once another person approves and accepts it, the settings are part of the fork.
    await createReview(h.db, c.org.approver, {
      repositoryId: c.forkId,
      number: request.number,
      decision: 'approve',
    });
    await acceptChangeRequest(h.db, c.org.owner, {
      repositoryId: c.forkId,
      number: request.number,
    });
    const applied = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(applied.parameters.map((p) => [p.entryId, p.set])).toEqual([
      [ids.tone, true],
      [ids.debtorDays, true],
    ]);
    expect(applied.status).toBe('complete');
  });

  it('data links never appear in a contribution back to the source', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    await linkAll(c);
    const brainCommit = await brainHead(c);
    // A setting, and a step customised by hand citing a company fact.
    const draft = await createDraft(h.db, c.org.editor, { repositoryId: c.forkId, title: 'Ours' });
    const setting = await putDraftEntry(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
      entry: {
        typeId: 'hub.parameter-value',
        data: { name: 'Target debtor days', parameter: { entryId: ids.debtorDays }, number: 50 },
      },
    });
    await putDraftEntry(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
      entryId: ids.review,
      entry: {
        typeId: 'hub.step',
        data: { name: 'Review debtors', instructions: 'Review the debtor list twice a week.' },
      },
      provenance: {
        basis: 'verified-fact',
        sources: [
          {
            kind: 'entry',
            repositoryId: c.brainId,
            entryId: c.verifiedFact,
            commitId: brainCommit,
          },
        ],
      },
    });
    await saveVersion(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
      message: 'Fitted to us',
    });
    await publishDraft(h.db, c.org.editor, { repositoryId: c.forkId, draftId: draft.id });

    const adaptation = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    const linkIds = adaptation.requirements.flatMap((r) => r.linkIds);
    expect(linkIds).toHaveLength(3);
    const selected = [ids.review, setting.entryId, ...linkIds];

    const preview = await previewContribution(h.db, c.org.editor, {
      repositoryId: c.forkId,
      entryIds: selected,
    });
    expect(preview.canSend).toBe(true);
    expect(preview.removed).toEqual(
      expect.arrayContaining(
        [...linkIds, setting.entryId].map((entryId) =>
          expect.objectContaining({ entryId, kind: 'company-private-entry' }),
        ),
      ),
    );
    const payload = JSON.stringify(preview.payload);
    for (const secret of [...linkIds, c.datasetId, c.connectionId, c.assumedFact, c.brainId])
      expect(payload).not.toContain(secret);
    expect(payload).not.toContain('hub.data-link');

    await createContribution(h.db, c.org.editor, {
      repositoryId: c.forkId,
      entryIds: selected,
      title: 'A twice-weekly review',
      expectedContentId: preview.contentId,
    });
    // Nothing in the source holds a data link, the company's data or its fork.
    const objects = await h.owner.query<{ body: unknown }>(
      'select body from objects where repository_id = $1',
      [playbook.repositoryId],
    );
    const stored = JSON.stringify(objects.rows);
    expect(stored).toContain('Review the debtor list twice a week.');
    for (const secret of [
      'hub.data-link',
      'hub.parameter-value',
      ...linkIds,
      c.datasetId,
      c.connectionId,
      c.brainId,
      c.forkId,
    ])
      expect(stored).not.toContain(secret);
  });

  it('the prompt log for an adaptation lists only that organisation’s sources and the playbook', async () => {
    const c = await companyWithFork(h, playbook);
    const other = await companyWithFork(h, playbook);
    await linkAll(c);
    await linkAll(other);
    const { ids } = playbook;
    const provider = new AnsweringProvider((find) => ({
      customisations: [
        {
          entryId: ids.debtorDays,
          data: { number: 55 },
          reason: 'Debtor days were 58 last quarter.',
          citations: [find('Debtor days last quarter')],
        },
      ],
    }));
    setAiGateway(createAiGateway({ provider }));
    await proposeCustomisations(h.db, c.org.editor, {
      repositoryId: c.forkId,
      scope: 'parameters',
    });

    const [call] = await aiCalls(c);
    expect(call).toMatchObject({ purpose: ADAPTATION_PURPOSE, status: 'succeeded' });
    const sources = call!.sources as SourceRef[];
    expect(sources.length).toBeGreaterThan(12);
    const own = new Set([c.forkId, c.brainId]);
    for (const source of sources) {
      if (source.kind === 'entry') expect(own.has(source.repositoryId)).toBe(true);
      else expect(source).toMatchObject({ kind: 'dataset', datasetId: c.datasetId });
    }
    // The playbook in full, the company's brain, its links and the dataset they use.
    const entrySources = sources.filter(
      (s): s is Extract<SourceRef, { kind: 'entry' }> => s.kind === 'entry',
    );
    expect(entrySources.filter((s) => s.repositoryId === c.forkId).map((s) => s.entryId)).toEqual(
      expect.arrayContaining(Object.values(ids)),
    );
    expect(
      entrySources
        .filter((s) => s.repositoryId === c.brainId)
        .map((s) => s.entryId)
        .sort(),
    ).toEqual([c.assumedFact, c.verifiedFact].sort());
    // Nothing of the other company, nor of the expert's own repository, is in the log or prompt.
    const logged = JSON.stringify(sources);
    const prompt = JSON.stringify(provider.requests);
    for (const foreign of [
      other.forkId,
      other.brainId,
      other.datasetId,
      other.connectionId,
      playbook.repositoryId,
    ]) {
      expect(logged).not.toContain(foreign);
      expect(prompt).not.toContain(foreign);
    }
    expect(prompt).not.toContain(other.org.id);
    expect(await aiCalls(other)).toEqual([]);
  });
});

/** The main version of the company's brain. */
async function brainHead(c: Company): Promise<string> {
  const result = await h.owner.query<{ commit_id: string }>(
    `select commit_id from refs where repository_id = $1 and name = 'main'`,
    [c.brainId],
  );
  return result.rows[0]!.commit_id;
}

describe('rules', () => {
  it('only the forking organisation adapts its fork; viewers read, editors write', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const link = {
      repositoryId: c.forkId,
      requirementId: ids.sales,
      source: { kind: 'dataset-column', datasetId: c.datasetId, column: 'amount' },
    };
    for (const outsider of [h.org.owner, h.outside.owner]) {
      await expectPlaybookError(
        getAdaptation(h.db, outsider, { repositoryId: c.forkId }),
        'NOT_FOUND',
      );
      await expectPlaybookError(linkRequirement(h.db, outsider, link), 'NOT_FOUND');
      await expectPlaybookError(
        unlinkRequirement(h.db, outsider, { repositoryId: c.forkId, requirementId: ids.sales }),
        'NOT_FOUND',
      );
      await expectPlaybookError(
        proposeCustomisations(h.db, outsider, { repositoryId: c.forkId }),
        'NOT_FOUND',
      );
    }
    // The playbook itself is not a fork: there is nothing to adapt.
    await expectPlaybookError(
      getAdaptation(h.db, h.org.owner, { repositoryId: playbook.repositoryId }),
      'NOT_FOUND',
    );
    await expectPlaybookError(linkRequirement(h.db, c.org.viewer, link), 'FORBIDDEN');
    // Another company's dataset is refused at the field, and nothing is written.
    const theirs = await companyWithFork(h, playbook);
    const refused = await expectPlaybookError(
      linkRequirement(h.db, c.org.editor, {
        ...link,
        source: { kind: 'dataset-column', datasetId: theirs.datasetId, column: 'amount' },
      }),
      'VALIDATION_FAILED',
    );
    expect(refused.details).toEqual({
      issues: [expect.objectContaining({ field: '/source', code: 'invalid-reference' })],
    });
    await expectPlaybookError(
      linkRequirement(h.db, c.org.editor, {
        ...link,
        source: { kind: 'dataset-column', datasetId: c.datasetId, column: 'margin' },
      }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      linkRequirement(h.db, c.org.editor, { ...link, requirementId: ids.review }),
      'NOT_FOUND',
    );
    expect(await listDrafts(h.db, c.org.editor, { repositoryId: c.forkId })).toEqual([]);
  });

  it('a person’s link goes to the main version, replaces the last one, and leaves no draft', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const first = await linkRequirement(h.db, c.org.editor, {
      repositoryId: c.forkId,
      requirementId: ids.terms,
      source: { kind: 'brain-entry', entryId: c.assumedFact },
      note: 'From the credit control team.',
    });
    expect(first.provenance).toMatchObject({ basis: 'verified-fact', ai: 'none' });
    expect(first.provenance.sources).toEqual([
      expect.objectContaining({ kind: 'entry', repositoryId: c.brainId, entryId: c.assumedFact }),
      expect.objectContaining({ kind: 'person', userId: c.org.editor.id }),
    ]);
    const again = await linkRequirement(h.db, c.org.editor, {
      repositoryId: c.forkId,
      requirementId: ids.terms,
      source: { kind: 'brain-entry', entryId: c.assumedFact },
      note: 'From the credit control team.',
    });
    expect(again).toMatchObject({ change: 'unchanged', link: { id: first.link.id } });
    expect(again.versionId).toBeUndefined();
    const replaced = await linkRequirement(h.db, c.org.editor, {
      repositoryId: c.forkId,
      requirementId: ids.terms,
      source: { kind: 'dataset-column', datasetId: c.datasetId, column: 'customer' },
    });
    expect(replaced).toMatchObject({ change: 'changed', link: { id: first.link.id } });
    expect(replaced.provenance.sources[0]).toEqual({
      kind: 'dataset',
      datasetId: c.datasetId,
      version: 1,
      column: 'customer',
    });
    const adaptation = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(adaptation.requirements[1]).toMatchObject({ linkIds: [first.link.id], linked: true });
    expect(await listDrafts(h.db, c.org.editor, { repositoryId: c.forkId })).toEqual([]);
    const entry = await getEntry(h.db, c.org.editor, {
      repositoryId: c.forkId,
      entryId: first.link.id,
    });
    expect(entry.data).toMatchObject({ source: { kind: 'dataset-column', column: 'customer' } });
    expect(entry.data.note).toBeUndefined();
  });

  it('an agent links in a draft it owns, and a fork that requires review takes drafts only', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const agent = await h.agentFor(c.org.editor);
    const link = {
      repositoryId: c.forkId,
      requirementId: ids.stock,
      source: { kind: 'connector-tool', connectionId: c.connectionId, toolId: 'list-records' },
    };
    await expectPlaybookError(linkRequirement(h.db, agent, link), 'AGENT_NOT_ALLOWED');
    const draft = await createDraft(h.db, agent, { repositoryId: c.forkId, title: 'Agent links' });
    const out = await linkRequirement(h.db, agent, { ...link, draftId: draft.id });
    expect(out).toMatchObject({ draftId: draft.id, change: 'added' });
    expect(out.provenance).toMatchObject({ basis: 'assumption', ai: 'none' });
    expect(out.provenance.sources).toEqual([
      expect.objectContaining({ kind: 'connector', connectionId: c.connectionId }),
    ]);
    // The main version is unchanged; the draft shows the link.
    const main = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(main.requirements[2]!.linked).toBe(false);
    const inDraft = await getAdaptation(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
    });
    expect(inDraft).toMatchObject({ draftId: draft.id });
    expect(inDraft.requirements[2]!.linked).toBe(true);
    // Disconnecting the app breaks the link.
    await h.owner.query(`update connections set status = 'disconnected' where id = $1`, [
      c.connectionId,
    ]);
    const disconnected = await getAdaptation(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
    });
    expect(disconnected.requirements[2]).toMatchObject({
      status: 'link-broken',
      problems: ['The connected app it uses has been disconnected.'],
    });

    await updateRepository(h.db, c.org.owner, { repositoryId: c.forkId, reviewRequired: true });
    await expectPlaybookError(
      linkRequirement(h.db, c.org.editor, {
        ...link,
        requirementId: ids.sales,
        source: { kind: 'dataset-column', datasetId: c.datasetId, column: 'amount' },
      }),
      'REVIEW_REQUIRED',
    );
    // The draft belongs to the person the agent acts for: a colleague cannot change it.
    await expectPlaybookError(
      unlinkRequirement(h.db, c.org.approver, {
        repositoryId: c.forkId,
        requirementId: ids.stock,
        draftId: draft.id,
      }),
      'FORBIDDEN',
    );
    const removed = await unlinkRequirement(h.db, agent, {
      repositoryId: c.forkId,
      requirementId: ids.stock,
      draftId: draft.id,
    });
    expect(removed).toEqual({ removedLinkIds: [out.link.id], draftId: draft.id });
    await expectPlaybookError(
      unlinkRequirement(h.db, agent, {
        repositoryId: c.forkId,
        requirementId: ids.stock,
        draftId: draft.id,
      }),
      'NOT_FOUND',
    );
  });

  it('without an AI model nothing is proposed, and the fork is adapted by hand', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    await expectPlaybookError(
      proposeCustomisations(h.db, c.org.editor, { repositoryId: c.forkId }),
      'AI_NOT_CONNECTED',
    );
    setAiGateway(createAiGateway({ provider: new ScriptedProvider({ connected: false }) }));
    await expectPlaybookError(
      proposeCustomisations(h.db, c.org.editor, { repositoryId: c.forkId }),
      'AI_NOT_CONNECTED',
    );
    expect(await aiCalls(c)).toEqual([expect.objectContaining({ status: 'not-connected' })]);
    expect(await listDrafts(h.db, c.org.editor, { repositoryId: c.forkId })).toEqual([]);

    // By hand: every requirement linked and every parameter set.
    await linkAll(c);
    const draft = await createDraft(h.db, c.org.editor, {
      repositoryId: c.forkId,
      title: DATA_LINKS_DRAFT_TITLE,
    });
    for (const [parameter, name, value] of [
      [ids.debtorDays, 'Target debtor days', { number: 50 }],
      [ids.tone, 'Chasing tone', { text: 'Firm' }],
    ] as const)
      await putDraftEntry(h.db, c.org.editor, {
        repositoryId: c.forkId,
        draftId: draft.id,
        entry: {
          typeId: 'hub.parameter-value',
          data: { name, parameter: { entryId: parameter }, ...value },
        },
      });
    await saveVersion(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
      message: 'Our settings',
    });
    await publishDraft(h.db, c.org.editor, { repositoryId: c.forkId, draftId: draft.id });
    const done = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(done).toMatchObject({ status: 'complete', gaps: [] });
    expect(done.parameters.every((p) => p.set)).toBe(true);
  });

  it('a proposal needs something to customise, and usable answers', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    setAiGateway(
      createAiGateway({
        provider: new AnsweringProvider(() => ({
          customisations: [
            // No change at all, and a value the setting cannot hold.
            {
              entryId: ids.review,
              data: { instructions: 'Review the debtor list every week.' },
              reason: 'Same.',
              citations: ['source-1'],
            },
            {
              entryId: ids.debtorDays,
              data: { quantity: { value: 3, unit: 'no-such-unit' } },
              reason: 'Wrong unit.',
              citations: ['source-1'],
            },
          ],
        })),
      }),
    );
    await expectPlaybookError(
      proposeCustomisations(h.db, c.org.editor, { repositoryId: c.forkId, scope: 'all' }),
      'AI_OUTPUT_INVALID',
    );
    expect(await listDrafts(h.db, c.org.editor, { repositoryId: c.forkId })).toEqual([]);
    await expectPlaybookError(
      proposeCustomisations(h.db, c.org.viewer, { repositoryId: c.forkId }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      proposeCustomisations(h.db, c.org.editor, { repositoryId: c.forkId, scope: 'everything' }),
      'VALIDATION_FAILED',
    );
  });
});

describe('condition checks', () => {
  it('a condition the company has checked clears or strengthens its warning, and never travels in a contribution', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const check = (condition: string, name: string, holds: string) => ({
      typeId: 'hub.applicability-check',
      data: { name, condition: { entryId: condition }, holds },
      provenance: { basis: 'verified-fact' as const, sources: [stated(c.org.editor)] },
    });
    // A person answers for the company: customers buy on credit (yes), sales are mostly in cash
    // (yes), and is not sure whether sales are seasonal.
    const written = await h.write(c.org.editor, c.forkId, [
      check(ids.credit, 'Customers buy on credit', 'yes'),
      check(ids.cash, 'Sales are mostly in cash', 'yes'),
      check(ids.seasonal, 'Sales are seasonal', 'not-sure'),
    ]);
    const [creditCheck, cashCheck, seasonalCheck] = written.entryIds;
    const checked = await getAdaptation(h.db, c.org.viewer, { repositoryId: c.forkId });
    // "Applies when", answered yes on a verified answer: no warning, even with nothing linked.
    // "Does not work when", answered yes: the stronger warning, resting on the company's answer.
    // "Not sure" settles nothing: the warning stays as it was, naming the check.
    expect(checked.warnings.map((w) => [w.entryId, w.kind, w.basis, w.check])).toEqual([
      [ids.cash, 'fails-here', 'verified-fact', { entryId: cashCheck, holds: 'yes' }],
      [ids.seasonal, 'cannot-check', 'assumption', { entryId: seasonalCheck, holds: 'not-sure' }],
    ]);
    expect(checked.warnings[0]!.reason).toContain('does not work in this situation');

    // The opposite answers: credit is not true of the company (the method may not apply), cash is
    // not (the author's warning clears).
    await h.write(c.org.editor, c.forkId, [
      { entryId: creditCheck, ...check(ids.credit, 'Customers buy on credit', 'no') },
      { entryId: cashCheck, ...check(ids.cash, 'Sales are mostly in cash', 'no') },
    ]);
    const answered = await getAdaptation(h.db, c.org.viewer, { repositoryId: c.forkId });
    expect(answered.warnings.map((w) => [w.entryId, w.kind, w.basis])).toEqual([
      [ids.credit, 'does-not-apply', 'verified-fact'],
      [ids.seasonal, 'cannot-check', 'assumption'],
    ]);

    // An agent's answer in its draft is an assumption: the warning says it is not confirmed.
    const agent = await h.agentFor(c.org.editor);
    const draft = await createDraft(h.db, agent, { repositoryId: c.forkId, title: 'Agent checks' });
    await putDraftEntry(h.db, agent, {
      repositoryId: c.forkId,
      draftId: draft.id,
      entryId: seasonalCheck!,
      entry: {
        typeId: 'hub.applicability-check',
        data: { name: 'Sales are seasonal', condition: { entryId: ids.seasonal }, holds: 'no' },
      },
      provenance: { basis: 'assumption', sources: [] },
    });
    const inDraft = await getAdaptation(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
    });
    expect(inDraft.warnings.find((w) => w.entryId === ids.seasonal)).toMatchObject({
      kind: 'rests-on-assumption',
      basis: 'assumption',
      check: { entryId: seasonalCheck, holds: 'no' },
    });

    // Checks are company-private: a contribution leaves them out.
    const preview = await previewContribution(h.db, c.org.editor, {
      repositoryId: c.forkId,
      entryIds: [creditCheck!, cashCheck!],
    });
    expect(preview.removed).toEqual(
      expect.arrayContaining(
        [creditCheck, cashCheck].map((entryId) =>
          expect.objectContaining({ entryId, kind: 'company-private-entry' }),
        ),
      ),
    );
    expect(JSON.stringify(preview.payload)).not.toContain('hub.applicability-check');
  });
});

describe('settings', () => {
  /** The adaptations row's counts, as the owner connection reads them. */
  async function recorded(c: Company) {
    const result = await h.owner.query<{ status: string; summary: { set: number } }>(
      'select status, summary from adaptations where fork_repository_id = $1',
      [c.forkId],
    );
    return result.rows[0];
  }

  it('a person’s setting goes to the main version, rests on their statement, replaces the last one and can be cleared', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const first = await setParameterValue(h.db, c.org.editor, {
      repositoryId: c.forkId,
      parameterId: ids.debtorDays,
      value: { number: 50 },
      rationale: 'Our board set it.',
    });
    expect(first).toMatchObject({
      change: 'added',
      versionId: expect.any(String),
      setting: {
        typeId: 'hub.parameter-value',
        companyPrivate: true,
        data: {
          name: 'Target debtor days',
          parameter: { entryId: ids.debtorDays },
          number: 50,
          rationale: 'Our board set it.',
        },
      },
    });
    expect(first.provenance).toMatchObject({ basis: 'verified-fact', ai: 'none' });
    expect(first.provenance.sources).toEqual([
      expect.objectContaining({ kind: 'person', userId: c.org.editor.id }),
    ]);
    expect(await listDrafts(h.db, c.org.editor, { repositoryId: c.forkId })).toEqual([]);
    let adaptation = await getAdaptation(h.db, c.org.viewer, { repositoryId: c.forkId });
    expect(adaptation.parameters.find((p) => p.entryId === ids.debtorDays)).toMatchObject({
      set: true,
      value: { id: first.setting.id },
    });
    // The adaptation is recorded after the write.
    expect((await recorded(c))?.summary.set).toBe(1);

    // The same value again changes nothing; another replaces it under the same entry.
    const again = await setParameterValue(h.db, c.org.editor, {
      repositoryId: c.forkId,
      parameterId: ids.debtorDays,
      value: { number: 50 },
      rationale: 'Our board set it.',
    });
    expect(again).toMatchObject({ change: 'unchanged', setting: { id: first.setting.id } });
    expect(again.versionId).toBeUndefined();
    const changed = await setParameterValue(h.db, c.org.editor, {
      repositoryId: c.forkId,
      parameterId: ids.debtorDays,
      value: { number: 40 },
    });
    expect(changed).toMatchObject({ change: 'changed', setting: { id: first.setting.id } });
    expect(changed.setting.data.rationale).toBeUndefined();
    await setParameterValue(h.db, c.org.editor, {
      repositoryId: c.forkId,
      parameterId: ids.tone,
      value: { text: 'Firm' },
    });
    expect((await recorded(c))?.summary.set).toBe(2);

    // Cleared, the playbook's suggestion applies again; clearing twice is NOT_FOUND.
    const cleared = await clearParameterValue(h.db, c.org.editor, {
      repositoryId: c.forkId,
      parameterId: ids.debtorDays,
    });
    expect(cleared).toMatchObject({ removedSettingIds: [first.setting.id] });
    adaptation = await getAdaptation(h.db, c.org.viewer, { repositoryId: c.forkId });
    expect(adaptation.parameters.find((p) => p.entryId === ids.debtorDays)!.set).toBe(false);
    expect((await recorded(c))?.summary.set).toBe(1);
    await expectPlaybookError(
      clearParameterValue(h.db, c.org.editor, {
        repositoryId: c.forkId,
        parameterId: ids.debtorDays,
      }),
      'NOT_FOUND',
    );
    expect(await listDrafts(h.db, c.org.editor, { repositoryId: c.forkId })).toEqual([]);
    expect(SETTINGS_DRAFT_TITLE).toBe('Settings');
  });

  it('a value must be of the parameter’s kind; viewers, outsiders, agents and review follow the link rules', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    const setting = { repositoryId: c.forkId, parameterId: ids.debtorDays, value: { number: 45 } };
    // Text for a number, then a number with a flag beside it: refused at the value.
    const wrongKind = await expectPlaybookError(
      setParameterValue(h.db, c.org.editor, { ...setting, value: { text: 'Fast' } }),
      'VALIDATION_FAILED',
    );
    expect(wrongKind.details).toEqual({
      issues: [
        expect.objectContaining({ field: '/value/text', code: 'unknown-field' }),
        expect.objectContaining({ field: '/value/number', code: 'required' }),
      ],
    });
    const twoValues = await expectPlaybookError(
      setParameterValue(h.db, c.org.editor, { ...setting, value: { number: 4, flag: true } }),
      'VALIDATION_FAILED',
    );
    expect(twoValues.details).toEqual({
      issues: [expect.objectContaining({ field: '/value/flag', code: 'unknown-field' })],
    });
    await expectPlaybookError(
      setParameterValue(h.db, c.org.editor, { ...setting, parameterId: ids.review }),
      'NOT_FOUND',
    );
    await expectPlaybookError(setParameterValue(h.db, c.org.viewer, setting), 'FORBIDDEN');
    for (const outsider of [h.org.owner, h.outside.owner]) {
      await expectPlaybookError(setParameterValue(h.db, outsider, setting), 'NOT_FOUND');
      await expectPlaybookError(
        clearParameterValue(h.db, outsider, { repositoryId: c.forkId, parameterId: ids.tone }),
        'NOT_FOUND',
      );
    }
    const untouched = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(untouched.parameters.every((p) => !p.set)).toBe(true);

    // An agent writes only in a draft it owns, and its value is an assumption.
    const agent = await h.agentFor(c.org.editor);
    await expectPlaybookError(setParameterValue(h.db, agent, setting), 'AGENT_NOT_ALLOWED');
    const draft = await createDraft(h.db, agent, { repositoryId: c.forkId, title: 'Settings' });
    const proposed = await setParameterValue(h.db, agent, { ...setting, draftId: draft.id });
    expect(proposed).toMatchObject({ change: 'added', draftId: draft.id });
    expect(proposed.provenance).toMatchObject({ basis: 'assumption', sources: [] });
    const inDraft = await getAdaptation(h.db, c.org.editor, {
      repositoryId: c.forkId,
      draftId: draft.id,
    });
    expect(inDraft.parameters.find((p) => p.entryId === ids.debtorDays)!.set).toBe(true);
    const main = await getAdaptation(h.db, c.org.editor, { repositoryId: c.forkId });
    expect(main.parameters.find((p) => p.entryId === ids.debtorDays)!.set).toBe(false);
    await clearParameterValue(h.db, agent, {
      repositoryId: c.forkId,
      parameterId: ids.debtorDays,
      draftId: draft.id,
    });

    // A fork that requires review is changed only in drafts.
    await updateRepository(h.db, c.org.owner, { repositoryId: c.forkId, reviewRequired: true });
    await expectPlaybookError(setParameterValue(h.db, c.org.editor, setting), 'REVIEW_REQUIRED');
  });

  it('declining one AI-proposed customisation takes it out of the change request; only the person who asked may', async () => {
    const c = await companyWithFork(h, playbook);
    const { ids } = playbook;
    setAiGateway(
      createAiGateway({
        provider: new AnsweringProvider((find) => ({
          customisations: [
            {
              entryId: ids.debtorDays,
              data: { number: 55 },
              reason: 'Debtor days were 58 last quarter.',
              citations: [find('Debtor days last quarter')],
            },
            {
              entryId: ids.escalate,
              data: { then: 'The finance lead calls the customer the same day.' },
              reason: 'The playbook names the finance lead.',
              citations: [find('Escalate late payers')],
            },
          ],
        })),
      }),
    );
    const out = await proposeCustomisations(h.db, c.org.editor, { repositoryId: c.forkId });
    setAiGateway(undefined);
    const number = out.changeRequest.number;
    const setting = out.customisations.find((x) => x.targetEntryId === ids.debtorDays)!;
    const decline = { repositoryId: c.forkId, number };

    // Another person, a viewer, and another organisation may not decline it.
    await expectPlaybookError(
      declineCustomisation(h.db, c.org.approver, { ...decline, entryId: ids.escalate }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      declineCustomisation(h.db, c.org.viewer, { ...decline, entryId: ids.escalate }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      declineCustomisation(h.db, h.outside.owner, { ...decline, entryId: ids.escalate }),
      'NOT_FOUND',
    );
    // Something the proposal does not change is not a customisation.
    await expectPlaybookError(
      declineCustomisation(h.db, c.org.editor, { ...decline, entryId: ids.review }),
      'NOT_FOUND',
    );

    // The rule goes back to how it was; the setting stays proposed.
    const restored = await declineCustomisation(h.db, c.org.editor, {
      ...decline,
      entryId: ids.escalate,
    });
    expect(restored).toMatchObject({
      entryId: ids.escalate,
      title: 'Escalate late payers',
      change: 'restored',
      versionId: expect.any(String),
    });
    let changes = await getChangeRequestChanges(h.db, c.org.editor, decline);
    expect(changes.comparison.changes.map((x) => x.entryId)).toEqual([setting.entryId]);
    await expectPlaybookError(
      declineCustomisation(h.db, c.org.editor, { ...decline, entryId: ids.escalate }),
      'NOT_FOUND',
    );
    // The new setting is taken out: the proposal holds nothing, and the main version never moved.
    const removed = await declineCustomisation(h.db, c.org.editor, {
      ...decline,
      entryId: setting.entryId,
    });
    expect(removed).toMatchObject({ change: 'removed', title: 'Target debtor days' });
    changes = await getChangeRequestChanges(h.db, c.org.editor, decline);
    expect(changes.comparison.changes).toEqual([]);
    const rule = await getEntry(h.db, c.org.editor, {
      repositoryId: c.forkId,
      entryId: ids.escalate,
    });
    expect(rule.data.then).toBe('The finance lead calls the customer.');
  });
});
