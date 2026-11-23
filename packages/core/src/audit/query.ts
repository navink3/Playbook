/**
 * An organisation reads its own audit log (C9 queryAuditLog; C7 audit.view, owners and admins;
 * test report defect D-01). Rows are read as the actor, so row-level security
 * (audit_log_select) gives only the organisation's own rows; the query also names the
 * organisation. Platform-level rows (no organisation) are never included: operators read those
 * with queryPlatformAudit.
 *
 * Exported from the package index directly, not from audit/index.ts: every service imports that
 * file, and this one imports services, so going through it would make a cycle.
 */
import { and, desc, eq, gte, lt, type SQL } from 'drizzle-orm';
import { validationError } from '@hub/contracts';
import { schema } from '@hub/db';
import { loadOrganisation, type OrganisationResource } from '../identity/organizations.js';
import type { AuditEvent } from '../operators/audit.js';
import { defineService } from '../service/index.js';

export interface QueryAuditLogInput {
  organizationId: string;
  /** Only this action, such as automation.approve. */
  action?: string;
  /** Only rows at or after this time. */
  since?: string;
  cursor?: string;
  /** Rows per page: 1 to 200, 50 when not given. */
  limit?: number;
}

/** C9 AuditEventPage. */
export interface AuditEventPage {
  items: AuditEvent[];
  nextCursor?: string;
}

/** Rows per page when none is asked for. */
export const AUDIT_PAGE_SIZE = 50;

function encodeCursor(before: number): string {
  return Buffer.from(JSON.stringify({ before })).toString('base64url');
}

function decodeCursor(cursor: string | undefined): number | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    const before = (value as { before?: unknown } | null)?.before;
    if (typeof before === 'number' && Number.isInteger(before) && before > 0) return before;
  } catch {
    // Not a cursor this service made.
  }
  throw validationError([
    {
      field: '/cursor',
      code: 'invalid',
      message: 'This page link is not valid. Start again from the first page.',
    },
  ]);
}

/**
 * The organisation's own audit rows, newest first, a page at a time, optionally for one action
 * and from a time (audit.view: owners and admins). Anyone else gets NOT_FOUND.
 */
export const queryAuditLog = defineService<
  QueryAuditLogInput,
  OrganisationResource,
  AuditEventPage
>({
  action: 'audit.view',
  resourceKind: 'audit',
  input: {
    type: 'object',
    required: ['organizationId'],
    additionalProperties: false,
    properties: {
      organizationId: { type: 'string', format: 'uuid' },
      action: { type: 'string', minLength: 1, maxLength: 100 },
      since: { type: 'string', format: 'date-time' },
      cursor: { type: 'string', maxLength: 200 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ tx, input, resource }) => {
    const before = decodeCursor(input.cursor);
    const limit = input.limit ?? AUDIT_PAGE_SIZE;
    const a = schema.auditLog;
    const conditions: SQL[] = [eq(a.orgId, resource.id)];
    if (input.action) conditions.push(eq(a.action, input.action));
    if (input.since) conditions.push(gte(a.at, new Date(input.since).toISOString()));
    if (before !== undefined) conditions.push(lt(a.id, before));
    const rows = await tx
      .select()
      .from(a)
      .where(and(...conditions))
      .orderBy(desc(a.id))
      .limit(limit + 1);
    const items: AuditEvent[] = rows.slice(0, limit).map((row) => ({
      id: row.id,
      actor: {
        kind: row.actorKind,
        id: row.actorId,
        orgId: row.orgId ?? resource.id,
        ...(row.onBehalfOf ? { onBehalfOf: row.onBehalfOf } : {}),
      },
      action: row.action,
      resourceKind: row.resourceKind,
      ...(row.resourceId ? { resourceId: row.resourceId } : {}),
      result: row.result,
      details: (row.details ?? {}) as Record<string, unknown>,
      at: new Date(row.at).toISOString(),
    }));
    const last = items[items.length - 1];
    return rows.length > limit && last ? { items, nextCursor: encodeCursor(last.id) } : { items };
  },
  auditDetails: (output) => ({ count: output.items.length }),
});
