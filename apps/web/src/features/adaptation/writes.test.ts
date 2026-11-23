/**
 * WP-27: what the adaptation screen writes and reads beyond single core calls. Real PostgreSQL as
 * hub_app, through the same core services the screen calls (appDatabase() is pointed at the test
 * database). AI proposals use a provider for the tests behind a registered gateway.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@hub/contracts';
import {
  createAiGateway,
  type AiProvider,
  type ProviderRequest,
  type ProviderResult,
} from '@hub/ai';
import {
  createDraft,
  createRelease,
  createRepository,
  deleteDraft,
  forkRepository,
  getAdaptation,
  getChangeRequestChanges,
  listDrafts,
  listEntries,
  proposeCustomisations,
  publishDraft,
  putBrainEntry,
  putDraftEntry,
  saveVersion,
  setAiGateway,
} from '@hub/core';
import { createApiHarness, type ApiHarness, type Organisation } from '../../api/testing/harness';
import { proposalView, type AdaptContext } from './server';
import { clearSetting, declineCustomisation, saveSetting } from './writes';

let h: ApiHarness;
let expert: Organisation;
let company: Organisation;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  h = await createApiHarness();
  process.env.DATABASE_URL = h.tdb.appUrl;
  expert = await h.organisation({ name: 'Quill Methods' });
  company = await h.organisation({ name: 'Bramble Foods' });
});

afterEach(() => setAiGateway(undefined));

afterAll(async () => {
  process.env.DATABASE_URL = savedDatabaseUrl;
  await h?.close();
});

/** Writes entries into a repository's main version through a draft of their own. */
async function write(
  actor: Actor,
  repositoryId: string,
  entries: { typeId: string; data: Record<string, unknown> }[],
): Promise<string[]> {
  const draft = await createDraft(h.db, actor, { repositoryId, title: 'Entries' });
  const ids: string[] = [];
  for (const entry of entries)
    ids.push(
      (await putDraftEntry(h.db, actor, { repositoryId, draftId: draft.id, entry })).entryId,
    );
  await saveVersion(h.db, actor, { repositoryId, draftId: draft.id, message: 'Entries' });
  await publishDraft(h.db, actor, { repositoryId, draftId: draft.id });
  await deleteDraft(h.db, actor, { repositoryId, draftId: draft.id });
  return ids;
}

/** The expert's playbook with a setting to choose and a rule, released and forked by the company. */
async function forkOfPlaybook() {
  const repository = await createRepository(h.db, expert.owner, {
    name: 'Margin playbook',
    slug: `margin-${randomUUID().slice(0, 8)}`,
    visibility: 'public',
  });
  const [parameterId, ruleId] = await write(expert.editor, repository.id, [
    {
      typeId: 'hub.parameter',
      data: {
        name: 'Target margin',
        description: 'The margin to aim for.',
        valueKind: 'number',
        defaultNumber: 30,
      },
    },
    {
      typeId: 'hub.decision-rule',
      data: {
        name: 'Review prices',
        when: 'Margin falls below target.',
        then: 'Review prices.',
      },
    },
  ]);
  const release = await createRelease(h.db, expert.owner, {
    repositoryId: repository.id,
    version: '1.0',
  });
  const fork = await forkRepository(h.db, company.editor, {
    repositoryId: repository.id,
    releaseId: release.id,
    name: `Our margin playbook ${randomUUID().slice(0, 4)}`,
    acceptLicence: true,
  });
  return { forkId: fork.id, parameterId: parameterId!, ruleId: ruleId! };
}

/** A provider for the tests that answers from the prompt, finding source ids by title. */
class AnsweringProvider implements AiProvider {
  readonly name = 'scripted';
  readonly connected = true;
  constructor(private readonly answer: (find: (title: string) => string) => unknown) {}
  async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
    const find = (title: string) => {
      const match = new RegExp(`<source id="(source-\\d+)"[^>]*>\\nTitle: ${title} \\(`).exec(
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

describe('WP-27 adaptation screen writes', () => {
  it('a setting chosen by hand is applied to the main version, rests on the person, and can be cleared', async () => {
    const { forkId, parameterId } = await forkOfPlaybook();
    const out = await saveSetting(company.editor, {
      repositoryId: forkId,
      parameterId,
      value: { number: 42 },
      rationale: 'Our board set it.',
    });
    expect(out.change).toBe('added');

    let adaptation = await getAdaptation(h.db, company.editor, { repositoryId: forkId });
    const parameter = adaptation.parameters.find((p) => p.entryId === parameterId)!;
    expect(parameter.set).toBe(true);
    expect(parameter.value?.data).toMatchObject({
      name: 'Target margin',
      parameter: { entryId: parameterId },
      number: 42,
      rationale: 'Our board set it.',
    });
    const main = await listEntries(h.db, company.editor, {
      repositoryId: forkId,
      typeId: 'hub.parameter-value',
      withProvenance: true,
    });
    expect(main.entries).toHaveLength(1);
    expect(main.entries[0]!.provenance).toMatchObject({ basis: 'verified-fact', ai: 'none' });
    expect(main.entries[0]!.provenance!.sources).toEqual([
      expect.objectContaining({ kind: 'person', userId: company.editor.id }),
    ]);
    // No draft is left behind, and the same value again changes nothing.
    expect(await listDrafts(h.db, company.editor, { repositoryId: forkId })).toEqual([]);
    expect(
      (
        await saveSetting(company.editor, {
          repositoryId: forkId,
          parameterId,
          value: { number: 42 },
          rationale: 'Our board set it.',
        })
      ).change,
    ).toBe('unchanged');

    // A wrong kind of value is refused at the form's own field, and nothing changes.
    await expect(
      saveSetting(company.editor, {
        repositoryId: forkId,
        parameterId,
        value: { number: 'lots' as unknown as number },
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [expect.objectContaining({ field: '/value' })] },
    });
    // The setting's rules are core's (change request 029), the API's too: a value of another
    // kind than the parameter's is refused, though the setting type itself would hold it.
    await expect(
      saveSetting(company.editor, { repositoryId: forkId, parameterId, value: { text: '42' } }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [
          expect.objectContaining({ field: '/value', code: 'unknown-field' }),
          expect.objectContaining({ field: '/value', code: 'required' }),
        ],
      },
    });
    // A viewer may not choose settings.
    await expect(
      saveSetting(company.viewer, { repositoryId: forkId, parameterId, value: { number: 1 } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Another organisation cannot find the fork.
    await expect(
      saveSetting(expert.owner, { repositoryId: forkId, parameterId, value: { number: 1 } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await clearSetting(company.editor, { repositoryId: forkId, parameterId });
    adaptation = await getAdaptation(h.db, company.editor, { repositoryId: forkId });
    expect(adaptation.parameters.find((p) => p.entryId === parameterId)!.set).toBe(false);
    await expect(
      clearSetting(company.editor, { repositoryId: forkId, parameterId }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a setting in a named draft stays in the draft', async () => {
    const { forkId, parameterId } = await forkOfPlaybook();
    const draft = await createDraft(h.db, company.editor, { repositoryId: forkId, title: 'Adapt' });
    await saveSetting(company.editor, {
      repositoryId: forkId,
      draftId: draft.id,
      parameterId,
      value: { number: 25 },
    });
    const inDraft = await getAdaptation(h.db, company.editor, {
      repositoryId: forkId,
      draftId: draft.id,
    });
    expect(inDraft.parameters.find((p) => p.entryId === parameterId)!.set).toBe(true);
    const onMain = await getAdaptation(h.db, company.editor, { repositoryId: forkId });
    expect(onMain.parameters.find((p) => p.entryId === parameterId)!.set).toBe(false);
  });

  it('proposed customisations show their basis and sources, and declining one takes it out of the change request', async () => {
    const { forkId, parameterId, ruleId } = await forkOfPlaybook();
    const fact = await putBrainEntry(h.db, company.editor, {
      entry: {
        typeId: 'hub.company.fact',
        data: { name: 'Our margin', statement: 'Our margin was 41% last year.' },
      },
      provenance: {
        basis: 'verified-fact',
        sources: [
          { kind: 'person', userId: company.editor.id, statedAt: new Date().toISOString() },
        ],
      },
    } as Parameters<typeof putBrainEntry>[2]);
    await saveVersion(h.db, company.editor, {
      repositoryId: fact.repositoryId,
      draftId: fact.draftId,
      message: 'Our margin',
    });
    await publishDraft(h.db, company.editor, {
      repositoryId: fact.repositoryId,
      draftId: fact.draftId,
    });

    setAiGateway(
      createAiGateway({
        provider: new AnsweringProvider((find) => ({
          customisations: [
            {
              entryId: parameterId,
              data: { number: 40 },
              reason: 'Your margin was 41% last year.',
              citations: [find('Our margin')],
            },
            {
              entryId: ruleId,
              data: { then: 'Review prices with the finance lead.' },
              reason: 'The playbook names no owner.',
              citations: [find('Review prices')],
            },
          ],
        })),
      }),
    );
    const proposed = await proposeCustomisations(h.db, company.editor, { repositoryId: forkId });
    setAiGateway(undefined);
    const number = proposed.changeRequest.number;

    const adaptation = await getAdaptation(h.db, company.editor, { repositoryId: forkId });
    const context = {
      actor: company.editor,
      repository: { id: forkId, status: 'active' },
    } as unknown as AdaptContext;
    const view = (await proposalView(context, adaptation.lastProposal))!;
    expect(view.request.number).toBe(number);
    expect(view.canDecline).toBe(true);
    const byTitle = new Map(view.customisations.map((c) => [c.title, c]));
    expect([...byTitle.keys()].sort()).toEqual(['Review prices', 'Target margin']);
    const setting = byTitle.get('Target margin')!;
    expect(setting).toMatchObject({ change: 'added', basis: 'verified-fact', ai: 'ai-proposed' });
    expect(setting.sources.map((s) => s.href)).toEqual([
      expect.stringMatching(new RegExp(`^/company/entries/${fact.entryId}`)),
    ]);
    const rule = byTitle.get('Review prices')!;
    expect(rule).toMatchObject({ change: 'changed', basis: 'assumption', ai: 'ai-proposed' });
    expect(rule.sources).toHaveLength(1);
    expect(rule.sources[0]!.accessible).toBe(true);
    expect(rule.sources[0]!.href).toBeTruthy();

    // Someone else in the company sees them but may not decline them.
    const colleague = (await proposalView(
      { ...context, actor: company.approver } as AdaptContext,
      adaptation.lastProposal,
    ))!;
    expect(colleague.canDecline).toBe(false);
    await expect(
      declineCustomisation(company.viewer, { repositoryId: forkId, number, entryId: ruleId }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });

    // Declining the rule's change puts the rule back as it was; the setting stays proposed.
    await declineCustomisation(company.editor, { repositoryId: forkId, number, entryId: ruleId });
    let changes = await getChangeRequestChanges(h.db, company.editor, {
      repositoryId: forkId,
      number,
    });
    expect(changes.comparison.changes.map((c) => c.title)).toEqual(['Target margin']);
    // Declining the new setting leaves nothing in the proposal.
    await declineCustomisation(company.editor, {
      repositoryId: forkId,
      number,
      entryId: setting.entryId,
    });
    changes = await getChangeRequestChanges(h.db, company.editor, {
      repositoryId: forkId,
      number,
    });
    expect(changes.comparison.changes).toEqual([]);
    // The main version never changed.
    const main = await listEntries(h.db, company.editor, { repositoryId: forkId });
    expect(main.entries.find((e) => e.id === ruleId)!.data.then).toBe('Review prices.');
    expect(main.entries.filter((e) => e.typeId === 'hub.parameter-value')).toEqual([]);
  });
});
