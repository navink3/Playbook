/**
 * Delivery of committed events: inbox notifications and email.
 *
 * Each receiving organisation gets its own transactions. People's settings are read there, then
 * the notifications are inserted: in the acting person's own organisation through withActor, in
 * any other through withCrossOrg('notification.deliver'), so the write and its audit row commit
 * together. Emails are sent afterwards, outside any transaction, through core/email, with links
 * built from APP_URL. A failure is audited in the acting person's organisation and never undoes
 * the action that caused the event.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  EVENTS,
  PlaybookError,
  type Actor,
  type EventName,
  type PlaybookEvent,
} from '@playbook/contracts';
import { schema, withActor, withCrossOrg, type Database } from '@playbook/db';
import { recordAudit } from '../audit/index.js';
import { composeEmail, sendEmail } from '../email/index.js';
import { identity } from '../identity/auth.js';
import { emailsOf } from '../identity/members.js';
import type { EmittedEvent } from '../service/index.js';
import { emailTextFor, linkFor, outsidePayload, renderTitle } from './catalogue.js';
import {
  currentMembers,
  inOrganisation,
  planDeliveries,
  type Delivery,
  type DeliveryOptions,
} from './recipients.js';

export type NotificationChannel = 'in-app' | 'email';

/** Whether an event reaches a person on a channel when they have not chosen. */
export function defaultEnabled(event: EventName, channel: NotificationChannel): boolean {
  return channel === 'in-app' ? true : EVENTS[event].emailByDefault;
}

/** Where the web app runs (APP_URL), without a trailing slash. */
function appUrl(): string {
  return identity().options.appUrl.replace(/\/$/, '');
}

async function auditFailure(
  db: Database,
  actor: Actor,
  event: PlaybookEvent,
  error: unknown,
  details: Record<string, unknown> = {},
): Promise<void> {
  try {
    await withActor(db, actor, (tx) =>
      recordAudit(tx, {
        actor,
        action: 'notification.deliver',
        resourceKind: event.subject.kind,
        resourceId: event.subject.id,
        result: 'failed',
        details: {
          code: error instanceof PlaybookError ? error.code : 'INTERNAL',
          event: event.name,
          ...details,
        },
      }),
    );
  } catch {
    // The actor can no longer be recorded (for example, they left the organisation). The
    // action itself is already saved; there is nowhere else to record this.
  }
}

/** Who gets the notification in the inbox and who by email, after their settings. */
async function channelsFor(
  db: Database,
  delivery: Delivery,
): Promise<{ inApp: string[]; email: string[] }> {
  const name = delivery.event.name;
  return inOrganisation(db, delivery.orgId, async (tx) => {
    const members = await currentMembers(tx, delivery.orgId, delivery.userIds);
    if (members.length === 0) return { inApp: [], email: [] };
    const p = schema.notificationPreferences;
    const rows = await tx
      .select({ userId: p.userId, channel: p.channel, enabled: p.enabled })
      .from(p)
      .where(and(eq(p.orgId, delivery.orgId), eq(p.event, name), inArray(p.userId, members)));
    const chosen = new Map(rows.map((r) => [`${r.userId}:${r.channel}`, r.enabled]));
    const wants = (userId: string, channel: NotificationChannel) =>
      chosen.get(`${userId}:${channel}`) ?? defaultEnabled(name, channel);
    return {
      inApp: members.filter((id) => wants(id, 'in-app')),
      email: members.filter((id) => wants(id, 'email')),
    };
  });
}

/** Delivers one event to some people in one organisation. Throws on a failed insert. */
async function deliverTo(db: Database, actor: Actor, delivery: Delivery): Promise<void> {
  const { event } = delivery;
  const name = event.name;
  // Outside the event's own organisation, only the fields listed for outsiders travel.
  const payload =
    delivery.orgId === event.orgId ? event.payload : outsidePayload(name, event.payload);
  const title = renderTitle(name, payload);
  const link = linkFor(name, event.subject, payload);

  const { inApp, email } = await channelsFor(db, delivery);
  const rows = inApp.map((userId) => ({
    id: randomUUID(),
    orgId: delivery.orgId,
    userId,
    event: name,
    title,
    subjectKind: event.subject.kind,
    subjectId: event.subject.id,
    payload,
  }));
  const ids = new Map(rows.map((r) => [r.userId, r.id]));

  if (rows.length > 0) {
    // Rows are written without reading them back: a cross-organisation insert may not read.
    if (delivery.orgId === actor.orgId)
      await withActor(db, actor, async (tx) => {
        await tx.insert(schema.notifications).values(rows);
        await recordAudit(tx, {
          actor,
          action: 'notification.deliver',
          resourceKind: event.subject.kind,
          resourceId: event.subject.id,
          result: 'allowed',
          details: { event: name, recipients: rows.length },
        });
      });
    else
      await withCrossOrg(
        db,
        actor,
        'notification.deliver',
        { orgId: delivery.orgId, resourceKind: event.subject.kind, resourceId: event.subject.id },
        async (tx) => {
          await tx.insert(schema.notifications).values(rows);
        },
      );
  }

  if (email.length === 0) return;
  const addresses = await emailsOf(email);
  const base = appUrl();
  const message = composeEmail({
    heading: title,
    paragraphs: [emailTextFor(name)],
    action: { label: 'Open in Playbook', url: `${base}${link}` },
    footer: `You can choose which emails Playbook sends you on your Inbox page: ${base}/inbox`,
  });
  const emailed: string[] = [];
  for (const userId of email) {
    const to = addresses.get(userId);
    if (!to) continue;
    try {
      await sendEmail({ to, subject: title, ...message });
      const id = ids.get(userId);
      if (id) emailed.push(id);
    } catch (error) {
      await auditFailure(db, actor, event, error, {
        channel: 'email',
        targetOrgId: delivery.orgId,
      });
    }
  }
  if (emailed.length > 0) {
    const n = schema.notifications;
    await inOrganisation(db, delivery.orgId, (tx) =>
      tx.update(n).set({ emailedAt: new Date().toISOString() }).where(inArray(n.id, emailed)),
    );
  }
}

/**
 * Delivers committed events: works out who each reaches, applies their settings, writes the
 * inbox notifications and sends the emails. Never throws: every failure is audited in the actor's
 * organisation, and the other deliveries still go ahead.
 */
export async function deliverEvents(
  db: Database,
  actor: Actor,
  events: readonly PlaybookEvent[],
  options: DeliveryOptions = {},
): Promise<void> {
  for (const event of events) {
    let deliveries: Delivery[];
    try {
      deliveries = await planDeliveries(db, actor, event, options);
    } catch (error) {
      await auditFailure(db, actor, event, error);
      continue;
    }
    for (const delivery of deliveries) {
      try {
        await deliverTo(db, actor, delivery);
      } catch (error) {
        await auditFailure(db, actor, delivery.event, error, { targetOrgId: delivery.orgId });
      }
    }
  }
}

/**
 * notify(event): delivers one API event now, for code that acts outside defineService (the worker,
 * for example). Services emit with their context's emit, which waits for the commit. A
 * "named-recipients" event (automation.message) reaches the recipients given here, with each
 * person's settings applied as for any event.
 */
export async function notify<N extends EventName>(
  db: Database,
  actor: Actor,
  event: EmittedEvent<N> | PlaybookEvent<N>,
  options: DeliveryOptions = {},
): Promise<PlaybookEvent<N>> {
  const full: PlaybookEvent<N> = {
    id: 'id' in event && event.id ? event.id : randomUUID(),
    name: event.name,
    orgId: event.orgId ?? actor.orgId,
    occurredAt:
      'occurredAt' in event && event.occurredAt ? event.occurredAt : new Date().toISOString(),
    subject: { ...event.subject },
    payload: { ...(event.payload ?? {}) },
  };
  await deliverEvents(db, actor, [full], options);
  return full;
}
