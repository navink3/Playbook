/**
 * The other notification rules. Change requests reach their reviewers and authors; the inbox,
 * settings and watching are each person's own; a delivery that cannot send its email is audited and
 * keeps the inbox item; notify() delivers any API event to its audience.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptChangeRequest,
  closeChangeRequest,
  configureEmail,
  countUnreadNotifications,
  createChangeRequest,
  createRelease,
  createReview,
  emailSettings,
  getNotificationPreferences,
  getWatchStatus,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notify,
  setVisibility,
  unwatchRepository,
  updateNotificationPreferences,
  watchRepository,
  NOTIFIABLE_EVENTS,
  NOTIFICATION_EVENT_LABELS,
} from '../src/index.js';
import { findBannedTerms } from '@playbook/contracts';
import { principle } from './change-requests-fixtures.js';
import { expectPlaybookError } from './fixtures.js';
import { createNotificationHarness, type NotificationHarness } from './notifications-fixtures.js';

let h: NotificationHarness;

beforeAll(async () => {
  h = await createNotificationHarness();
});

afterAll(async () => {
  await h?.close();
});

async function newRows(before: { id: string }[]) {
  return (await h.notifications()).filter((r) => !before.some((b) => b.id === r.id));
}

describe('notification rules', () => {
  it("a change request asks its organisation's reviewers and watchers, never its author; accepting and closing tell the author", async () => {
    const { repository } = await h.source([principle('Price on value')], { requiredApprovals: 1 });
    const repositoryId = repository.id;
    await watchRepository(h.db, h.org.viewer, { repositoryId });
    // An outsider watching the public repository hears nothing of its internal change requests.
    await watchRepository(h.db, h.outside.viewer, { repositoryId });
    let before = await h.notifications();

    const draft = await h.draft(h.org.approver, repositoryId, [principle('Price on outcomes')]);
    const request = await createChangeRequest(h.db, h.org.approver, {
      repositoryId,
      draftId: draft.draftId,
      title: 'Outcome pricing',
    });
    const opened = await newRows(before);
    expect(opened.map((r) => r.user_id).sort()).toEqual(
      [h.org.owner.id, h.org.admin.id, h.org.viewer.id].sort(),
    );
    for (const row of opened)
      expect(row).toMatchObject({
        org_id: h.org.id,
        event: 'change-request.opened',
        title: `Change request #${request.number}: Outcome pricing`,
        subject_id: request.id,
      });
    const [inbox] = (await listNotifications(h.db, h.org.owner, {})).items;
    expect(inbox!.link).toBe(`/repositories/${repositoryId}/changes/${request.number}`);

    before = await h.notifications();
    await createReview(h.db, h.org.owner, {
      repositoryId,
      number: request.number,
      decision: 'approve',
    });
    await acceptChangeRequest(h.db, h.org.admin, { repositoryId, number: request.number });
    expect((await newRows(before)).map((r) => [r.user_id, r.event, r.title])).toEqual([
      [h.org.approver.id, 'change-request.merged', `Change request #${request.number} accepted`],
    ]);

    // Closing: the author hears, but not when they close it themselves.
    const second = await h.draft(h.org.editor, repositoryId, [principle('Price on risk')]);
    const other = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: second.draftId,
      title: 'Risk pricing',
    });
    before = await h.notifications();
    await closeChangeRequest(h.db, h.org.owner, { repositoryId, number: other.number });
    expect((await newRows(before)).map((r) => [r.user_id, r.event])).toEqual([
      [h.org.editor.id, 'change-request.closed'],
    ]);
    const third = await h.draft(h.org.editor, repositoryId, [principle('Price on volume')]);
    const own = await createChangeRequest(h.db, h.org.editor, {
      repositoryId,
      draftId: third.draftId,
      title: 'Volume pricing',
    });
    before = await h.notifications();
    await closeChangeRequest(h.db, h.org.editor, { repositoryId, number: own.number });
    expect(await newRows(before)).toEqual([]);
    expect(
      (await h.notifications({ orgId: h.outside.id })).some((r) =>
        r.event.startsWith('change-request.'),
      ),
    ).toBe(false);
  });

  it("the inbox, its read marks and settings are the person's own, in the organisation they act in", async () => {
    const { repository, releaseId } = await h.source([principle('Cash first')]);
    const forkId = await h.forkInto(h.third.editor, repository, releaseId);
    for (const version of ['1.1', '1.2', '1.3'])
      await createRelease(h.db, h.org.approver, { repositoryId: repository.id, version });

    const person = h.third.admin;
    const first = await listNotifications(h.db, person, { limit: 2 });
    expect(first.items.map((n) => n.title)).toEqual([
      `Update available: ${repository.name} 1.3`,
      `Update available: ${repository.name} 1.2`,
    ]);
    expect(first.nextCursor).toBeDefined();
    const rest = await listNotifications(h.db, person, { limit: 2, cursor: first.nextCursor! });
    expect(rest.items.map((n) => n.title)).toEqual([`Update available: ${repository.name} 1.1`]);
    expect(rest.nextCursor).toBeUndefined();
    expect(first.unread).toBe(3);
    await expectPlaybookError(
      listNotifications(h.db, person, { cursor: 'not-a-cursor' }),
      'VALIDATION_FAILED',
    );

    // Someone else's notification is not found; one's own is marked read once.
    const mine = first.items[0]!;
    await expectPlaybookError(
      markNotificationRead(h.db, h.third.owner, { notificationId: mine.id }),
      'NOT_FOUND',
    );
    const read = await markNotificationRead(h.db, person, { notificationId: mine.id });
    expect(read.readAt).toBeDefined();
    expect((await countUnreadNotifications(h.db, person, {})).unread).toBe(2);
    expect((await listNotifications(h.db, person, { unread: true })).items).toHaveLength(2);
    expect(await markAllNotificationsRead(h.db, person, {})).toEqual({ marked: 2 });
    expect((await countUnreadNotifications(h.db, person, {})).unread).toBe(0);
    expect((await countUnreadNotifications(h.db, h.third.owner, {})).unread).toBe(3);

    // The same person acting in another organisation sees only that organisation's inbox.
    await h.addMember(h.bystander.id, person.id, 'viewer');
    const elsewhere = { ...person, orgId: h.bystander.id };
    expect((await listNotifications(h.db, elsewhere, {})).items).toEqual([]);
    await expectPlaybookError(
      markNotificationRead(h.db, elsewhere, { notificationId: mine.id }),
      'NOT_FOUND',
    );

    // Settings: defaults first, then the person's choices; unknown events are refused.
    const defaults = await getNotificationPreferences(h.db, h.third.viewer, {});
    expect(defaults.preferences).toHaveLength(NOTIFIABLE_EVENTS.length * 2);
    expect(defaults.preferences).toContainEqual({
      event: 'fork.update-available',
      channel: 'email',
      enabled: true,
    });
    expect(defaults.preferences).toContainEqual({
      event: 'change-request.closed',
      channel: 'email',
      enabled: false,
    });
    const changed = await updateNotificationPreferences(h.db, h.third.viewer, {
      preferences: [{ event: 'change-request.closed', channel: 'email', enabled: true }],
    });
    expect(changed.preferences).toContainEqual({
      event: 'change-request.closed',
      channel: 'email',
      enabled: true,
    });
    expect((await getNotificationPreferences(h.db, h.third.owner, {})).preferences).toContainEqual({
      event: 'change-request.closed',
      channel: 'email',
      enabled: false,
    });
    await expectPlaybookError(
      updateNotificationPreferences(h.db, h.third.viewer, {
        preferences: [{ event: 'dataset.updated', channel: 'email', enabled: true }],
      }),
      'VALIDATION_FAILED',
    );

    // AI agents do not manage anyone's notifications.
    const agent = await h.agentFor(h.third.editor);
    await expectPlaybookError(listNotifications(h.db, agent, {}), 'AGENT_NOT_ALLOWED');
    expect(forkId).toBeDefined();
  });

  it('watching is for repositories the person can see, and can be stopped', async () => {
    const { repository } = await h.source([principle('Margin first')]);
    const status = () => getWatchStatus(h.db, h.bystander.viewer, { repositoryId: repository.id });
    expect(await status()).toEqual({ repositoryId: repository.id, watching: false });
    await watchRepository(h.db, h.bystander.viewer, { repositoryId: repository.id });
    await watchRepository(h.db, h.bystander.viewer, { repositoryId: repository.id });
    expect(await status()).toEqual({ repositoryId: repository.id, watching: true });
    await unwatchRepository(h.db, h.bystander.viewer, { repositoryId: repository.id });
    expect(await status()).toEqual({ repositoryId: repository.id, watching: false });

    const secret = await h.newRepository(h.org.owner, { name: 'Private margins' });
    await expectPlaybookError(
      watchRepository(h.db, h.bystander.viewer, { repositoryId: secret.id }),
      'NOT_FOUND',
    );
    const agent = await h.agentFor(h.org.editor);
    await expectPlaybookError(
      watchRepository(h.db, agent, { repositoryId: secret.id }),
      'AGENT_NOT_ALLOWED',
    );
  });

  it('a reader elsewhere who watches without forking hears of each release while they can see it', async () => {
    const { repository } = await h.source([principle('Watched from afar')]);
    await watchRepository(h.db, h.bystander.viewer, { repositoryId: repository.id });
    let before = await h.notifications();

    const release = await createRelease(h.db, h.org.approver, {
      repositoryId: repository.id,
      version: '1.1',
    });
    const rows = await newRows(before);
    // The watcher, and nobody else in their organisation (they neither watch nor fork).
    expect(
      rows
        .filter((r) => r.org_id === h.bystander.id)
        .map((r) => [r.user_id, r.event, r.subject_id]),
    ).toEqual([[h.bystander.viewer.id, 'release.published', release.id]]);
    const inbox = await listNotifications(h.db, h.bystander.viewer, {});
    expect(inbox.items[0]).toMatchObject({
      event: 'release.published',
      title: `${repository.name} 1.1 published`,
      link: `/repositories/${repository.id}/releases`,
    });
    // Only the fields an outsider may see travel, and they say nothing the release does not.
    const stored = rows.find((r) => r.org_id === h.bystander.id)!;
    expect(Object.keys(stored.payload).sort()).toEqual(
      ['releaseId', 'repositoryId', 'repositoryName', 'version'].sort(),
    );

    // Once the repository is private, the watcher can no longer see it and is told nothing.
    await setVisibility(h.db, h.org.owner, { repositoryId: repository.id, visibility: 'private' });
    before = await h.notifications();
    await createRelease(h.db, h.org.approver, { repositoryId: repository.id, version: '1.2' });
    expect((await newRows(before)).filter((r) => r.org_id === h.bystander.id)).toEqual([]);
  });

  it('a delivery whose email cannot be sent is audited and keeps the inbox item', async () => {
    const { repository, releaseId } = await h.source([principle('Stock turns')]);
    const forkId = await h.forkInto(h.bystander.editor, repository, releaseId);
    const settings = emailSettings();
    configureEmail({ ...settings, port: 1 });
    const release = await createRelease(h.db, h.org.approver, {
      repositoryId: repository.id,
      version: '1.1',
    }).finally(() => configureEmail(settings));
    expect(release.version).toBe('1.1');
    const rows = (await h.notifications({ orgId: h.bystander.id })).filter(
      (r) => r.subject_id === forkId,
    );
    expect(rows.map((r) => r.user_id).sort()).toEqual(
      [
        h.bystander.owner.id,
        h.bystander.admin.id,
        h.bystander.approver.id,
        h.bystander.editor.id,
      ].sort(),
    );
    for (const row of rows) expect(row.emailed_at).toBeNull();
    const failures = (await h.auditRows({ action: 'notification.deliver' })).filter(
      (r) => r.result === 'failed' && r.resource_id === forkId,
    );
    expect(failures).toHaveLength(4);
    expect(failures[0]!).toMatchObject({
      org_id: h.org.id,
      actor_id: h.org.approver.id,
      details: { channel: 'email', event: 'fork.update-available', targetOrgId: h.bystander.id },
    });
  });

  it('notify() delivers any event to its API audience', async () => {
    const before = await h.notifications();
    const event = await notify(h.db, h.third.owner, {
      name: 'ai.limit-near',
      subject: { kind: 'organisation', id: h.third.id },
      payload: { percent: 80 },
    });
    const rows = await newRows(before);
    // Owners and admins, but not the person whose action caused it.
    expect(rows.map((r) => r.user_id)).toEqual([h.third.admin.id]);
    expect(rows[0]).toMatchObject({
      event: 'ai.limit-near',
      title: "AI use is at 80% of this month's limit",
      subject_id: h.third.id,
    });
    expect(event.orgId).toBe(h.third.id);
    // An event with no audience reaches nobody.
    await notify(h.db, h.third.owner, {
      name: 'dataset.updated',
      subject: { kind: 'dataset', id: h.third.id },
      payload: { datasetName: 'Sales' },
    });
    expect(await newRows(before)).toHaveLength(1);
  });

  it('every event a person can receive has settings words with no banned terms', () => {
    for (const name of NOTIFIABLE_EVENTS) {
      const { label, description } = NOTIFICATION_EVENT_LABELS[name];
      expect(findBannedTerms(`${label} ${description}`), name).toEqual([]);
    }
  });
});
