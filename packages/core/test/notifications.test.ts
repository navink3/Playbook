/**
 * WP-20 acceptance tests: notifications. Everything runs through the core services as hub_app;
 * the notification rows are then read as the owner, so the tests see exactly what was stored in
 * each organisation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SCREENS } from '@hub/contracts';
import {
  OUTSIDE_FIELDS,
  acceptChangeRequest,
  createContribution,
  createRelease,
  createReview,
  getRepository,
  listNotifications,
  setVisibility,
  publishDraft,
  updateNotificationPreferences,
  watchRepository,
} from '../src/index.js';
import { principle } from './change-requests-fixtures.js';
import { emailTo } from './identity-fixtures.js';
import {
  TEST_APP_URL,
  createNotificationHarness,
  emailCount,
  people,
  type NotificationHarness,
  type NotificationRow,
} from './notifications-fixtures.js';

let h: NotificationHarness;

beforeAll(async () => {
  h = await createNotificationHarness();
});

afterAll(async () => {
  await h?.close();
});

/** A public playbook of the expert organisation with release 1.0, open to contributions. */
async function source() {
  return h.source([principle('Price on value')], { reviewRequired: false });
}

function summary(rows: NotificationRow[]) {
  return rows.map((r) => `${r.org_id}:${r.user_id}:${r.event}:${r.subject_id}`).sort();
}

describe('notifications', () => {
  it("1. A release notifies the right members of every fork's organisation and no one else", async () => {
    const { repository, releaseId } = await source();
    const forkA = await h.forkInto(h.outside.editor, repository, releaseId);
    const forkB = await h.forkInto(h.third.owner, repository, releaseId);
    // Watchers: someone in the source's own organisation, and a viewer of the outside company
    // who watches its fork.
    await watchRepository(h.db, h.org.viewer, { repositoryId: repository.id });
    await watchRepository(h.db, h.outside.viewer, { repositoryId: forkA });
    const before = await h.notifications();

    const release = await createRelease(h.db, h.org.approver, {
      repositoryId: repository.id,
      version: '1.1',
      notes: 'Sharper pricing rules',
    });

    const after = (await h.notifications()).filter((r) => !before.some((b) => b.id === r.id));
    const maintainers = (o: typeof h.outside) => [o.owner, o.admin, o.approver, o.editor];
    const expected = [
      // Everyone in each forking company who may take updates, about their own fork.
      ...maintainers(h.outside).map(
        (p) => `${h.outside.id}:${p.id}:fork.update-available:${forkA}`,
      ),
      ...maintainers(h.third).map((p) => `${h.third.id}:${p.id}:fork.update-available:${forkB}`),
      // A viewer cannot take updates, but watches the fork.
      `${h.outside.id}:${h.outside.viewer.id}:fork.update-available:${forkA}`,
      // The source's watcher hears about the release itself.
      `${h.org.id}:${h.org.viewer.id}:release.published:${release.id}`,
    ].sort();
    expect(summary(after)).toEqual(expected);

    // No one else: not the third company's viewer, not the publisher's other members, not the
    // company with nothing to do with it.
    const told = new Set(after.map((r) => r.user_id));
    for (const p of [
      h.third.viewer,
      ...people(h.org).filter((p) => p.id !== h.org.viewer.id),
      ...people(h.bystander),
      ...people(h.operator),
    ])
      expect(told.has(p.id), p.id).toBe(false);

    // What each sees in their inbox.
    const inbox = await listNotifications(h.db, h.outside.owner, {});
    expect(inbox.items[0]).toMatchObject({
      event: 'fork.update-available',
      title: `Update available: ${repository.name} 1.1`,
      subject: { kind: 'repository', id: forkA },
      link: `/repositories/${forkA}/updates`,
    });
    expect(inbox.unread).toBeGreaterThanOrEqual(1);
    const watcher = await listNotifications(h.db, h.org.viewer, {});
    expect(watcher.items[0]).toMatchObject({
      event: 'release.published',
      title: `${repository.name} 1.1 published`,
      link: `/repositories/${repository.id}/releases`,
    });
  });

  it("2. A notification never contains another organisation's data", async () => {
    const { repository, releaseId } = await source();
    const forkId = await h.forkInto(h.outside.editor, repository, releaseId);
    const change = await h.draft(h.outside.editor, forkId, [principle('Review prices quarterly')]);
    await acceptDraft(forkId, change.draftId);

    // The outside company offers its change back; the expert organisation accepts it, which
    // notifies the contributing author in the outside company.
    const contribution = await createContribution(h.db, h.outside.editor, {
      repositoryId: forkId,
      entryIds: change.entryIds,
      title: 'Quarterly price reviews',
    });
    const ref = { repositoryId: repository.id, number: contribution.number };
    await createReview(h.db, h.org.approver, { ...ref, decision: 'approve' });
    await acceptChangeRequest(h.db, h.org.owner, ref);
    // A release the outside company may see, and a private one it may not.
    await createRelease(h.db, h.org.approver, { repositoryId: repository.id, version: '1.1' });
    const secret = await h.newRepository(h.org.owner, { name: 'Our secret margins' });
    await h.write(h.org.owner, secret.id, [principle('Secret margin rule')]);
    await watchRepository(h.db, h.org.editor, { repositoryId: secret.id });
    await createRelease(h.db, h.org.approver, { repositoryId: secret.id, version: '1.0' });

    const outsideRows = await h.notifications({ orgId: h.outside.id });
    const accepted = outsideRows.find(
      (r) => r.event === 'change-request.merged' && r.subject_id === contribution.id,
    );
    expect(accepted).toMatchObject({
      user_id: h.outside.editor.id,
      title: `Change request #${contribution.number} accepted`,
    });
    // Only the fields listed for people outside the expert organisation travel.
    for (const row of outsideRows.filter((r) => r.event.startsWith('change-request.')))
      for (const key of Object.keys(row.payload))
        expect(OUTSIDE_FIELDS['change-request.merged']).toContain(key);
    // It was written through the audited cross-organisation route.
    expect(
      (await h.auditRows({ action: 'cross-org.notification.deliver' })).some(
        (r) => r.org_id === h.org.id && r.resource_id === contribution.id,
      ),
    ).toBe(true);

    // Nothing stored for the outside company names anything private to the expert organisation:
    // its organisation id, its people, its private repository and release, or its words.
    const secretRelease = (
      await h.owner.query<{ id: string }>(`select id from releases where repository_id = $1`, [
        secret.id,
      ])
    ).rows[0]!.id;
    const forbidden = [
      h.org.id,
      ...people(h.org).map((p) => p.id),
      secret.id,
      secretRelease,
      'Our secret margins',
      'Secret margin rule',
    ];
    const stored = JSON.stringify(outsideRows);
    for (const value of forbidden) expect(stored).not.toContain(value);
    expect(outsideRows.some((r) => r.event === 'fork.update-available')).toBe(true);

    // And nothing in any other company names the expert organisation's private repository.
    const elsewhere = JSON.stringify(
      (await h.notifications()).filter((r) => r.org_id !== h.org.id),
    );
    expect(elsewhere).not.toContain(secret.id);
    expect(elsewhere).not.toContain('Our secret margins');

    // Once the source is no longer visible to the fork, its releases are not announced there.
    await setVisibility(h.db, h.org.owner, { repositoryId: repository.id, visibility: 'private' });
    const count = (await h.notifications({ orgId: h.outside.id })).length;
    await createRelease(h.db, h.org.approver, { repositoryId: repository.id, version: '1.2' });
    expect((await h.notifications({ orgId: h.outside.id })).length).toBe(count);
  });

  it('3. Preferences are respected', async () => {
    const { repository, releaseId } = await source();
    const forkId = await h.forkInto(h.outside.editor, repository, releaseId);
    const o = h.outside;
    // The admin wants no inbox item, the approver no email; the viewer watches the source and
    // asks for emails about its releases; the editor keeps the defaults.
    await updateNotificationPreferences(h.db, o.admin, {
      preferences: [{ event: 'fork.update-available', channel: 'in-app', enabled: false }],
    });
    await updateNotificationPreferences(h.db, o.approver, {
      preferences: [{ event: 'fork.update-available', channel: 'email', enabled: false }],
    });
    await watchRepository(h.db, o.viewer, { repositoryId: repository.id });
    await updateNotificationPreferences(h.db, o.viewer, {
      preferences: [{ event: 'release.published', channel: 'email', enabled: true }],
    });
    // A setting in one organisation does not carry into another.
    await updateNotificationPreferences(h.db, h.third.editor, {
      preferences: [{ event: 'fork.update-available', channel: 'in-app', enabled: false }],
    });
    const thirdFork = await h.forkInto(h.third.owner, repository, releaseId);
    const approverEmails = await emailCount(h.emailOf(o.approver));

    await createRelease(h.db, h.org.approver, { repositoryId: repository.id, version: '1.1' });

    const rows = (await h.notifications({ orgId: o.id })).filter(
      (r) => r.subject_id === forkId || r.payload.repositoryId === repository.id,
    );
    const byUser = (id: string) => rows.filter((r) => r.user_id === id);
    expect(byUser(o.admin.id)).toEqual([]);
    expect(byUser(o.approver.id)).toHaveLength(1);
    expect(byUser(o.editor.id)).toHaveLength(1);
    expect(byUser(o.viewer.id).map((r) => r.event)).toEqual(['release.published']);

    // Emails: the editor (default on) and the viewer (asked for); the approver turned them off,
    // and the admin still gets the email, having turned off only the inbox.
    await emailTo(h.emailOf(o.editor));
    const viewerEmail = await emailTo(h.emailOf(o.viewer));
    expect(viewerEmail.subject).toBe(`${repository.name} 1.1 published`);
    await emailTo(h.emailOf(o.admin));
    expect(await emailCount(h.emailOf(o.approver))).toBe(approverEmails);
    expect(byUser(o.approver.id)[0]!.emailed_at).toBeNull();
    expect(byUser(o.editor.id)[0]!.emailed_at).not.toBeNull();

    // In the third company the editor's choice applies; the others there get theirs.
    const third = (await h.notifications({ orgId: h.third.id })).filter(
      (r) => r.subject_id === thirdFork,
    );
    expect(third.map((r) => r.user_id).sort()).toEqual(
      [h.third.owner.id, h.third.admin.id, h.third.approver.id].sort(),
    );
    // A watcher in the source's organisation keeps the default: inbox only.
    await watchRepository(h.db, h.org.admin, { repositoryId: repository.id });
    await createRelease(h.db, h.org.approver, { repositoryId: repository.id, version: '1.2' });
    const own = await h.notifications({ orgId: h.org.id, userId: h.org.admin.id });
    expect(own.map((r) => [r.event, r.emailed_at])).toEqual([['release.published', null]]);
  });

  it('4. Email arrives in Mailpit with a working link', async () => {
    const { repository, releaseId } = await source();
    const forkId = await h.forkInto(h.outside.editor, repository, releaseId);
    await createRelease(h.db, h.org.approver, { repositoryId: repository.id, version: '2.0' });

    const email = await emailTo(h.emailOf(h.outside.owner));
    expect(email.subject).toBe(`Update available: ${repository.name} 2.0`);
    const link = `${TEST_APP_URL}/repositories/${forkId}/updates`;
    expect(email.text).toContain(link);
    expect(email.html).toContain(`href="${link}"`);
    expect(email.text).toContain(`${TEST_APP_URL}/inbox`);

    // The link opens a C10 screen, about something the recipient can open.
    const path = new URL(link).pathname;
    const screen = SCREENS.find((s) =>
      new RegExp(`^${s.path.replace(/\[[^\]]+\]/g, '[^/]+')}$`).test(path),
    );
    expect(screen?.id).toBe('updates');
    await expect(
      getRepository(h.db, h.outside.owner, { repositoryId: forkId }),
    ).resolves.toMatchObject({
      id: forkId,
    });
    // The notification records that it was emailed.
    const [row] = (await h.notifications({ userId: h.outside.owner.id })).filter(
      (r) => r.subject_id === forkId,
    );
    expect(row!.emailed_at).not.toBeNull();
  });
});

/** Applies a fork's saved draft to its main version. */
async function acceptDraft(forkId: string, draftId: string) {
  await publishDraft(h.db, h.outside.editor, { repositoryId: forkId, draftId });
}
