/**
 * Against real PostgreSQL as hub_app: ratings and reviews of playbooks. Only a company that forked
 * a playbook reviews it, once, about the release its fork is on; the database itself refuses a
 * review without the company's own fork. The writer chooses whether names are shown, and an unnamed
 * review stores none. The publisher replies; operators hide and show; a hidden review leaves every
 * list and count except its company's own. AI never writes a review. The Library shows each
 * playbook's rating and sorts by it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { withActor } from '@playbook/db';
import {
  deleteMyReview,
  deleteReviewReply,
  forkRepository,
  getReviewSummary,
  hideReview,
  listPlaybookReviews,
  replyToReview,
  saveMyReview,
  searchLibrary,
  showReview,
} from '../src/index.js';
import { publishPlaybook, type Playbook } from './adaptation-fixtures.js';
import { freshOrganisation } from './brain-fixtures.js';
import { expectPlaybookError } from './fixtures.js';
import { createNotificationHarness, type NotificationHarness } from './notifications-fixtures.js';
import type { Organisation } from './repositories-fixtures.js';

let h: NotificationHarness;
let playbook: Playbook;

beforeAll(async () => {
  h = await createNotificationHarness();
  playbook = await publishPlaybook(h);
});
afterAll(async () => {
  await h?.close();
});

/** A company with its own fork of the playbook. */
async function companyUsingIt(name?: string): Promise<{ org: Organisation; forkId: string }> {
  const org = await freshOrganisation(h);
  if (name) await h.owner.query('update organization set name = $1 where id = $2', [name, org.id]);
  const fork = await forkRepository(h.db, org.editor, {
    repositoryId: playbook.repositoryId,
    releaseId: playbook.releaseId,
    acceptLicence: true,
  });
  return { org, forkId: fork.id };
}

const review = (org: Organisation, rating: number, showNames = true, text?: string) =>
  saveMyReview(h.db, org.editor, {
    repositoryId: playbook.repositoryId,
    rating,
    showNames,
    ...(text ? { text } : {}),
  });

describe('ratings and reviews', () => {
  it('only a company that forked the playbook reviews it, once, about the release its fork is on', async () => {
    const stranger = await freshOrganisation(h);
    const before = await getReviewSummary(h.db, stranger.editor, {
      repositoryId: playbook.repositoryId,
    });
    expect(before).toMatchObject({ reviewable: true, mayReview: false, whyNot: 'no-fork' });
    const refused = await expectPlaybookError(review(stranger, 5), 'FORBIDDEN');
    expect(refused.message).toMatch(/Fork it first/);

    const { org } = await companyUsingIt('Fernhill Foods');
    // A viewer may not write the company's review; an editor may.
    expect(
      await getReviewSummary(h.db, org.viewer, { repositoryId: playbook.repositoryId }),
    ).toMatchObject({ mayReview: false, whyNot: 'role' });
    await expectPlaybookError(
      saveMyReview(h.db, org.viewer, {
        repositoryId: playbook.repositoryId,
        rating: 5,
        showNames: true,
      }),
      'FORBIDDEN',
    );
    const first = await review(org, 3, true, 'Clear steps, thin on seasonality.');
    expect(first).toMatchObject({
      rating: 3,
      text: 'Clear steps, thin on seasonality.',
      release: { id: playbook.releaseId, version: '1.0' },
      writer: { named: true, companyName: 'Fernhill Foods' },
      mine: true,
    });
    expect(first.writer.label).toMatch(/, Fernhill Foods$/);
    // Saving again replaces it: still one review from the company.
    const second = await review(org, 4, true, 'Better once we linked our sales.');
    expect(second.id).toBe(first.id);
    const mine = (
      await listPlaybookReviews(h.db, stranger.viewer, { repositoryId: playbook.repositoryId })
    ).filter((r) => r.writer.companyName === 'Fernhill Foods');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ rating: 4, mine: false });
    const summary = await getReviewSummary(h.db, org.editor, {
      repositoryId: playbook.repositoryId,
    });
    expect(summary).toMatchObject({ mayReview: true, mine: { id: first.id, rating: 4 } });
    expect(summary.count).toBeGreaterThanOrEqual(1);
    expect(summary.byRating['4']).toBeGreaterThanOrEqual(1);

    // Removing it removes it.
    await deleteMyReview(h.db, org.editor, { repositoryId: playbook.repositoryId });
    expect(
      (await getReviewSummary(h.db, org.editor, { repositoryId: playbook.repositoryId })).mine,
    ).toBeUndefined();
    await expectPlaybookError(
      deleteMyReview(h.db, org.editor, { repositoryId: playbook.repositoryId }),
      'NOT_FOUND',
    );
  });

  it('the database itself refuses a review without the company’s own fork of the playbook', async () => {
    const { org, forkId } = await companyUsingIt();
    const other = await companyUsingIt();
    const insert = (fork: string) =>
      withActor(h.db, org.editor, (tx) =>
        tx.execute(sql`insert into playbook_reviews
          (org_id, repository_id, fork_repository_id, release_id, rating, written_by)
          values (${org.id}, ${playbook.repositoryId}, ${fork}, ${playbook.releaseId}, 5, ${org.editor.id})`),
      );
    // Another company's fork, and the playbook itself, are refused by row-level security.
    const refusal = async (fork: string) => {
      const error = (await insert(fork).catch((e: unknown) => e)) as Error & { cause?: Error };
      return String(error?.cause?.message ?? error?.message);
    };
    expect(await refusal(other.forkId)).toMatch(/row-level security/);
    expect(await refusal(playbook.repositoryId)).toMatch(/row-level security/);
    // Its own fork is accepted.
    await insert(forkId);
    await deleteMyReview(h.db, org.editor, { repositoryId: playbook.repositoryId });
  });

  it('the writer chooses whether names are shown; an unnamed review stores none', async () => {
    const { org } = await companyUsingIt('Quiet Quarry Ltd');
    await h.owner.query(
      `insert into organization_settings (org_id, industry_code) values ($1, 'manufacturing')
       on conflict (org_id) do update set industry_code = excluded.industry_code`,
      [org.id],
    );
    const saved = await review(org, 2, false, 'Did not suit us.');
    expect(saved.writer).toEqual({
      label: 'A company in manufacturing',
      named: false,
      industry: 'manufacturing',
    });
    const stored = await h.owner.query(
      'select company_name, writer_name, show_names from playbook_reviews where id = $1',
      [saved.id],
    );
    expect(stored.rows[0]).toEqual({ company_name: null, writer_name: null, show_names: false });
    // The publisher sees the label only.
    const seen = (
      await listPlaybookReviews(h.db, h.org.owner, { repositoryId: playbook.repositoryId })
    ).find((r) => r.id === saved.id)!;
    expect(seen.writer).not.toHaveProperty('companyName');
    expect(JSON.stringify(seen)).not.toContain('Quiet Quarry');
    await deleteMyReview(h.db, org.editor, { repositoryId: playbook.repositoryId });
  });

  it('the publisher replies once under a review and the company is told; nobody else may reply', async () => {
    const { org } = await companyUsingIt();
    const before = await h.notifications({ orgId: h.org.id });
    const saved = await review(org, 5, true, 'Paid for itself in a month.');
    // The publisher's owners and admins hear about the review.
    const told = (await h.notifications({ orgId: h.org.id })).filter(
      (n) => !before.some((b) => b.id === n.id) && n.event === 'review.posted',
    );
    expect(told.map((n) => n.user_id).sort()).toEqual([h.org.owner.id, h.org.admin.id].sort());
    expect(told[0]!.title).toMatch(/reviewed Debtor collection playbook: 5 stars$/);

    const replied = await replyToReview(h.db, h.org.editor, {
      repositoryId: playbook.repositoryId,
      reviewId: saved.id,
      text: 'Thank you. Version 1.1 adds seasonal sales.',
    });
    expect(replied.reply?.text).toBe('Thank you. Version 1.1 adds seasonal sales.');
    const again = await replyToReview(h.db, h.org.editor, {
      repositoryId: playbook.repositoryId,
      reviewId: saved.id,
      text: 'Thank you.',
    });
    expect(again.reply?.text).toBe('Thank you.');
    const toWriter = (await h.notifications({ orgId: org.id, userId: org.editor.id })).filter(
      (n) => n.event === 'review.replied',
    );
    expect(toWriter.length).toBeGreaterThanOrEqual(1);

    // The reviewing company, another company and a viewer of the publisher may not reply.
    for (const actor of [org.owner, h.third.owner, h.org.viewer])
      await expectPlaybookError(
        replyToReview(h.db, actor, {
          repositoryId: playbook.repositoryId,
          reviewId: saved.id,
          text: 'Not mine to say.',
        }),
        'FORBIDDEN',
      );
    await deleteReviewReply(h.db, h.org.editor, {
      repositoryId: playbook.repositoryId,
      reviewId: saved.id,
    });
    expect(
      (await listPlaybookReviews(h.db, h.org.owner, { repositoryId: playbook.repositoryId })).find(
        (r) => r.id === saved.id,
      )?.reply,
    ).toBeUndefined();
    await deleteMyReview(h.db, org.editor, { repositoryId: playbook.repositoryId });
  });

  it('operators hide a review: it leaves every list and count except its company’s, which sees why', async () => {
    const { org } = await companyUsingIt('Loud Lettings');
    const saved = await review(org, 1, true, 'Rude words here.');
    const countFor = async () =>
      (await getReviewSummary(h.db, h.third.viewer, { repositoryId: playbook.repositoryId })).count;
    const shown = await countFor();
    // Only operators may.
    await expectPlaybookError(
      hideReview(h.db, h.org.owner, {
        repositoryId: playbook.repositoryId,
        reviewId: saved.id,
        reason: 'Mine',
      }),
      'NOT_FOUND',
    );
    const hidden = await hideReview(h.db, h.operator.owner, {
      repositoryId: playbook.repositoryId,
      reviewId: saved.id,
      reason: 'It uses abusive language.',
    });
    expect(hidden.hidden?.reason).toBe('It uses abusive language.');
    expect(await countFor()).toBe(shown - 1);
    expect(
      (await listPlaybookReviews(h.db, h.org.owner, { repositoryId: playbook.repositoryId })).some(
        (r) => r.id === saved.id,
      ),
    ).toBe(false);
    const own = await getReviewSummary(h.db, org.editor, { repositoryId: playbook.repositoryId });
    expect(own.mine?.hidden?.reason).toBe('It uses abusive language.');
    // Changing it does not show it again.
    await review(org, 2, true, 'Calmer now.');
    expect(await countFor()).toBe(shown - 1);
    const audit = await h.auditRows({ action: 'operator.moderate-reviews' });
    expect(audit.some((a) => a.resource_id === saved.id && a.result === 'allowed')).toBe(true);

    const back = await showReview(h.db, h.operator.owner, {
      repositoryId: playbook.repositoryId,
      reviewId: saved.id,
    });
    expect(back.hidden).toBeUndefined();
    expect(await countFor()).toBe(shown);
    await deleteMyReview(h.db, org.editor, { repositoryId: playbook.repositoryId });
  });

  it('an AI agent never writes a review, whatever its ceiling', async () => {
    const { org } = await companyUsingIt();
    const agentId = await h.createAgent(org.id, org.owner.id, 'owner');
    await expectPlaybookError(
      saveMyReview(
        h.db,
        { kind: 'agent', id: agentId, orgId: org.id, onBehalfOf: org.owner.id },
        { repositoryId: playbook.repositoryId, rating: 5, showNames: true },
      ),
      'AGENT_NOT_ALLOWED',
    );
  });

  it('a company’s own playbook, a fork and a private playbook cannot be reviewed', async () => {
    const own = await expectPlaybookError(
      saveMyReview(h.db, h.org.editor, {
        repositoryId: playbook.repositoryId,
        rating: 5,
        showNames: true,
      }),
      'VALIDATION_FAILED',
    );
    expect(own.message + JSON.stringify(own.details)).toMatch(/your own playbook/);
    expect(
      await getReviewSummary(h.db, h.org.owner, { repositoryId: playbook.repositoryId }),
    ).toMatchObject({ mayReview: false, whyNot: 'own-playbook' });

    const { org, forkId } = await companyUsingIt();
    expect(await getReviewSummary(h.db, org.editor, { repositoryId: forkId })).toMatchObject({
      reviewable: false,
      whyNot: 'not-a-playbook',
    });

    const secret = await h.newRepository(h.org.owner, { name: 'Private playbook' });
    await expectPlaybookError(
      listPlaybookReviews(h.db, org.viewer, { repositoryId: secret.id }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      saveMyReview(h.db, org.editor, { repositoryId: secret.id, rating: 5, showNames: true }),
      'NOT_FOUND',
    );
  });

  it('the Library shows each playbook’s rating and can put the highest rated first', async () => {
    const low = await publishPlaybook(h);
    const a = await companyUsingIt();
    const b = await companyUsingIt();
    await review(a.org, 5);
    await review(b.org, 4);
    const lowFork = await forkRepository(h.db, a.org.editor, {
      repositoryId: low.repositoryId,
      releaseId: low.releaseId,
      acceptLicence: true,
    });
    expect(lowFork.id).toBeTruthy();
    await saveMyReview(h.db, a.org.editor, {
      repositoryId: low.repositoryId,
      rating: 2,
      showNames: true,
    });

    const page = await searchLibrary(h.db, h.bystander.viewer, { sort: 'rating', limit: 200 });
    const ids = page.items.map((i) => i.repository.id);
    expect(ids.indexOf(playbook.repositoryId)).toBeLessThan(ids.indexOf(low.repositoryId));
    expect(page.items.find((i) => i.repository.id === playbook.repositoryId)?.rating).toEqual({
      average: 4.5,
      count: 2,
    });
    expect(page.items.find((i) => i.repository.id === low.repositoryId)?.rating).toEqual({
      average: 2,
      count: 1,
    });
    // Unreviewed playbooks come last.
    const unrated = page.items.findIndex((i) => !i.rating);
    if (unrated >= 0) expect(page.items.slice(unrated).every((i) => !i.rating)).toBe(true);
    await deleteMyReview(h.db, a.org.editor, { repositoryId: playbook.repositoryId });
    await deleteMyReview(h.db, b.org.editor, { repositoryId: playbook.repositoryId });
    await deleteMyReview(h.db, a.org.editor, { repositoryId: low.repositoryId });
  });
});
