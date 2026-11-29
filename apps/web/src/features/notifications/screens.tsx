/**
 * The inbox (/inbox) and the Watch button of the repository frame, as server components. Every read
 * goes through @playbook/core with the request's actor: a person sees only their own notifications and
 * settings, in the organisation they are working in.
 */
import Link from 'next/link';
import { Bell } from 'lucide-react';
import {
  NOTIFIABLE_EVENTS,
  NOTIFICATION_EVENT_LABELS,
  appDatabase,
  getNotificationPreferences,
  getWatchStatus,
  listNotifications,
  type Notification,
} from '@playbook/core';
import { PlaybookError, type Actor } from '@playbook/contracts';
import {
  Badge,
  ButtonLink,
  EmptyState,
  PageHeader,
  Panel,
  Section,
  formatDateTime,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import {
  MarkAllReadForm,
  MarkReadForm,
  PreferencesForm,
  WatchForm,
  type PreferenceRow,
} from './forms';

/** A list position from the address; anything else starts at the newest. */
function cursorFrom(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,400}$/.test(value) ? value : undefined;
}

function NotificationItem({ notification }: { notification: Notification }) {
  const unread = !notification.readAt;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 border-b border-line py-3 last:border-b-0">
      <div className="min-w-0 space-y-0.5">
        <p className="flex flex-wrap items-center gap-2">
          {unread ? <Badge tone="accent">New</Badge> : null}
          <Link
            href={notification.link}
            className={`text-base hover:underline ${unread ? 'font-semibold text-ink' : 'text-ink-muted'}`}
          >
            <span data-user-content>{notification.title}</span>
          </Link>
        </p>
        <p className="text-sm text-ink-muted">
          {NOTIFICATION_EVENT_LABELS[notification.event].label} ·{' '}
          <time dateTime={notification.createdAt}>{formatDateTime(notification.createdAt)}</time>
        </p>
      </div>
      {unread ? <MarkReadForm id={notification.id} title={notification.title} /> : null}
    </li>
  );
}

/** The inbox: what needs the person's attention, newest first, and their notification settings. */
export async function InboxScreen({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const { actor } = await requireOrganisation('/inbox');
  const db = appDatabase();
  const cursor = cursorFrom(searchParams.after);
  const page = await listNotifications(db, actor, { limit: 30, ...(cursor ? { cursor } : {}) });
  const { preferences } = await getNotificationPreferences(db, actor, {});
  const enabled = new Map(preferences.map((p) => [`${p.channel}:${p.event}`, p.enabled]));
  const rows: PreferenceRow[] = NOTIFIABLE_EVENTS.map((event) => ({
    event,
    label: NOTIFICATION_EVENT_LABELS[event].label,
    description: NOTIFICATION_EVENT_LABELS[event].description,
    inApp: enabled.get(`in-app:${event}`) ?? true,
    email: enabled.get(`email:${event}`) ?? false,
  }));

  return (
    <>
      <PageHeader
        title="Inbox"
        description="What needs your attention in this organisation: updates from source, reviews to give and decisions on your change requests."
      />
      <div className="space-y-8">
        <Section
          title="Notifications"
          description={
            page.unread === 0
              ? 'Nothing unread.'
              : page.unread === 1
                ? '1 unread notification.'
                : `${page.unread} unread notifications.`
          }
          {...(page.unread > 0 ? { actions: <MarkAllReadForm /> } : {})}
        >
          {page.items.length === 0 ? (
            <EmptyState
              icon={<Bell />}
              title={cursor ? 'No older notifications' : 'Nothing needs your attention'}
              explanation="When a source you forked publishes an update, or someone asks for your review, it appears here."
            />
          ) : (
            <Panel className="py-1">
              <ul aria-label="Notifications">
                {page.items.map((n) => (
                  <NotificationItem key={n.id} notification={n} />
                ))}
              </ul>
            </Panel>
          )}
          {cursor || page.nextCursor ? (
            <div className="flex gap-2">
              {cursor ? (
                <ButtonLink href="/inbox" size="sm">
                  Back to the newest
                </ButtonLink>
              ) : null}
              {page.nextCursor ? (
                <ButtonLink href={`/inbox?after=${page.nextCursor}`} size="sm">
                  Show older notifications
                </ButtonLink>
              ) : null}
            </div>
          ) : null}
        </Section>
        <Section
          title="Notification settings"
          description="Choose what you hear about in this organisation, in your inbox and by email."
        >
          <Panel>
            <PreferencesForm rows={rows} />
          </Panel>
        </Section>
      </div>
    </>
  );
}

/**
 * The Watch button for the repository frame: anyone who can see a repository may watch it and
 * hear about its releases. Shown only when the watch status can be read.
 */
export async function WatchButton({ actor, repositoryId }: { actor: Actor; repositoryId: string }) {
  try {
    const status = await getWatchStatus(appDatabase(), actor, { repositoryId });
    return <WatchForm repositoryId={repositoryId} watching={status.watching} />;
  } catch (error) {
    if (error instanceof PlaybookError) return null;
    throw error;
  }
}
