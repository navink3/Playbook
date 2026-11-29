/**
 * The inbox, notification settings and watching (Notifications operations). A person only ever
 * reads and changes their own notifications and settings, in the organisation they are acting in
 * (notification.manage-own); row-level security enforces the same underneath.
 */
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  validationError,
  type Actor,
  type EventName,
  type PlaybookEvent,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { AccessResource } from '../access/index.js';
import { loadRepository, personOf, type RepositoryResource } from '../repositories/load.js';
import { defineService } from '../service/index.js';
import { NOTIFIABLE_EVENTS, linkFor } from './catalogue.js';
import { defaultEnabled, type NotificationChannel } from './deliver.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const CHANNELS = ['in-app', 'email'] as const;

/** Notification: one line in a person's inbox. */
export interface Notification {
  id: string;
  event: EventName;
  title: string;
  subject: PlaybookEvent['subject'];
  /** The screen it opens, as a path in the web app. */
  link: string;
  readAt?: string;
  createdAt: string;
}

export interface NotificationPage {
  items: Notification[];
  nextCursor?: string;
  /** How many of the person's notifications in this organisation are unread. */
  unread: number;
}

/** NotificationPreference: whether one event reaches the person on one channel. */
export interface NotificationPreference {
  event: EventName;
  channel: NotificationChannel;
  enabled: boolean;
}

export interface NotificationPreferences {
  preferences: NotificationPreference[];
}

interface InboxResource extends AccessResource {
  kind: 'inbox';
  orgId: string;
  person: string;
}

/** The person's own inbox in the organisation they are acting in. */
function inboxOf(actor: Actor): InboxResource {
  const person = personOf(actor);
  return { kind: 'inbox', id: person, orgId: actor.orgId, ownedBy: person, person };
}

type NotificationRow = typeof schema.notifications.$inferSelect;

function toNotification(row: NotificationRow): Notification {
  const event = row.event as EventName;
  const subject = { kind: row.subjectKind, id: row.subjectId };
  return {
    id: row.id,
    event,
    title: row.title,
    subject,
    link: linkFor(event, subject, (row.payload ?? {}) as PlaybookEvent['payload']),
    ...(row.readAt ? { readAt: row.readAt } : {}),
    createdAt: row.createdAt,
  };
}

function encodeCursor(row: NotificationRow): string {
  return Buffer.from(JSON.stringify([row.createdAt, row.id])).toString('base64url');
}

function decodeCursor(cursor: string): [string, string] {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string' &&
      !Number.isNaN(Date.parse(value[0]))
    )
      return [value[0], value[1]];
  } catch {
    // Reported below.
  }
  throw validationError([
    { field: '/cursor', code: 'invalid', message: 'This list position is not valid.' },
  ]);
}

async function unreadCount(tx: Transaction, inbox: InboxResource): Promise<number> {
  const n = schema.notifications;
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(n)
    .where(and(eq(n.orgId, inbox.orgId), eq(n.userId, inbox.person), isNull(n.readAt)));
  return row?.count ?? 0;
}

// ---------------------------------------------------------------- inbox

export interface ListNotificationsInput {
  unread?: boolean;
  cursor?: string;
  limit?: number;
}

/** The person's inbox in this organisation, newest first (listNotifications). */
export const listNotifications = defineService<
  ListNotificationsInput,
  InboxResource,
  NotificationPage
>({
  action: 'notification.manage-own',
  resourceKind: 'notification',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      unread: { type: 'boolean' },
      cursor: { type: 'string', minLength: 1, maxLength: 400 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: async (_tx, _input, actor) => inboxOf(actor),
  act: async ({ tx, input, resource }) => {
    const n = schema.notifications;
    const limit = input.limit ?? 50;
    const conditions = [eq(n.orgId, resource.orgId), eq(n.userId, resource.person)];
    if (input.unread) conditions.push(isNull(n.readAt));
    if (input.cursor) {
      const [createdAt, id] = decodeCursor(input.cursor);
      conditions.push(sql`(${n.createdAt}, ${n.id}) < (${createdAt}::timestamptz, ${id})`);
    }
    const rows = await tx
      .select()
      .from(n)
      .where(and(...conditions))
      .orderBy(desc(n.createdAt), desc(n.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toNotification),
      ...(rows.length > limit && last ? { nextCursor: encodeCursor(last) } : {}),
      unread: await unreadCount(tx, resource),
    };
  },
  auditDetails: (out) => ({ count: out.items.length }),
});

/** How many unread notifications the person has in this organisation. */
export const countUnreadNotifications = defineService<
  Record<string, never>,
  InboxResource,
  { unread: number }
>({
  action: 'notification.manage-own',
  resourceKind: 'notification',
  input: { type: 'object', additionalProperties: false, properties: {} },
  load: async (_tx, _input, actor) => inboxOf(actor),
  act: async ({ tx, resource }) => ({ unread: await unreadCount(tx, resource) }),
});

interface NotificationResource extends AccessResource {
  kind: 'notification';
  orgId: string;
  row: NotificationRow;
}

/** Marks one of the person's notifications as read (markNotificationRead). */
export const markNotificationRead = defineService<
  { notificationId: string },
  NotificationResource,
  Notification
>({
  action: 'notification.manage-own',
  input: {
    type: 'object',
    required: ['notificationId'],
    additionalProperties: false,
    properties: { notificationId: UUID },
  },
  load: async (tx, input, actor) => {
    const person = personOf(actor);
    const n = schema.notifications;
    // Row-level security already limits this to the person's own notifications.
    const [row] = await tx
      .select()
      .from(n)
      .where(and(eq(n.id, input.notificationId), eq(n.orgId, actor.orgId), eq(n.userId, person)))
      .limit(1);
    return row
      ? { kind: 'notification', id: row.id, orgId: row.orgId, ownedBy: person, row }
      : null;
  },
  act: async ({ tx, resource }) => {
    if (resource.row.readAt) return toNotification(resource.row);
    const n = schema.notifications;
    const [row] = await tx
      .update(n)
      .set({ readAt: new Date().toISOString() })
      .where(eq(n.id, resource.row.id))
      .returning();
    return toNotification(row!);
  },
});

/** Marks every unread notification of the person in this organisation as read. */
export const markAllNotificationsRead = defineService<
  Record<string, never>,
  InboxResource,
  { marked: number }
>({
  action: 'notification.manage-own',
  resourceKind: 'notification',
  input: { type: 'object', additionalProperties: false, properties: {} },
  load: async (_tx, _input, actor) => inboxOf(actor),
  act: async ({ tx, resource }) => {
    const n = schema.notifications;
    const rows = await tx
      .update(n)
      .set({ readAt: new Date().toISOString() })
      .where(and(eq(n.orgId, resource.orgId), eq(n.userId, resource.person), isNull(n.readAt)))
      .returning({ id: n.id });
    return { marked: rows.length };
  },
  auditDetails: (out) => ({ marked: out.marked }),
});

// ---------------------------------------------------------------- settings

async function readPreferences(
  tx: Transaction,
  inbox: InboxResource,
): Promise<NotificationPreferences> {
  const p = schema.notificationPreferences;
  const rows = await tx
    .select({ event: p.event, channel: p.channel, enabled: p.enabled })
    .from(p)
    .where(and(eq(p.orgId, inbox.orgId), eq(p.userId, inbox.person)));
  const chosen = new Map(rows.map((r) => [`${r.event}:${r.channel}`, r.enabled]));
  return {
    preferences: NOTIFIABLE_EVENTS.flatMap((event) =>
      CHANNELS.map((channel) => ({
        event,
        channel,
        enabled: chosen.get(`${event}:${channel}`) ?? defaultEnabled(event, channel),
      })),
    ),
  };
}

/**
 * The person's notification settings in this organisation (getNotificationPreferences): one entry
 * per event they can receive and channel, with the default where they have not chosen. Labels for
 * each event are in NOTIFICATION_EVENT_LABELS.
 */
export const getNotificationPreferences = defineService<
  Record<string, never>,
  InboxResource,
  NotificationPreferences
>({
  action: 'notification.manage-own',
  resourceKind: 'notification',
  input: { type: 'object', additionalProperties: false, properties: {} },
  load: async (_tx, _input, actor) => inboxOf(actor),
  act: ({ tx, resource }) => readPreferences(tx, resource),
});

/**
 * Changes some of the person's notification settings in this organisation (the API contract
 * updateNotificationPreferences). Settings not listed stay as they are. Returns them all.
 */
export const updateNotificationPreferences = defineService<
  NotificationPreferences,
  InboxResource,
  NotificationPreferences
>({
  action: 'notification.manage-own',
  resourceKind: 'notification',
  input: {
    type: 'object',
    required: ['preferences'],
    additionalProperties: false,
    properties: {
      preferences: {
        type: 'array',
        maxItems: 200,
        items: {
          type: 'object',
          required: ['event', 'channel', 'enabled'],
          additionalProperties: false,
          properties: {
            event: { enum: [...NOTIFIABLE_EVENTS] },
            channel: { enum: [...CHANNELS] },
            enabled: { type: 'boolean' },
          },
        },
      },
    },
  },
  load: async (_tx, _input, actor) => inboxOf(actor),
  act: async ({ tx, input, resource }) => {
    const p = schema.notificationPreferences;
    const latest = new Map(input.preferences.map((x) => [`${x.event}:${x.channel}`, x]));
    for (const preference of latest.values())
      await tx
        .insert(p)
        .values({
          userId: resource.person,
          orgId: resource.orgId,
          event: preference.event,
          channel: preference.channel,
          enabled: preference.enabled,
        })
        .onConflictDoUpdate({
          target: [p.userId, p.orgId, p.event, p.channel],
          set: { enabled: preference.enabled, updatedAt: new Date().toISOString() },
        });
    return readPreferences(tx, resource);
  },
  auditDetails: (_out, { input }) => ({ changed: input.preferences.length }),
});

// ---------------------------------------------------------------- watching

export interface WatchStatus {
  repositoryId: string;
  watching: boolean;
}

async function isWatching(tx: Transaction, actor: Actor, repositoryId: string): Promise<boolean> {
  const w = schema.watches;
  const rows = await tx
    .select({ repositoryId: w.repositoryId })
    .from(w)
    .where(
      and(
        eq(w.userId, personOf(actor)),
        eq(w.orgId, actor.orgId),
        eq(w.repositoryId, repositoryId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

const REPOSITORY_INPUT = {
  type: 'object',
  required: ['repositoryId'],
  additionalProperties: false,
  properties: { repositoryId: UUID },
} as const;

/**
 * Watches a repository the person can see (watchRepository, repo.watch): they hear about its
 * releases and, inside its organisation, its change requests. Watching twice is harmless.
 */
export const watchRepository = defineService<
  { repositoryId: string },
  RepositoryResource,
  WatchStatus
>({
  action: 'repo.watch',
  input: REPOSITORY_INPUT,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    await tx
      .insert(schema.watches)
      .values({ userId: personOf(actor), orgId: actor.orgId, repositoryId: resource.id })
      .onConflictDoNothing();
    if (!(await isWatching(tx, actor, resource.id)))
      // A person has one watch per repository, kept in the organisation they watched it from.
      throw validationError([
        {
          field: '/repositoryId',
          code: 'not-unique',
          message: 'You already watch this repository from another of your organisations.',
        },
      ]);
    return { repositoryId: resource.id, watching: true };
  },
});

/** Stops watching a repository (unwatchRepository). Not watching it already is harmless. */
export const unwatchRepository = defineService<
  { repositoryId: string },
  RepositoryResource,
  WatchStatus
>({
  action: 'repo.watch',
  input: REPOSITORY_INPUT,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    const w = schema.watches;
    await tx
      .delete(w)
      .where(
        and(
          eq(w.userId, personOf(actor)),
          eq(w.orgId, actor.orgId),
          eq(w.repositoryId, resource.id),
        ),
      );
    return { repositoryId: resource.id, watching: false };
  },
});

/** Whether the person watches the repository (repo.view). */
export const getWatchStatus = defineService<
  { repositoryId: string },
  RepositoryResource,
  WatchStatus
>({
  action: 'repo.view',
  input: REPOSITORY_INPUT,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => ({
    repositoryId: resource.id,
    watching: await isWatching(tx, actor, resource.id),
  }),
});
