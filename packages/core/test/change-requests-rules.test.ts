/**
 * Further tests: numbering, opening and closing requests, comments, the contributor's view of its
 * own contribution, every refusal of a contribution, and the repository's rules on an accepted
 * result.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptChangeRequest,
  closeChangeRequest,
  createChangeRequest,
  createComment,
  createContribution,
  createDraft,
  createReview,
  getChangeRequest,
  getChangeRequestChanges,
  listChangeRequests,
  listComments,
  listContributions,
  listEntries,
  listReviews,
  previewContribution,
  putDraftEntry,
  resolveComment,
  setVisibility,
  updateChangeRequest,
  updateRepository,
} from '../src/index.js';
import {
  CONTRIBUTOR_NAME,
  createChangeHarness,
  principle,
  publish,
  type ChangeHarness,
} from './change-requests-fixtures.js';
import { expectPlaybookError } from './fixtures.js';

let h: ChangeHarness;

beforeAll(async () => {
  h = await createChangeHarness();
});
afterAll(async () => {
  await h?.close();
});

/** A source with a release, a fork of it, and one changed principle in the fork's main version. */
async function sourceWithFork(settings: Parameters<ChangeHarness['source']>[1] = {}) {
  const source = await h.source([principle('Price on value')], settings);
  const forkId = await h.fork(source);
  const change = await h.draft(h.outside.editor, forkId, [principle('Review prices quarterly')]);
  await publish(h, h.outside.editor, forkId, change.draftId);
  return { source, forkId, entryIds: change.entryIds };
}

describe('change requests', () => {
  it('numbers requests in order per repository, contributions included, though a contributor cannot see the others', async () => {
    const { source, forkId, entryIds } = await sourceWithFork();
    const repositoryId = source.repository.id;
    const numbers: number[] = [];
    for (const name of ['One', 'Two', 'Three']) {
      const draft = await h.draft(h.org.editor, repositoryId, [principle(name)]);
      numbers.push(
        (
          await createChangeRequest(h.db, h.org.editor, {
            repositoryId,
            draftId: draft.draftId,
            title: name,
          })
        ).number,
      );
    }
    const contribution = await createContribution(h.db, h.outside.editor, {
      repositoryId: forkId,
      entryIds,
    });
    const draft = await h.draft(h.org.editor, repositoryId, [principle('Four')]);
    const after = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: draft.draftId,
      title: 'Four',
    });
    expect([...numbers, contribution.number, after.number]).toEqual([1, 2, 3, 4, 5]);

    // The contributor lists only its own contribution; the owner lists all five.
    const theirs = await listChangeRequests(h.db, h.outside.viewer, { repositoryId });
    expect(theirs.items.map((r) => r.number)).toEqual([4]);
    const all = await listChangeRequests(h.db, h.org.viewer, { repositoryId });
    expect(all.items.map((r) => r.number)).toEqual([5, 4, 3, 2, 1]);
    const page = await listChangeRequests(h.db, h.org.viewer, { repositoryId, limit: 2 });
    expect(page.items.map((r) => r.number)).toEqual([5, 4]);
    const next = await listChangeRequests(h.db, h.org.viewer, {
      repositoryId,
      limit: 2,
      cursor: page.nextCursor,
    });
    expect(next.items.map((r) => r.number)).toEqual([3, 2]);
    await expectPlaybookError(
      getChangeRequest(h.db, h.outside.editor, { repositoryId, number: 1 }),
      'NOT_FOUND',
    );
    // A third organisation, which can read the public repository, sees none of them.
    expect((await listChangeRequests(h.db, h.operator.owner, { repositoryId })).items).toEqual([]);
    await expectPlaybookError(
      getChangeRequest(h.db, h.operator.owner, { repositoryId, number: 4 }),
      'NOT_FOUND',
    );
    expect(
      (await listContributions(h.db, h.outside.viewer, { repositoryId: forkId })).map(
        (r) => r.number,
      ),
    ).toEqual([4]);
  });

  it('opens a request only from a saved draft with changes, once, by someone who may edit the draft', async () => {
    const source = await h.source([principle('Stock less')]);
    const repositoryId = source.repository.id;
    const draft = await createDraft(h.db, h.org.editor, { repositoryId, title: 'Empty' });
    await expectPlaybookError(
      createChangeRequest(h.db, h.org.editor, { repositoryId, draftId: draft.id, title: 'Empty' }),
      'VALIDATION_FAILED',
    );
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId,
      draftId: draft.id,
      entry: principle('Unsaved'),
    });
    const unsaved = await expectPlaybookError(
      createChangeRequest(h.db, h.org.editor, { repositoryId, draftId: draft.id, title: 'x' }),
      'VALIDATION_FAILED',
    );
    expect(unsaved.details?.issues?.[0]?.message).toMatch(/unsaved changes/);

    const saved = await h.draft(h.org.editor, repositoryId, [principle('Saved')]);
    await expectPlaybookError(
      createChangeRequest(h.db, h.org.viewer, {
        repositoryId,
        draftId: saved.draftId,
        title: 'Viewer',
      }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      createChangeRequest(h.db, h.org.approver, {
        repositoryId,
        draftId: saved.draftId,
        title: 'Not my draft',
      }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      createChangeRequest(h.db, h.outside.owner, {
        repositoryId,
        draftId: saved.draftId,
        title: 'Outsider',
      }),
      'NOT_FOUND',
    );
    const request = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: saved.draftId,
      title: 'Saved',
      description: 'A saved principle.',
    });
    expect(request).toMatchObject({
      kind: 'internal',
      status: 'open',
      sourceRef: `draft/${saved.draftId}`,
      baseCommitId: source.commitId,
      aiProposed: false,
      approvals: 0,
      requiredApprovals: 1,
      upToDate: true,
      reviewPolicy: { requiredApprovals: 1, approverRoles: ['owner', 'admin', 'approver'] },
    });
    await expectPlaybookError(
      createChangeRequest(h.db, h.org.editor, {
        repositoryId,
        draftId: saved.draftId,
        title: 'Again',
      }),
      'VALIDATION_FAILED',
    );

    const changes = await getChangeRequestChanges(h.db, h.org.viewer, {
      repositoryId,
      number: request.number,
    });
    expect(changes.conflicts).toEqual([]);
    expect(changes.comparison.summary).toEqual([expect.stringContaining('Saved')]);
  });

  it('a request for changes blocks acceptance until the reviewer approves again', async () => {
    const source = await h.source([principle('Margins matter')]);
    const repositoryId = source.repository.id;
    const draft = await h.draft(h.org.editor, repositoryId, [principle('Track margins weekly')]);
    const request = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: draft.draftId,
      title: 'Weekly margins',
    });
    const ref = { repositoryId, number: request.number };
    await createReview(h.db, h.org.admin, { ...ref, decision: 'approve' });
    await createReview(h.db, h.org.approver, {
      ...ref,
      decision: 'request-changes',
      body: 'Say why weekly.',
    });
    const blocked = await expectPlaybookError(
      acceptChangeRequest(h.db, h.org.owner, ref),
      'APPROVALS_MISSING',
    );
    expect(blocked.message).toMatch(/asked for changes/);
    // A review comment neither approves nor withdraws a request for changes.
    await createReview(h.db, h.org.approver, { ...ref, decision: 'comment', body: 'Thinking.' });
    await expectPlaybookError(acceptChangeRequest(h.db, h.org.owner, ref), 'APPROVALS_MISSING');
    await expectPlaybookError(
      createReview(h.db, h.org.approver, {
        ...ref,
        decision: 'approve',
        expectedVersionId: source.commitId,
      }),
      'CONFLICT_STALE',
    );
    await createReview(h.db, h.org.approver, {
      ...ref,
      decision: 'approve',
      expectedVersionId: request.headCommitId,
    });
    const reviews = await listReviews(h.db, h.org.viewer, ref);
    expect(reviews.map((r) => [r.decision, r.current])).toEqual([
      ['approve', true],
      ['request-changes', true],
      ['comment', true],
      ['approve', true],
    ]);
    const accepted = await acceptChangeRequest(h.db, h.org.owner, ref);
    expect(accepted.changeRequest).toMatchObject({
      status: 'merged',
      mergedBy: h.org.owner.id,
      mergedCommitId: accepted.version.id,
    });
    expect(accepted.changeRequest.approvedBy.sort()).toEqual(
      [h.org.admin.id, h.org.approver.id].sort(),
    );
    await expectPlaybookError(acceptChangeRequest(h.db, h.org.owner, ref), 'VALIDATION_FAILED');
    await expectPlaybookError(
      createReview(h.db, h.org.admin, { ...ref, decision: 'approve' }),
      'VALIDATION_FAILED',
    );
  });

  it('applies the repository rules to the accepted result: two requests cannot each add the one overview', async () => {
    const source = await h.source([principle('Start small')]);
    const repositoryId = source.repository.id;
    const overview = (name: string) => ({
      typeId: 'hub.overview',
      data: { name, problem: 'Cash is tied up.', outcome: 'Cash is released.' },
    });
    const numbers: number[] = [];
    for (const name of ['First overview', 'Second overview']) {
      const draft = await h.draft(h.org.editor, repositoryId, [overview(name)]);
      const request = await createChangeRequest(h.db, h.org.editor, {
        repositoryId,
        draftId: draft.draftId,
        title: name,
      });
      await createReview(h.db, h.org.approver, {
        repositoryId,
        number: request.number,
        decision: 'approve',
      });
      numbers.push(request.number);
    }
    await acceptChangeRequest(h.db, h.org.owner, { repositoryId, number: numbers[0]! });
    const before = await listEntries(h.db, h.org.owner, { repositoryId });
    await expectPlaybookError(
      acceptChangeRequest(h.db, h.org.owner, { repositoryId, number: numbers[1]! }),
      'SINGLETON_EXISTS',
    );
    const after = await listEntries(h.db, h.org.owner, { repositoryId });
    expect(after.versionId).toBe(before.versionId);
    expect(
      (await getChangeRequest(h.db, h.org.owner, { repositoryId, number: numbers[1]! })).status,
    ).toBe('open');
  });

  it('edits, closes and comments on a request; a comment on a change names an entry it changes', async () => {
    const source = await h.source([principle('Pay suppliers on time')]);
    const repositoryId = source.repository.id;
    const [payId] = source.entryIds as [string];
    const draft = await h.draft(h.org.editor, repositoryId, [
      { entryId: payId, ...principle('Pay suppliers on time', 'Never pay early.') },
    ]);
    const request = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: draft.draftId,
      title: 'Payment timing',
    });
    const ref = { repositoryId, number: request.number };

    const edited = await updateChangeRequest(h.db, h.org.editor, {
      ...ref,
      title: 'Pay on the due date',
    });
    expect(edited.title).toBe('Pay on the due date');
    await expectPlaybookError(
      updateChangeRequest(h.db, h.org.viewer, { ...ref, title: 'Viewer edit' }),
      'FORBIDDEN',
    );

    await expectPlaybookError(
      createComment(h.db, h.org.viewer, { ...ref, body: 'About what?', fieldPath: '/statement' }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      createComment(h.db, h.org.viewer, { ...ref, body: 'Wrong one', entryId: draft.draftId }),
      'VALIDATION_FAILED',
    );
    const onChange = await createComment(h.db, h.org.viewer, {
      ...ref,
      body: 'Early payment discounts?',
      entryId: payId,
      fieldPath: '/statement',
    });
    expect(onChange).toMatchObject({
      entryId: payId,
      fieldPath: '/statement',
      author: { kind: 'user', id: h.org.viewer.id, orgId: h.org.id },
    });
    const agent = await h.agentFor(h.org.editor);
    const byAgent = await createComment(h.db, agent, { ...ref, body: 'Noted by the assistant.' });
    expect(byAgent.author).toMatchObject({ kind: 'agent', onBehalfOf: h.org.editor.id });
    const resolved = await resolveComment(h.db, h.org.editor, { ...ref, commentId: onChange.id });
    expect(resolved.resolvedAt).toBeDefined();
    const comments = await listComments(h.db, h.org.owner, ref);
    expect(comments.map((c) => c.body)).toEqual([
      'Early payment discounts?',
      'Noted by the assistant.',
    ]);

    // The editor closes their own request; viewers cannot; a closed request cannot be accepted.
    await expectPlaybookError(closeChangeRequest(h.db, h.org.viewer, ref), 'FORBIDDEN');
    const closed = await closeChangeRequest(h.db, h.org.editor, ref);
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).toBeDefined();
    await expectPlaybookError(acceptChangeRequest(h.db, h.org.owner, ref), 'VALIDATION_FAILED');
    const closedList = await listChangeRequests(h.db, h.org.viewer, {
      repositoryId,
      status: 'closed',
    });
    expect(closedList.items.map((r) => r.number)).toEqual([request.number]);
  });
});

describe('contributions', () => {
  it('the contributor sees, comments on and closes its own contribution, and cannot review or accept it', async () => {
    const { source, forkId, entryIds } = await sourceWithFork();
    const repositoryId = source.repository.id;
    const contribution = await createContribution(h.db, h.outside.editor, {
      repositoryId: forkId,
      entryIds,
      title: 'Quarterly reviews',
    });
    const ref = { repositoryId, number: contribution.number };
    expect(
      (await h.auditRows({ action: 'cross-org.contribution.deliver' })).map((r) => r.resource_id),
    ).toContain(repositoryId);

    const theirs = await getChangeRequest(h.db, h.outside.viewer, ref);
    expect(theirs).toMatchObject({ status: 'open', upToDate: null, approvals: 0 });
    await expectPlaybookError(getChangeRequestChanges(h.db, h.outside.viewer, ref), 'NOT_FOUND');

    const question = await createComment(h.db, h.org.approver, { ...ref, body: 'Why quarterly?' });
    const answer = await createComment(h.db, h.outside.editor, {
      ...ref,
      body: 'Prices drift within a year.',
    });
    expect(answer.author.orgId).toBe(h.outside.id);
    expect(
      (await h.auditRows({ action: 'cross-org.contribution.comment' })).map((r) => r.resource_id),
    ).toContain(contribution.id);
    const seenBySource = await listComments(h.db, h.org.owner, ref);
    expect(seenBySource.map((c) => [c.body, c.author.orgId])).toEqual([
      [question.body, h.org.id],
      [answer.body, h.outside.id],
    ]);
    const seenByContributor = await listComments(h.db, h.outside.viewer, ref);
    expect(seenByContributor.map((c) => c.author.orgId)).toEqual([h.org.id, h.outside.id]);
    await expectPlaybookError(
      resolveComment(h.db, h.outside.editor, { ...ref, commentId: question.id }),
      'FORBIDDEN',
    );

    await createReview(h.db, h.org.approver, { ...ref, decision: 'request-changes' });
    expect((await listReviews(h.db, h.outside.viewer, ref)).map((r) => r.decision)).toEqual([
      'request-changes',
    ]);
    await expectPlaybookError(
      createReview(h.db, h.outside.owner, { ...ref, decision: 'approve' }),
      'FORBIDDEN',
    );
    await expectPlaybookError(acceptChangeRequest(h.db, h.outside.owner, ref), 'FORBIDDEN');
    await expectPlaybookError(
      updateChangeRequest(h.db, h.outside.editor, {
        ...ref,
        title: `Ideas from ${CONTRIBUTOR_NAME}`,
      }),
      'CONTRIBUTION_CONTAINS_PRIVATE',
    );
    // Another member of the contributing company may close it too: it is the company's own.
    const closed = await closeChangeRequest(h.db, h.outside.admin, ref);
    expect(closed.status).toBe('closed');
    expect((await getChangeRequest(h.db, h.org.owner, ref)).status).toBe('closed');
  });

  it('refuses a contribution the source does not accept, from a viewer, from a repository that is not a fork, and with nothing to send', async () => {
    const closedSource = await sourceWithFork({ acceptsContributions: false });
    await expectPlaybookError(
      previewContribution(h.db, h.outside.editor, {
        repositoryId: closedSource.forkId,
        entryIds: closedSource.entryIds,
      }),
      'CONTRIBUTIONS_NOT_ACCEPTED',
    );

    const { source, forkId, entryIds } = await sourceWithFork();
    await expectPlaybookError(
      createContribution(h.db, h.outside.viewer, { repositoryId: forkId, entryIds }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      createContribution(h.db, h.org.owner, { repositoryId: forkId, entryIds }),
      'NOT_FOUND',
    );
    const own = await h.newRepository(h.outside.owner, { name: 'Not a fork' });
    await expectPlaybookError(
      previewContribution(h.db, h.outside.editor, { repositoryId: own.id, entryIds }),
      'VALIDATION_FAILED',
    );
    const [unchangedId] = source.entryIds as [string];
    const nothing = await expectPlaybookError(
      previewContribution(h.db, h.outside.editor, {
        repositoryId: forkId,
        entryIds: [unchangedId],
      }),
      'VALIDATION_FAILED',
    );
    expect(nothing.details?.issues?.[0]?.field).toBe('/entryIds/0');

    const preview = await previewContribution(h.db, h.outside.editor, {
      repositoryId: forkId,
      entryIds,
    });
    await expectPlaybookError(
      createContribution(h.db, h.outside.editor, {
        repositoryId: forkId,
        entryIds,
        expectedContentId: source.commitId,
      }),
      'CONFLICT_STALE',
    );
    expect(preview.canSend).toBe(true);

    // When the source can no longer be read, there is nowhere to send it.
    await setVisibility(h.db, h.org.owner, {
      repositoryId: source.repository.id,
      visibility: 'private',
    });
    await expectPlaybookError(
      previewContribution(h.db, h.outside.editor, { repositoryId: forkId, entryIds }),
      'SOURCE_ACCESS_REVOKED',
    );
  });

  it('blocks sending while the text or the title names the company', async () => {
    const { forkId, entryIds } = await sourceWithFork();
    const named = await h.draft(h.outside.editor, forkId, [
      {
        entryId: entryIds[0]!,
        ...principle('Review prices quarterly', `At ${CONTRIBUTOR_NAME.toUpperCase()} we do.`),
      },
    ]);
    await publish(h, h.outside.editor, forkId, named.draftId);
    const preview = await previewContribution(h.db, h.outside.editor, {
      repositoryId: forkId,
      entryIds,
      title: `From ${CONTRIBUTOR_NAME}`,
    });
    expect(preview.canSend).toBe(false);
    expect(preview.blocked.map((b) => [b.entryId, b.fieldPath, b.kind])).toEqual([
      [entryIds[0], '/statement', 'company-name'],
      ['', '/title', 'company-name'],
    ]);
    const error = await expectPlaybookError(
      createContribution(h.db, h.outside.editor, { repositoryId: forkId, entryIds }),
      'CONTRIBUTION_CONTAINS_PRIVATE',
    );
    expect(error.details?.issues).toEqual([
      expect.objectContaining({ field: `/entries/${entryIds[0]}/data/statement` }),
    ]);
  });

  it('refuses contributions once the source turns them off, and writes nothing there', async () => {
    const { source, forkId, entryIds } = await sourceWithFork();
    await updateRepository(h.db, h.org.owner, {
      repositoryId: source.repository.id,
      acceptsContributions: false,
    });
    const before = await h.owner.query(
      `select count(*)::int as n from objects where repository_id = $1`,
      [source.repository.id],
    );
    await expectPlaybookError(
      createContribution(h.db, h.outside.editor, { repositoryId: forkId, entryIds }),
      'CONTRIBUTIONS_NOT_ACCEPTED',
    );
    const after = await h.owner.query(
      `select count(*)::int as n from objects where repository_id = $1`,
      [source.repository.id],
    );
    expect(after.rows[0].n).toBe(before.rows[0].n);
    const requests = await h.owner.query(
      `select count(*)::int as n from change_requests where target_repository_id = $1`,
      [source.repository.id],
    );
    expect(requests.rows[0].n).toBe(0);
  });
});
