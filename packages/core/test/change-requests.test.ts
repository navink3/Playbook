/**
 * WP-15 acceptance tests: change requests, reviews and contributions, through the core services,
 * on real PostgreSQL as hub_app.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@hub/contracts';
import { registerType } from '@hub/ontology';
import {
  acceptChangeRequest,
  putDraftEntry,
  saveVersion,
  createChangeRequest,
  createContribution,
  createReview,
  getChangeRequest,
  getChangeRequestChanges,
  getEntry,
  listEntries,
  previewContribution,
} from '../src/index.js';
import {
  CONTRIBUTOR_NAME,
  createChangeHarness,
  principle,
  publish,
  type ChangeHarness,
} from './change-requests-fixtures.js';
import { expectHubError } from './fixtures.js';

let h: ChangeHarness;

beforeAll(async () => {
  h = await createChangeHarness();
  // A knowledge type that may link to any entry, so a link to a company entry can be tested.
  await registerType(h.db, h.operator.owner, {
    id: 'acme.checklist',
    version: 1,
    label: 'Checklist',
    pluralLabel: 'Checklists',
    description: 'Things to check, with links to related entries.',
    category: 'knowledge',
    sharingClass: 'knowledge',
    allowedIn: ['knowledge'],
    titleField: 'name',
    fields: [
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'items', label: 'Items', kind: 'richText' },
      { key: 'related', label: 'Related', kind: 'reference', targetTypes: ['*'], many: true },
    ],
  });
});
afterAll(async () => {
  await h?.close();
});

const requirement = (name: string) => ({
  typeId: 'hub.data-requirement',
  data: { name, description: `${name}, by month.`, dataKind: 'number' },
});

async function sourceRows(repositoryId: string) {
  const objects = await h.owner.query<{ body: unknown; company_private: boolean }>(
    `select body, company_private from objects where repository_id = $1`,
    [repositoryId],
  );
  const commits = await h.owner.query<{ message: string; body: unknown }>(
    `select message, body from commits where repository_id = $1`,
    [repositoryId],
  );
  return { objects: objects.rows, commits: commits.rows };
}

async function mainOf(repositoryId: string): Promise<string> {
  const result = await h.owner.query<{ commit_id: string }>(
    `select commit_id from refs where repository_id = $1 and name = 'main'`,
    [repositoryId],
  );
  return result.rows[0]!.commit_id;
}

describe('WP-15 change requests and review', () => {
  it('acceptance 1: a contribution carries knowledge only: no company-private entries, data links or dataset references reach the payload or the source', async () => {
    const source = await h.source([principle('Price on value'), requirement('Monthly revenue')]);
    const [valueId, requirementId] = source.entryIds as [string, string];
    const forkId = await h.fork(source);
    const company = h.outside;
    const datasetId = await h.createDataset(company.id, company.owner.id);
    const fileId = await h.createFile(company.id, company.owner.id);

    // The company adapts its fork: company data next to knowledge, and a dataset in the text.
    const first = await h.draft(
      company.editor,
      forkId,
      [
        {
          entryId: valueId,
          typeId: 'hub.principle',
          data: {
            name: 'Price on value',
            statement: `Set prices from the value customers see. Check dataset ${datasetId} monthly.`,
          },
        },
        {
          typeId: 'hub.principle',
          data: { name: 'Review prices each quarter', statement: 'Prices drift; review them.' },
          provenance: {
            basis: 'expert-knowledge',
            sources: [{ kind: 'file', fileId, location: { page: 2 } }],
          },
        },
        {
          typeId: 'hub.data-link',
          data: {
            name: 'Revenue from our sales data',
            requirement: { entryId: requirementId },
            source: { kind: 'dataset-column', datasetId, column: 'revenue' },
          },
        },
      ],
      { message: 'Secret fork version: our margins are thin' },
    );
    const [, quarterlyId, dataLinkId] = first.entryIds as [string, string, string];
    await publish(h, company.editor, forkId, first.draftId);
    const second = await h.draft(company.editor, forkId, [
      {
        typeId: 'hub.private-note',
        data: {
          name: 'Our margin',
          about: { entryId: valueId },
          body: 'Our margin is 12 per cent.',
        },
      },
      {
        typeId: 'acme.checklist',
        data: {
          name: 'Pricing checks',
          items: 'Check competitors. Check value.',
          related: [{ entryId: dataLinkId }, { entryId: quarterlyId }],
        },
      },
      {
        typeId: 'hub.document',
        data: {
          name: 'Pricing guide',
          body: 'How to set prices.',
          attachments: [{ fileId, name: 'Guide.pdf', mediaType: 'application/pdf' }],
        },
      },
    ]);
    const [noteId, checklistId, documentId] = second.entryIds as [string, string, string];
    await publish(h, company.editor, forkId, second.draftId);
    const selected = [valueId, quarterlyId, dataLinkId, noteId, checklistId, documentId];

    // The preview lists what is removed, and the dataset reference blocks sending.
    const blocked = await previewContribution(h.db, company.editor, {
      repositoryId: forkId,
      entryIds: selected,
    });
    expect(blocked.canSend).toBe(false);
    expect(blocked.blocked).toEqual([
      expect.objectContaining({ entryId: valueId, fieldPath: '/statement', kind: 'dataset' }),
    ]);
    expect(blocked.removed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryId: dataLinkId, kind: 'company-private-entry' }),
        expect.objectContaining({ entryId: noteId, kind: 'company-private-entry' }),
        expect.objectContaining({
          entryId: checklistId,
          fieldPath: '/related/0',
          kind: 'company-private-reference',
        }),
        expect.objectContaining({
          entryId: documentId,
          fieldPath: '/attachments/0',
          kind: 'company-file',
        }),
        expect.objectContaining({ entryId: quarterlyId, kind: 'company-source' }),
      ]),
    );
    const before = await sourceRows(source.repository.id);
    await expectHubError(
      createContribution(h.db, company.editor, { repositoryId: forkId, entryIds: selected }),
      'CONTRIBUTION_CONTAINS_PRIVATE',
    );
    const afterRefusal = await sourceRows(source.repository.id);
    expect(afterRefusal.objects).toHaveLength(before.objects.length);
    expect(afterRefusal.commits).toHaveLength(before.commits.length);

    // Edited, it can be sent: exactly what the preview showed.
    const fix = await h.draft(company.editor, forkId, [
      {
        entryId: valueId,
        typeId: 'hub.principle',
        data: { name: 'Price on value', statement: 'Set prices from the value customers see.' },
      },
    ]);
    await publish(h, company.editor, forkId, fix.draftId);
    const preview = await previewContribution(h.db, company.editor, {
      repositoryId: forkId,
      entryIds: selected,
    });
    expect(preview.canSend).toBe(true);
    expect(preview.baseRelease).toMatchObject({ id: source.releaseId, version: '1.0' });
    expect(preview.payload.map((p) => p.entryId).sort()).toEqual(
      [valueId, quarterlyId, checklistId, documentId].sort(),
    );
    const forbidden = [dataLinkId, noteId, datasetId, fileId, 'Our margin', '12 per cent'];
    const payloadText = JSON.stringify(preview.payload);
    for (const value of forbidden) expect(payloadText).not.toContain(value);
    const entriesText = JSON.stringify(preview.payload.map((p) => p.entry));
    expect(entriesText).not.toContain(CONTRIBUTOR_NAME);
    expect(preview.payload.find((p) => p.entryId === quarterlyId)?.provenance?.sources).toEqual([
      { kind: 'external', title: `Contributed by ${CONTRIBUTOR_NAME}` },
    ]);

    const request = await createContribution(h.db, company.editor, {
      repositoryId: forkId,
      entryIds: selected,
      title: 'Quarterly reviews and a checklist',
      expectedContentId: preview.contentId,
    });
    expect(request).toMatchObject({
      kind: 'contribution',
      status: 'open',
      number: 1,
      targetRepositoryId: source.repository.id,
      contributor: { orgId: company.id, forkRepositoryId: forkId, name: CONTRIBUTOR_NAME },
    });

    // The source reviews and accepts it like any other change request.
    const seen = await getChangeRequest(h.db, h.org.approver, {
      repositoryId: source.repository.id,
      number: request.number,
    });
    expect(seen.contributor?.name).toBe(CONTRIBUTOR_NAME);
    await createReview(h.db, h.org.approver, {
      repositoryId: source.repository.id,
      number: request.number,
      decision: 'approve',
    });
    const accepted = await acceptChangeRequest(h.db, h.org.owner, {
      repositoryId: source.repository.id,
      number: request.number,
    });
    expect(accepted.changeRequest.status).toBe('merged');

    // None of the company's data is anywhere in the source's objects or versions.
    const after = await sourceRows(source.repository.id);
    expect(after.objects.every((o) => !o.company_private)).toBe(true);
    const stored = JSON.stringify(after);
    for (const value of [...forbidden, 'Secret fork version']) expect(stored).not.toContain(value);
    for (const typeId of ['hub.data-link', 'hub.private-note'])
      expect(stored).not.toContain(`"typeId":"${typeId}"`);

    const main = await listEntries(h.db, h.org.owner, { repositoryId: source.repository.id });
    const byId = new Map(main.entries.map((e) => [e.id, e]));
    expect([...byId.keys()].sort()).toEqual(
      [valueId, requirementId, quarterlyId, checklistId, documentId].sort(),
    );
    expect(byId.get(checklistId)?.data.related).toEqual([{ entryId: quarterlyId }]);
    expect(byId.get(documentId)?.data.attachments).toBeUndefined();
    const quarterly = await getEntry(h.db, h.org.owner, {
      repositoryId: source.repository.id,
      entryId: quarterlyId,
    });
    expect(quarterly.provenance?.sources).toEqual([
      { kind: 'external', title: `Contributed by ${CONTRIBUTOR_NAME}` },
    ]);
  });

  it('acceptance 2: accepting is refused without the required approvals, and an approval counts only for the version it was given on', async () => {
    const source = await h.source([principle('Cash first')], { requiredApprovals: 2 });
    const repositoryId = source.repository.id;
    const [cashId] = source.entryIds as [string];
    const mainBefore = await mainOf(repositoryId);
    const draft = await h.draft(h.org.editor, repositoryId, [
      { entryId: cashId, ...principle('Cash first', 'Fix the cash cycle before chasing profit.') },
    ]);
    const request = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: draft.draftId,
      title: 'Sharper wording',
    });
    const ref = { repositoryId, number: request.number };

    await expectHubError(acceptChangeRequest(h.db, h.org.owner, ref), 'APPROVALS_MISSING');
    await createReview(h.db, h.org.approver, { ...ref, decision: 'approve' });
    const one = await expectHubError(
      acceptChangeRequest(h.db, h.org.owner, ref),
      'APPROVALS_MISSING',
    );
    expect(one.details).toMatchObject({ required: 2, approvals: 1 });
    expect(await mainOf(repositoryId)).toBe(mainBefore);

    // A new version of the draft needs fresh approval.
    const more = await addVersionAs(
      h.org.editor,
      repositoryId,
      draft.draftId,
      principle('Stock second'),
    );
    expect(more).not.toBe(request.headCommitId);
    const stale = await getChangeRequest(h.db, h.org.owner, ref);
    expect(stale.headCommitId).toBe(more);
    expect(stale.approvals).toBe(0);
    await createReview(h.db, h.org.admin, { ...ref, decision: 'approve' });
    await expectHubError(acceptChangeRequest(h.db, h.org.owner, ref), 'APPROVALS_MISSING');
    expect(await mainOf(repositoryId)).toBe(mainBefore);

    await createReview(h.db, h.org.approver, { ...ref, decision: 'approve' });
    const accepted = await acceptChangeRequest(h.db, h.org.owner, ref);
    expect(accepted.changeRequest).toMatchObject({ status: 'merged', approvals: 2 });
    expect(await mainOf(repositoryId)).toBe(accepted.version.id);
    const refusals = await h.auditRows({ action: 'cr.merge', actorId: h.org.owner.id });
    expect(
      refusals.filter((r) => r.result === 'failed' && r.resource_id === request.id),
    ).toHaveLength(3);
  });

  it('acceptance 3: an author, the person an agent acted for, and any AI agent cannot approve', async () => {
    const source = await h.source([principle('Know your costs')]);
    const repositoryId = source.repository.id;
    const [costsId] = source.entryIds as [string];

    // The approver's own request.
    const own = await h.draft(h.org.approver, repositoryId, [
      { entryId: costsId, ...principle('Know your costs', 'Every cost, every month.') },
    ]);
    const ownRequest = await createChangeRequest(h.db, h.org.approver, {
      repositoryId,
      draftId: own.draftId,
      title: 'Monthly costs',
    });
    await expectHubError(
      createReview(h.db, h.org.approver, {
        repositoryId,
        number: ownRequest.number,
        decision: 'approve',
      }),
      'SELF_APPROVAL_NOT_ALLOWED',
    );

    // An agent's request, for the owner: the owner cannot approve it.
    const agent = await h.agentFor(h.org.owner);
    const agentDraft = await h.draft(agent, repositoryId, [principle('Count cash daily')]);
    const agentRequest = await createChangeRequest(h.db, agent, {
      repositoryId,
      draftId: agentDraft.draftId,
      title: 'Suggested by the assistant',
    });
    await expectHubError(
      createReview(h.db, h.org.owner, {
        repositoryId,
        number: agentRequest.number,
        decision: 'approve',
      }),
      'SELF_APPROVAL_NOT_ALLOWED',
    );

    // Someone who saved a version into the request's draft is an author too.
    await addVersionAs(h.org.admin, repositoryId, own.draftId, principle('Admin addition'));
    await expectHubError(
      createReview(h.db, h.org.admin, {
        repositoryId,
        number: ownRequest.number,
        decision: 'approve',
      }),
      'SELF_APPROVAL_NOT_ALLOWED',
    );

    // No AI agent reviews or accepts, whoever it acts for.
    const approverAgent = await h.agentFor(h.org.admin, 'admin');
    for (const decision of ['approve', 'request-changes', 'comment'] as const)
      await expectHubError(
        createReview(h.db, approverAgent, {
          repositoryId,
          number: ownRequest.number,
          decision,
        }),
        'AGENT_NOT_ALLOWED',
      );
    await expectHubError(
      acceptChangeRequest(h.db, approverAgent, { repositoryId, number: ownRequest.number }),
      'AGENT_NOT_ALLOWED',
    );
    // An editor does not review at all.
    await expectHubError(
      createReview(h.db, h.org.editor, {
        repositoryId,
        number: ownRequest.number,
        decision: 'approve',
      }),
      'FORBIDDEN',
    );

    const state = await getChangeRequest(h.db, h.org.owner, {
      repositoryId,
      number: ownRequest.number,
    });
    expect(state.approvals).toBe(0);
    const denied = (await h.auditRows({ action: 'cr.review' })).filter(
      (r) => r.result === 'denied',
    );
    expect(denied.map((r) => r.details.code)).toEqual(
      expect.arrayContaining(['SELF_APPROVAL_NOT_ALLOWED', 'AGENT_NOT_ALLOWED', 'FORBIDDEN']),
    );

    // Someone else may approve it.
    await createReview(h.db, h.org.owner, {
      repositoryId,
      number: ownRequest.number,
      decision: 'approve',
    });
    expect(
      (await getChangeRequest(h.db, h.org.owner, { repositoryId, number: ownRequest.number }))
        .approvals,
    ).toBe(1);
  });

  it('acceptance 4: a stale request reports its overlaps and does not merge', async () => {
    const source = await h.source([principle('Collect early')]);
    const repositoryId = source.repository.id;
    const [collectId] = source.entryIds as [string];

    const late = await h.draft(h.org.editor, repositoryId, [
      { entryId: collectId, ...principle('Collect early', 'Invoice on the day of delivery.') },
    ]);
    const lateRequest = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: late.draftId,
      title: 'Invoice on delivery',
    });
    const early = await h.draft(h.org.approver, repositoryId, [
      { entryId: collectId, ...principle('Collect early', 'Ask for a deposit with every order.') },
    ]);
    const earlyRequest = await createChangeRequest(h.db, h.org.approver, {
      repositoryId,
      draftId: early.draftId,
      title: 'Deposits',
    });
    await createReview(h.db, h.org.owner, {
      repositoryId,
      number: earlyRequest.number,
      decision: 'approve',
    });
    await acceptChangeRequest(h.db, h.org.owner, { repositoryId, number: earlyRequest.number });

    // The first request is now stale: it overlaps what was accepted.
    const ref = { repositoryId, number: lateRequest.number };
    await createReview(h.db, h.org.approver, { ...ref, decision: 'approve' });
    const details = await getChangeRequest(h.db, h.org.owner, ref);
    expect(details.upToDate).toBe(false);
    const changes = await getChangeRequestChanges(h.db, h.org.owner, ref);
    expect(changes.conflicts).toEqual([
      expect.objectContaining({
        id: `${collectId}/statement`,
        kind: 'field',
        ours: 'Ask for a deposit with every order.',
        theirs: 'Invoice on the day of delivery.',
      }),
    ]);
    const mainBefore = await mainOf(repositoryId);
    const error = await expectHubError(
      acceptChangeRequest(h.db, h.org.owner, ref),
      'MERGE_CONFLICTS',
    );
    expect(error.details?.conflicts).toEqual([
      expect.objectContaining({ id: `${collectId}/statement` }),
    ]);
    expect(await mainOf(repositoryId)).toBe(mainBefore);
    expect((await getChangeRequest(h.db, h.org.owner, ref)).status).toBe('open');
    await expectHubError(
      acceptChangeRequest(h.db, h.org.owner, {
        ...ref,
        expectedMainVersionId: source.commitId,
        resolutions: [{ conflictId: `${collectId}/statement`, choice: 'theirs' }],
      }),
      'CONFLICT_STALE',
    );

    // Once the overlap is resolved, it is accepted.
    const accepted = await acceptChangeRequest(h.db, h.org.owner, {
      ...ref,
      expectedMainVersionId: mainBefore,
      resolutions: [{ conflictId: `${collectId}/statement`, choice: 'theirs' }],
    });
    const entry = await getEntry(h.db, h.org.owner, { repositoryId, entryId: collectId });
    expect(entry.data.statement).toBe('Invoice on the day of delivery.');
    expect(accepted.version.parents).toEqual([mainBefore, lateRequest.headCommitId]);
  });

  it('acceptance 5: AI-proposed requests are marked as such', async () => {
    const source = await h.source([principle('Watch the margin')]);
    const repositoryId = source.repository.id;

    const agent = await h.agentFor(h.org.editor);
    const byAgent = await h.draft(agent, repositoryId, [principle('Margin by product')]);
    const agentRequest = await createChangeRequest(h.db, agent, {
      repositoryId,
      draftId: byAgent.draftId,
      title: 'From the assistant',
    });
    expect(agentRequest.aiProposed).toBe(true);
    expect(agentRequest.createdBy).toMatchObject({
      kind: 'agent',
      id: agent.id,
      onBehalfOf: h.org.editor.id,
    });

    const flagged = await h.draft(h.org.editor, repositoryId, [principle('Margin by customer')]);
    const flaggedRequest = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: flagged.draftId,
      title: 'Drafted with AI help',
      aiProposed: true,
    });
    expect(flaggedRequest.aiProposed).toBe(true);

    const suggested = await h.draft(h.org.editor, repositoryId, [
      {
        ...principle('Margin by channel'),
        provenance: {
          ai: 'ai-proposed',
          sources: [{ kind: 'external', title: 'Industry margin survey' }],
          acceptedBy: h.org.editor.id,
        },
      },
    ]);
    const suggestedRequest = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: suggested.draftId,
      title: 'An AI suggestion, accepted',
    });
    expect(suggestedRequest.aiProposed).toBe(true);

    const plain = await h.draft(h.org.editor, repositoryId, [principle('Margin by region')]);
    const plainRequest = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: plain.draftId,
      title: 'Written by hand',
    });
    expect(plainRequest.aiProposed).toBe(false);

    // An agent's contribution from a fork is marked too, and the source sees the mark.
    const forkId = await h.fork(source);
    const forkAgent = await h.agentFor(h.outside.editor);
    const change = await h.draft(h.outside.editor, forkId, [principle('Margin by season')]);
    await publish(h, h.outside.editor, forkId, change.draftId);
    const contribution = await createContribution(h.db, forkAgent, {
      repositoryId: forkId,
      entryIds: change.entryIds,
    });
    expect(contribution.aiProposed).toBe(true);
    const seen = await getChangeRequest(h.db, h.org.owner, {
      repositoryId,
      number: contribution.number,
    });
    expect(seen.aiProposed).toBe(true);
    expect(seen.createdBy).toMatchObject({ kind: 'agent', orgId: h.outside.id });
  });
});

/** Saves one more version into an existing draft and returns the draft's new head. */
async function addVersionAs(
  actor: Actor,
  repositoryId: string,
  draftId: string,
  spec: { typeId: string; data: Record<string, unknown> },
): Promise<string> {
  await putDraftEntry(h.db, actor, { repositoryId, draftId, entry: spec });
  const saved = await saveVersion(h.db, actor, { repositoryId, draftId, message: 'More' });
  return saved.version.id;
}
