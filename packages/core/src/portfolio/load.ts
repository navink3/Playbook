/**
 * Loading a portfolio (group) as the resource of a portfolio action, through row-level security
 * in the caller's transaction. As the owner, the group belongs to the owner organisation; as a
 * member, the resource is the member organisation's own membership, so its roles decide.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { GroupKind } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { AccessResource } from '../access/index.js';
import type { GroupMemberStatus } from '../identity/types.js';

export interface PortfolioResource extends AccessResource {
  kind: 'group';
  orgId: string;
  ownerOrgId: string;
  name: string;
  groupKind: GroupKind;
  /** Whether the acting organisation owns the portfolio. */
  owned: boolean;
  /** For a member organisation: its own membership status. */
  status?: GroupMemberStatus;
}

async function groupRow(tx: Transaction, groupId: string) {
  const g = schema.groups;
  const [row] = await tx
    .select({ id: g.id, ownerOrgId: g.ownerOrgId, name: g.name, kind: g.kind })
    .from(g)
    .where(eq(g.id, groupId))
    .limit(1);
  return row ?? null;
}

/** The acting organisation's own membership status in a group, or null. */
export async function membershipStatus(
  tx: Transaction,
  groupId: string,
  orgId: string,
): Promise<GroupMemberStatus | null> {
  const m = schema.groupMembers;
  const [row] = await tx
    .select({ status: m.status })
    .from(m)
    .where(and(eq(m.groupId, groupId), eq(m.orgId, orgId)))
    .limit(1);
  return row?.status ?? null;
}

/**
 * The portfolio as the owner organisation's resource, or null when the acting organisation does
 * not own it (NOT_FOUND: a member reads the owner's views as if they did not exist).
 */
export async function loadOwnedPortfolio(
  tx: Transaction,
  groupId: string,
  actorOrgId: string,
): Promise<PortfolioResource | null> {
  const row = await groupRow(tx, groupId);
  if (!row || row.ownerOrgId !== actorOrgId) return null;
  return {
    kind: 'group',
    id: row.id,
    orgId: actorOrgId,
    ownerOrgId: row.ownerOrgId,
    name: row.name,
    groupKind: row.kind,
    owned: true,
  };
}

/**
 * The portfolio as a member organisation's resource: its own membership (invited, active,
 * declined, left). Removed members, and organisations with no membership, get null. The owner
 * gets null too unless `allowOwner`.
 */
export async function loadPortfolio(
  tx: Transaction,
  groupId: string,
  actorOrgId: string,
  options: { allowOwner?: boolean; statuses?: readonly GroupMemberStatus[] } = {},
): Promise<PortfolioResource | null> {
  const row = await groupRow(tx, groupId);
  if (!row) return null;
  if (row.ownerOrgId === actorOrgId)
    return options.allowOwner ? loadOwnedPortfolio(tx, groupId, actorOrgId) : null;
  const status = await membershipStatus(tx, groupId, actorOrgId);
  const allowed = options.statuses ?? ['invited', 'active', 'declined', 'left'];
  if (!status || !allowed.includes(status)) return null;
  return {
    kind: 'group',
    id: row.id,
    orgId: actorOrgId,
    ownerOrgId: row.ownerOrgId,
    name: row.name,
    groupKind: row.kind,
    owned: false,
    status,
  };
}

/** The active member organisations of a group the actor owns, with their names, by name. */
export async function activeMembers(
  tx: Transaction,
  groupId: string,
): Promise<{ orgId: string; name: string }[]> {
  const m = schema.groupMembers;
  const rows = await tx
    .select({ orgId: m.orgId, name: schema.organization.name })
    .from(m)
    .leftJoin(schema.organization, eq(schema.organization.id, m.orgId))
    .where(and(eq(m.groupId, groupId), eq(m.status, 'active')));
  return rows
    .map((r) => ({ orgId: r.orgId, name: r.name ?? '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en-GB') || a.orgId.localeCompare(b.orgId));
}

/** Organisation names the actor may see (directory rule), by id. */
export async function organisationNames(
  tx: Transaction,
  orgIds: readonly string[],
): Promise<Map<string, string>> {
  if (orgIds.length === 0) return new Map();
  const o = schema.organization;
  const rows = await tx
    .select({ id: o.id, name: o.name })
    .from(o)
    .where(inArray(o.id, [...new Set(orgIds)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}
