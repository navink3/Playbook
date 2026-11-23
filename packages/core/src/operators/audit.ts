/**
 * The platform-level audit log (C9 queryPlatformAudit; C7 operator.view-audit and
 * operator-limits): rows with no organisation, which only operators read. They hold every change
 * an operator made in the console (recordPlatformAudit) and every refused unknown access token
 * (change request 018). A company's own audit log is never shown here.
 */
import { and, desc, eq, gte, isNull, lt, type SQL } from 'drizzle-orm';
import { schema } from '@hub/db';
import type { AuditResult } from '../audit/index.js';
import { defineService } from '../service/index.js';
import {
  decodeCursor,
  encodeCursor,
  operatorConsole,
  type OperatorPage,
  type PlatformResource,
} from './access.js';

/** C9 AuditEvent. */
export interface AuditEvent {
  id: number;
  /** Who acted. orgId is the operator's organisation, or empty for the platform itself. */
  actor: { kind: 'user' | 'agent' | 'system'; id: string; orgId: string; onBehalfOf?: string };
  action: string;
  resourceKind: string;
  resourceId?: string;
  result: AuditResult;
  details: Record<string, unknown>;
  at: string;
}

export interface QueryPlatformAuditInput {
  /** Only this action, such as operator.curate-publishers. */
  action?: string;
  /** Only rows at or after this time. */
  since?: string;
  cursor?: string;
  limit?: number;
}

/** Platform-level audit rows, newest first, a page at a time. Operators only; others NOT_FOUND. */
export const queryPlatformAudit = defineService<
  QueryPlatformAuditInput,
  PlatformResource,
  OperatorPage<AuditEvent>
>({
  action: 'operator.view-audit',
  resourceKind: 'audit',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', minLength: 1, maxLength: 100 },
      since: { type: 'string', format: 'date-time' },
      cursor: { type: 'string', maxLength: 200 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: (tx) => operatorConsole(tx, 'audit', 'platform'),
  act: async ({ tx, input }) => {
    const before = decodeCursor(input.cursor, (v) =>
      typeof v.before === 'number' && Number.isInteger(v.before) ? v.before : undefined,
    );
    const limit = input.limit ?? 50;
    const a = schema.auditLog;
    const conditions: SQL[] = [isNull(a.orgId)];
    if (input.action) conditions.push(eq(a.action, input.action));
    if (input.since) conditions.push(gte(a.at, new Date(input.since).toISOString()));
    if (before !== undefined) conditions.push(lt(a.id, before));
    const rows = await tx
      .select()
      .from(a)
      .where(and(...conditions))
      .orderBy(desc(a.id))
      .limit(limit + 1);
    const items: AuditEvent[] = rows.slice(0, limit).map((row) => {
      const details = (row.details ?? {}) as Record<string, unknown>;
      const operatorOrgId = typeof details.operatorOrgId === 'string' ? details.operatorOrgId : '';
      return {
        id: row.id,
        actor: {
          kind: row.actorKind,
          id: row.actorId,
          orgId: operatorOrgId,
          ...(row.onBehalfOf ? { onBehalfOf: row.onBehalfOf } : {}),
        },
        action: row.action,
        resourceKind: row.resourceKind,
        ...(row.resourceId ? { resourceId: row.resourceId } : {}),
        result: row.result,
        details,
        at: new Date(row.at).toISOString(),
      };
    });
    const last = items[items.length - 1];
    return rows.length > limit && last
      ? { items, nextCursor: encodeCursor({ before: last.id }) }
      : { items };
  },
  auditDetails: (output) => ({ count: output.items.length }),
});
