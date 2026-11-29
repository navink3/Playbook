/**
 * The permission decision: can() and authorize(). One function decides every action from
 * PERMISSION_MATRIX, the agent column and AGENT_FORBIDDEN, COMPOSITE_ACTIONS and token scopes.
 * Visibility is not decided here: the caller loads the resource through withActor, so row-level
 * security has already hidden what the actor cannot see.
 */
import {
  AGENT_FORBIDDEN,
  COMPOSITE_ACTIONS,
  PlaybookError,
  decisionFor,
  scopeFor,
  type Action,
  type Actor,
  type Decision,
  type ErrorCode,
  type TokenScope,
} from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { principalFor, type ActingPrincipal, type ResolvedPrincipal } from './principal.js';

/**
 * The thing an action is taken on, as loaded by the caller through withActor.
 * orgId is the owning organisation, or null for platform resources (entry types, units).
 */
export interface AccessResource {
  kind: string;
  id: string;
  orgId: string | null;
  /** The person or agent that created the item. */
  createdBy?: string;
  /** When createdBy is an agent: the person it acted for. */
  createdOnBehalfOf?: string;
  /** The person or agent that owns the item (a draft's owner, a token's holder). Defaults to createdBy. */
  ownedBy?: string;
  /** Everyone else who authored the item (people, or the people agents acted for). Used by N cells. */
  authors?: readonly string[];
  /** For contributions: the organisation that offered it. A reader's own contribution is one from their organisation. */
  contributorOrgId?: string;
}

export interface CanOptions {
  /** The scopes of the access token the request came with. Omitted for signed-in sessions. */
  tokenScopes?: readonly TokenScope[];
}

/** Codes a decision can refuse with. */
export type DenialCode = Extract<
  ErrorCode,
  'NOT_FOUND' | 'FORBIDDEN' | 'AGENT_NOT_ALLOWED' | 'SELF_APPROVAL_NOT_ALLOWED'
>;

export interface AccessDecision {
  allowed: boolean;
  /** Set when allowed is false. */
  code?: DenialCode;
  /** Why, for the audit log. Never shown to the person and never names another organisation's data. */
  reason: string;
  /** The principal that was decided for, when one resolved. */
  principal?: ResolvedPrincipal;
}

/** The person behind an actor: the user, or the person an agent acts for. */
function personOf(actor: Actor): string | undefined {
  return actor.kind === 'agent' ? actor.onBehalfOf : actor.kind === 'user' ? actor.id : undefined;
}

/** O cells: whether the item is the actor's own. */
function isOwn(actor: Actor, resource: AccessResource, actingAs: ActingPrincipal): boolean {
  const owner = resource.ownedBy ?? resource.createdBy;
  const person = personOf(actor);
  if (owner !== undefined && (owner === actor.id || (person !== undefined && owner === person)))
    return true;
  // A reader's own items are the contributions their organisation offered.
  return actingAs === 'reader' && resource.contributorOrgId === actor.orgId;
}

/** N cells: whether the person authored the item, or an agent acted for them on it. */
function isAuthor(actor: Actor, resource: AccessResource): boolean {
  const person = personOf(actor);
  const ids = new Set<string>([actor.id]);
  if (person) ids.add(person);
  const authors = [resource.createdBy, resource.createdOnBehalfOf, ...(resource.authors ?? [])];
  return authors.some((a) => a !== undefined && ids.has(a));
}

const allow = (reason: string, principal: ResolvedPrincipal): AccessDecision => ({
  allowed: true,
  reason,
  principal,
});

function deny(
  action: Action,
  code: DenialCode,
  reason: string,
  principal?: ResolvedPrincipal,
): AccessDecision {
  // Not found, not forbidden: an action that only reads is refused as if the item did not exist.
  const effective = code !== 'NOT_FOUND' && scopeFor(action) === 'read' ? 'NOT_FOUND' : code;
  return { allowed: false, code: effective, reason, ...(principal ? { principal } : {}) };
}

/** The matrix cells that decide an action for a resolved principal: the person side, then the agent column. */
function cellsFor(action: Action, p: ResolvedPrincipal, actingAs: ActingPrincipal): Decision[] {
  const cells = [decisionFor(action, actingAs)];
  if (p.principal === 'agent') cells.push(decisionFor(action, 'agent'));
  return cells;
}

/** Decides a composite's second action in the actor's own organisation. */
function ownOrganisationAllows(action: Action, p: ResolvedPrincipal): Decision {
  const cells = cellsFor(action, p, p.role);
  if (cells.includes('D')) return 'D';
  return cells.includes('O') ? 'O' : cells.includes('N') ? 'N' : 'A';
}

/**
 * Whether the actor may take the action on the resource. A missing resource (one the actor's
 * transaction could not load) is NOT_FOUND. Refused reads are always NOT_FOUND, never FORBIDDEN.
 */
export async function can(
  tx: Transaction,
  actor: Actor,
  action: Action,
  resource: AccessResource | null | undefined,
  options: CanOptions = {},
): Promise<AccessDecision> {
  if (!resource) return deny(action, 'NOT_FOUND', 'The resource could not be loaded.');
  if (actor.kind === 'system')
    return deny(action, 'FORBIDDEN', 'System actors take no actions in the permission table.');

  const p = await principalFor(tx, actor, resource.orgId, action);
  if (!p)
    return deny(
      action,
      'NOT_FOUND',
      'The actor is not a member, or an enabled agent acting for a member, of its organisation.',
    );

  if (p.principal === 'agent' && AGENT_FORBIDDEN.includes(action))
    return deny(action, 'AGENT_NOT_ALLOWED', `An AI agent may never take ${action}.`, p);

  const cells = cellsFor(action, p, p.actingAs);
  const [personCell, agentCell] = cells;
  if (cells.includes('D')) {
    if (agentCell === 'D' && personCell !== 'D')
      return deny(action, 'AGENT_NOT_ALLOWED', `The agent column does not allow ${action}.`, p);
    return deny(action, 'FORBIDDEN', `The ${p.actingAs} column does not allow ${action}.`, p);
  }
  if (cells.includes('O') && !isOwn(actor, resource, p.actingAs))
    return deny(action, 'FORBIDDEN', `${action} is allowed on the actor's own items only.`, p);
  if (cells.includes('N') && isAuthor(actor, resource))
    return deny(
      action,
      'SELF_APPROVAL_NOT_ALLOWED',
      `${action} is not allowed on an item the person authored.`,
      p,
    );

  const composite = COMPOSITE_ACTIONS[action] ?? [];
  for (const required of composite) {
    if (p.principal === 'agent' && AGENT_FORBIDDEN.includes(required))
      return deny(action, 'AGENT_NOT_ALLOWED', `An AI agent may never take ${required}.`, p);
    if (ownOrganisationAllows(required, p) !== 'A')
      return deny(
        action,
        'FORBIDDEN',
        `${action} also needs ${required} in the actor's own organisation.`,
        p,
      );
  }

  if (options.tokenScopes) {
    for (const needed of [action, ...composite]) {
      const scope = scopeFor(needed);
      if (!options.tokenScopes.includes(scope))
        return deny(action, 'FORBIDDEN', `The access token lacks the ${scope} scope.`, p);
    }
  }

  return allow(`The ${p.actingAs} column allows ${action}.`, p);
}

/** The PlaybookError a refused decision is reported as. The reason is kept as the cause, never shown. */
export function accessError(decision: AccessDecision): PlaybookError {
  return new PlaybookError(decision.code ?? 'FORBIDDEN', { cause: { reason: decision.reason } });
}

/**
 * Like can(), but throws: NOT_FOUND when the actor cannot see the resource, FORBIDDEN when it can
 * but may not act, AGENT_NOT_ALLOWED and SELF_APPROVAL_NOT_ALLOWED where they apply.
 */
export async function authorize(
  tx: Transaction,
  actor: Actor,
  action: Action,
  resource: AccessResource | null | undefined,
  options: CanOptions = {},
): Promise<AccessDecision> {
  const decision = await can(tx, actor, action, resource, options);
  if (!decision.allowed) throw accessError(decision);
  return decision;
}
