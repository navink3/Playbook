/**
 * Principal resolution. Decides which column of PERMISSION_MATRIX applies to an actor for a
 * resource: the person's role in their organisation, reader for another organisation's resource,
 * operator for operator.* actions in an operator organisation, and for agents the stricter of the
 * agent's role ceiling and the role of the person it acts for, together with the agent column.
 *
 * Every lookup runs in the caller's transaction, so row-level security applies: an actor who is
 * not verifiably acting in its organisation resolves to no principal at all.
 */
import { and, eq } from 'drizzle-orm';
import {
  ORG_ROLES,
  type Action,
  type Actor,
  type OrgRole,
  type Principal,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';

/** The matrix columns a principal is decided by, other than the agent column. */
export type ActingPrincipal = Exclude<Principal, 'agent'>;

export interface ResolvedPrincipal {
  /** The column that names the actor: the role, reader, operator, or agent for agent accounts. */
  principal: Principal;
  /**
   * The column decided on the person's side. For people this equals principal. For agents it is
   * the effective role (or reader, or operator) and the agent column applies on top of it.
   */
  actingAs: ActingPrincipal;
  /** The role held in the actor's own organisation; for agents the effective (stricter) role. */
  role: OrgRole;
  /** Whether the resource belongs to the actor's own organisation (or to the platform). */
  inOwnOrganisation: boolean;
  /** Whether the actor's organisation is a Playbook operator. */
  isOperator: boolean;
  /** Agents only: the agent account's ceiling and the role of the person it acts for. */
  agent?: { id: string; roleCeiling: OrgRole; personRole: OrgRole };
}

/** The stricter (lower) of two roles. ORG_ROLES is ordered highest first. */
export function stricterRole(a: OrgRole, b: OrgRole): OrgRole {
  return ORG_ROLES.indexOf(a) >= ORG_ROLES.indexOf(b) ? a : b;
}

async function roleOf(tx: Transaction, orgId: string, userId: string): Promise<OrgRole | null> {
  const rows = await tx
    .select({ role: schema.member.role })
    .from(schema.member)
    .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, userId)))
    .limit(1);
  return rows[0]?.role ?? null;
}

async function isOperatorOrganisation(tx: Transaction, orgId: string): Promise<boolean> {
  const rows = await tx
    .select({ isOperator: schema.organizationPlatform.isOperator })
    .from(schema.organizationPlatform)
    .where(eq(schema.organizationPlatform.orgId, orgId))
    .limit(1);
  return rows[0]?.isOperator === true;
}

/**
 * The principal an actor acts as on a resource owned by `resourceOrgId` (null for platform
 * resources such as entry types). Pass `action` so operator.* actions resolve to the operator
 * column. Returns null when the actor is not verifiably a member (or an enabled agent acting for
 * a member) of the organisation it claims, and for system actors, which take no matrix actions.
 */
export async function principalFor(
  tx: Transaction,
  actor: Actor,
  resourceOrgId: string | null,
  action?: Action,
): Promise<ResolvedPrincipal | null> {
  if (actor.kind === 'system' || !actor.id || !actor.orgId) return null;

  let role: OrgRole;
  let agent: ResolvedPrincipal['agent'];
  if (actor.kind === 'agent') {
    if (!actor.onBehalfOf) return null;
    const rows = await tx
      .select({
        id: schema.agentAccounts.id,
        roleCeiling: schema.agentAccounts.roleCeiling,
        disabledAt: schema.agentAccounts.disabledAt,
      })
      .from(schema.agentAccounts)
      .where(
        and(eq(schema.agentAccounts.id, actor.id), eq(schema.agentAccounts.orgId, actor.orgId)),
      )
      .limit(1);
    const account = rows[0];
    if (!account || account.disabledAt !== null) return null;
    const personRole = await roleOf(tx, actor.orgId, actor.onBehalfOf);
    if (!personRole) return null;
    role = stricterRole(account.roleCeiling, personRole);
    agent = { id: account.id, roleCeiling: account.roleCeiling, personRole };
  } else {
    const own = await roleOf(tx, actor.orgId, actor.id);
    if (!own) return null;
    role = own;
  }

  const isOperator = await isOperatorOrganisation(tx, actor.orgId);
  const inOwnOrganisation = resourceOrgId === null || resourceOrgId === actor.orgId;
  let actingAs: ActingPrincipal;
  if (action?.startsWith('operator.') && isOperator) actingAs = 'operator';
  else if (!inOwnOrganisation) actingAs = 'reader';
  else actingAs = role;

  return {
    principal: actor.kind === 'agent' ? 'agent' : actingAs,
    actingAs,
    role,
    inOwnOrganisation,
    isOperator,
    ...(agent ? { agent } : {}),
  };
}
