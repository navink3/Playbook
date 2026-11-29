/**
 * Who may use the operator console, and the platform-level audit rows its changes leave.
 *
 * Being an operator is organization_platform.is_operator for the organisation the actor verifiably
 * acts in (rls_is_operator, so hub.org_id is never trusted on its own). Operators manage platform
 * data and read platform-level audit (operator-limits); for everything else they are an ordinary
 * organisation, and row-level security still hides private tenant content from them.
 */
import { sql } from 'drizzle-orm';
import { validationError, type Action, type Actor } from '@playbook/contracts';
import { withActor, type Database, type Transaction } from '@playbook/db';
import type { AccessResource } from '../access/index.js';
import { recordAudit } from '../audit/index.js';

/** Platform data an operator action is taken on: no organisation owns it. */
export interface PlatformResource extends AccessResource {
  orgId: null;
}

/** Whether the actor's organisation is a Playbook operator, read in the caller's transaction. */
export async function actorIsOperator(tx: Transaction): Promise<boolean> {
  const result = await tx.execute<{ operator: boolean }>(
    sql`select public.rls_is_operator() as operator`,
  );
  return result.rows[0]?.operator === true;
}

/**
 * Whether the actor works in a Playbook operator organisation. For screens deciding whether the
 * operator console exists for the person: everyone else gets "not found". Not audited.
 */
export async function isPlaybookOperator(db: Database, actor: Actor): Promise<boolean> {
  if (actor.kind === 'system') return false;
  return withActor(db, actor, (tx) => actorIsOperator(tx));
}

/**
 * The resource of an operator read (the publisher list, usage, the platform audit log): present
 * only for actors in an operator organisation. Anyone else is told it does not exist (NOT_FOUND),
 * so the console reveals nothing to them, not even that it is there.
 */
export async function operatorConsole(
  tx: Transaction,
  kind: string,
  id: string,
): Promise<PlatformResource | null> {
  return (await actorIsOperator(tx)) ? { kind, id, orgId: null } : null;
}

export interface PlatformAuditEntry {
  action: Action;
  resourceKind: string;
  resourceId: string | null;
  /** Ids, codes and counts only: never tenant content. */
  details?: Record<string, unknown>;
}

/**
 * Appends a platform-level audit row (no organisation, readable by operators only) for a change
 * an operator made, in the same transaction as the change. defineService also records the call in
 * the operator's own organisation; this row is the one the operator console's audit viewer shows.
 * The operator's organisation is kept in the details, since the row itself has none.
 */
export async function recordPlatformAudit(
  tx: Transaction,
  actor: Actor,
  entry: PlatformAuditEntry,
): Promise<void> {
  await recordAudit(tx, {
    actor,
    action: entry.action,
    resourceKind: entry.resourceKind,
    resourceId: entry.resourceId,
    result: 'allowed',
    platform: true,
    details: { operatorOrgId: actor.orgId, ...(entry.details ?? {}) },
  });
}

// ------------------------------------------------------------ page cursors

/** An opaque cursor for a position in a list. */
export function encodeCursor(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** The position a cursor names; one that does not decode is VALIDATION_FAILED at /cursor. */
export function decodeCursor<T>(
  cursor: string | undefined,
  check: (value: Record<string, unknown>) => T | undefined,
): T | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (value && typeof value === 'object') {
      const checked = check(value as Record<string, unknown>);
      if (checked !== undefined) return checked;
    }
  } catch {
    // fall through
  }
  throw validationError([
    {
      field: '/cursor',
      code: 'invalid',
      message: 'This is not valid. Start again from the first page.',
    },
  ]);
}

/** A page of results. `nextCursor` is absent on the last page. */
export interface OperatorPage<T> {
  items: T[];
  nextCursor?: string;
}
