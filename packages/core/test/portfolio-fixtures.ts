/**
 * Fixtures for the portfolio tests (WP-34), on the repository harness: a fund (h.org) that runs a
 * portfolio and publishes a playbook shared with it, five member companies that accept its
 * invitation, one company that is invited but never answers, and a bystander. Sign-in is pointed
 * at the test database, so organisations are found by address and emails reach Mailpit, each
 * person at their own address (`<user id>@example.test`).
 */
import { randomBytes } from 'node:crypto';
import type { Actor } from '@hub/contracts';
import { closeIdentity, configureIdentity } from '../src/identity/auth.js';
import {
  addShare,
  createGroup,
  forkRepository,
  inviteGroupMember,
  respondToGroupInvitation,
  type GroupForOrganisation,
} from '../src/index.js';
import { freshOrganisation } from './brain-fixtures.js';
import { TEST_APP_URL } from './identity-fixtures.js';
import {
  createRepositoryHarness,
  type Organisation,
  type RepositoryHarness,
} from './repositories-fixtures.js';

export interface NotificationRow {
  org_id: string;
  user_id: string;
  event: string;
  title: string;
  subject_kind: string;
  subject_id: string;
  payload: Record<string, unknown>;
}

export interface PortfolioHarness extends RepositoryHarness {
  /** Five organisations that accepted the fund's invitation. */
  members: Organisation[];
  /** Invited, never answered. */
  invited: Organisation;
  /** In no portfolio at all. */
  bystander: Organisation;
  group: GroupForOrganisation;
  /** Shares a repository of the fund with the portfolio. */
  share(repositoryId: string): Promise<void>;
  /** Forks a release into the actor's organisation; the fork's id. */
  forkInto(actor: Actor, repositoryId: string, releaseId: string): Promise<string>;
  /** Every notification row, read as the owner (no row-level security). */
  notifications(event?: string): Promise<NotificationRow[]>;
}

/** The organisation's address as the harness creates it (fixtures.ts). */
export const slugOf = (orgId: string) => `org-${orgId}`;

export async function createPortfolioHarness(name = 'Fund I'): Promise<PortfolioHarness> {
  const h = await createRepositoryHarness();
  configureIdentity({
    authUrl: h.tdb.authUrl,
    appUrl: TEST_APP_URL,
    secret: randomBytes(32).toString('base64'),
  });
  const members: Organisation[] = [];
  for (let i = 0; i < 5; i += 1) members.push(await freshOrganisation(h));
  const invited = await freshOrganisation(h);
  const bystander = await freshOrganisation(h);

  const group = await createGroup(h.db, h.org.owner, {
    organizationId: h.org.id,
    kind: 'portfolio',
    name,
  });
  for (const member of [...members, invited])
    await inviteGroupMember(h.db, h.org.owner, { groupId: group.id, orgSlug: slugOf(member.id) });
  for (const member of members)
    await respondToGroupInvitation(h.db, member.owner, { groupId: group.id, accept: true });

  return {
    ...h,
    members,
    invited,
    bystander,
    group,
    async share(repositoryId) {
      await addShare(h.db, h.org.owner, {
        repositoryId,
        granteeKind: 'group',
        granteeId: group.id,
      });
    },
    async forkInto(actor, repositoryId, releaseId) {
      const fork = await forkRepository(h.db, actor, {
        repositoryId,
        releaseId,
        acceptLicence: true,
      });
      return fork.id;
    },
    async notifications(event) {
      const result = await h.owner.query<NotificationRow>(
        `select org_id, user_id, event, title, subject_kind, subject_id, payload
           from notifications
          where ($1::text is null or event = $1)
          order by created_at, id`,
        [event ?? null],
      );
      return result.rows;
    },
    async close() {
      await closeIdentity();
      await h.close();
    },
  };
}
