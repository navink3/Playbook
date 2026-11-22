/**
 * Fixtures for the notification tests (WP-20), on the change request harness: an expert
 * organisation (h.org) that publishes, an outside company (h.outside) and two more companies,
 * each with one member per role. Sign-in is pointed at the test database, so emails go to each
 * person's own address there (`<user id>@example.test`, unique per run) and arrive in Mailpit.
 */
import { randomBytes } from 'node:crypto';
import type { Actor } from '@hub/contracts';
import { closeIdentity, configureIdentity } from '../src/identity/auth.js';
import { forkRepository, type RepositoryDetails } from '../src/index.js';
import { createChangeHarness, type ChangeHarness } from './change-requests-fixtures.js';
import { TEST_APP_URL } from './identity-fixtures.js';
import type { Organisation, Person } from './repositories-fixtures.js';

export { TEST_APP_URL };

export interface NotificationRow {
  id: string;
  org_id: string;
  user_id: string;
  event: string;
  title: string;
  subject_kind: string;
  subject_id: string;
  payload: Record<string, unknown>;
  emailed_at: string | null;
  read_at: string | null;
}

export interface NotificationHarness extends ChangeHarness {
  /** A third company, which forks too. */
  third: Organisation;
  /** A fourth company with nothing to do with any of it. */
  bystander: Organisation;
  /** Every notification row, read as the owner (no row-level security). */
  notifications(where?: { orgId?: string; userId?: string }): Promise<NotificationRow[]>;
  /** The person's email address in the test database. */
  emailOf(person: Person): string;
  /** Forks the source's release into the organisation of the actor. */
  forkInto(actor: Actor, source: RepositoryDetails, releaseId: string): Promise<string>;
}

async function organisation(h: ChangeHarness): Promise<Organisation> {
  const id = await h.createOrganisation();
  return {
    id,
    owner: await h.createMember(id, 'owner'),
    admin: await h.createMember(id, 'admin'),
    approver: await h.createMember(id, 'approver'),
    editor: await h.createMember(id, 'editor'),
    viewer: await h.createMember(id, 'viewer'),
  };
}

export async function createNotificationHarness(): Promise<NotificationHarness> {
  const h = await createChangeHarness();
  configureIdentity({
    authUrl: h.tdb.authUrl,
    appUrl: TEST_APP_URL,
    secret: randomBytes(32).toString('base64'),
  });
  const third = await organisation(h);
  const bystander = await organisation(h);
  return {
    ...h,
    third,
    bystander,
    async notifications(where = {}) {
      const result = await h.owner.query<NotificationRow>(
        `select id, org_id, user_id, event, title, subject_kind, subject_id, payload,
                emailed_at::text, read_at::text
           from notifications
          where ($1::text is null or org_id = $1) and ($2::text is null or user_id = $2)
          order by created_at, id`,
        [where.orgId ?? null, where.userId ?? null],
      );
      return result.rows;
    },
    emailOf: (person) => `${person.id}@example.test`,
    async forkInto(actor, source, releaseId) {
      const fork = await forkRepository(h.db, actor, {
        repositoryId: source.id,
        releaseId,
        acceptLicence: true,
      });
      return fork.id;
    },
    async close() {
      await closeIdentity();
      await h.close();
    },
  };
}

/** The people of an organisation, by role. */
export function people(o: Organisation): Person[] {
  return [o.owner, o.admin, o.approver, o.editor, o.viewer];
}

const MAILPIT_URL = `http://${process.env.SMTP_HOST || 'localhost'}:8025`;

/** How many emails Mailpit holds for the address. */
export async function emailCount(address: string): Promise<number> {
  const response = await fetch(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
  );
  const found = (await response.json()) as { messages: { To: { Address: string }[] }[] };
  return found.messages.filter((m) =>
    m.To.some((t) => t.Address.toLowerCase() === address.toLowerCase()),
  ).length;
}
