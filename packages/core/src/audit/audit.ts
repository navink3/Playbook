/**
 * The audit log (denials-audited, every action has an author). Rows are appended in the actor's
 * organisation and can never be changed: grants.sql revokes UPDATE and DELETE from the application,
 * and migrations/rls/0003-audit-append-only.sql refuses UPDATE, DELETE and TRUNCATE for every role.
 */
import type { Actor } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';

export const AUDIT_RESULTS = ['allowed', 'denied', 'failed'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

export interface AuditEntry {
  actor: Actor;
  /** A permission action, or another named operation such as cross-org.contribution.deliver. */
  action: string;
  resourceKind: string;
  resourceId?: string | null;
  result: AuditResult;
  /** Ids and codes only: never content, and never another organisation's data. */
  details?: Record<string, unknown>;
  /** Platform-level operator actions are recorded with no organisation; operators only. */
  platform?: boolean;
}

/** Appends one audit row in the actor's organisation and returns its id. */
export async function recordAudit(tx: Transaction, entry: AuditEntry): Promise<number> {
  const rows = await tx
    .insert(schema.auditLog)
    .values({
      orgId: entry.platform ? null : entry.actor.orgId,
      actorKind: entry.actor.kind,
      actorId: entry.actor.id,
      onBehalfOf: entry.actor.onBehalfOf ?? null,
      action: entry.action,
      resourceKind: entry.resourceKind,
      resourceId: entry.resourceId ?? null,
      result: entry.result,
      details: entry.details ?? {},
    })
    .returning({ id: schema.auditLog.id });
  return rows[0]!.id;
}
