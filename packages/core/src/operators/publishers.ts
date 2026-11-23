/**
 * Publisher curation (C9 listPublishers, setPublisherStatus; C7 operator.curate-publishers).
 * Publisher status lives in organization_platform, which only operators write and no organisation
 * may change for itself (C7 rule 11). Verified and featured publishers are shown with a badge;
 * a suspended publisher's repositories are hidden everywhere outside its own organisation
 * (rls_can_see_repository), while forks already made keep their last version (C3).
 */
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { HubError } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import type { Organisation, PublisherStatus } from '../identity/index.js';
import { defineService } from '../service/index.js';
import {
  decodeCursor,
  encodeCursor,
  operatorConsole,
  recordPlatformAudit,
  type OperatorPage,
  type PlatformResource,
} from './access.js';

/** Every publisher status an operator can set. */
export const PUBLISHER_STATUSES = ['none', 'verified', 'featured', 'suspended'] as const;

/** One organisation as operators curate it (C9 Publisher, plus why and whether it is an operator). */
export interface Publisher {
  organisation: Organisation;
  status: PublisherStatus;
  /** The reason an operator gave for the current status, if any. */
  reason?: string;
  /**
   * Its public playbooks (knowledge repositories, not archived) that can be seen outside it.
   * Absent while it is suspended, as none can.
   */
  publicRepositories?: number;
  /** Whether it is a Hub operator organisation itself. */
  isOperator: boolean;
  /** When an operator last changed its status. */
  statusChangedAt?: string;
}

export interface ListPublishersInput {
  /** Only this organisation. */
  orgId?: string;
  status?: PublisherStatus;
  /** Words in the organisation's name or web address. */
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface SetPublisherStatusInput {
  orgId: string;
  status: PublisherStatus;
  reason?: string;
}

const o = schema.organization;
const p = schema.organizationPlatform;

async function readPublishers(
  tx: Transaction,
  where: SQL | undefined,
  page: { offset: number; limit: number },
): Promise<{ rows: Publisher[]; more: boolean }> {
  const rows = await tx
    .select({
      id: o.id,
      name: o.name,
      slug: o.slug,
      logo: o.logo,
      createdAt: o.createdAt,
      // The directory fields only: the rest of the settings row is the organisation's own (S-13).
      industryCode: sql<
        string | null
      >`(select d.industry_code from public.rls_organization_directory(${o.id}) d)`,
      publisherBio: sql<
        string | null
      >`(select d.publisher_bio from public.rls_organization_directory(${o.id}) d)`,
      status: p.publisherStatus,
      reason: p.publisherStatusReason,
      isOperator: p.isOperator,
      updatedAt: p.updatedAt,
      updatedBy: p.updatedBy,
    })
    .from(o)
    .leftJoin(p, eq(p.orgId, o.id))
    .where(where)
    .orderBy(asc(sql`lower(${o.name})`), asc(o.id))
    .offset(page.offset)
    .limit(page.limit + 1);
  const shown = rows.slice(0, page.limit);
  const counts = new Map<string, number>();
  if (shown.length > 0) {
    // Counted through row-level security: what the operator, an outsider, can see.
    const r = schema.repositories;
    const counted = await tx
      .select({ orgId: r.orgId, n: sql<number>`count(*)::int` })
      .from(r)
      .where(
        and(
          inArray(
            r.orgId,
            shown.map((row) => row.id),
          ),
          eq(r.visibility, 'public'),
          eq(r.kind, 'knowledge'),
          eq(r.status, 'active'),
        ),
      )
      .groupBy(r.orgId);
    for (const row of counted) counts.set(row.orgId, Number(row.n));
  }
  return {
    more: rows.length > page.limit,
    rows: shown.map((row) => {
      const status = row.status ?? 'none';
      return {
        organisation: {
          id: row.id,
          name: row.name,
          slug: row.slug,
          ...(row.logo ? { logo: row.logo } : {}),
          ...(row.industryCode ? { industryCode: row.industryCode } : {}),
          publisherStatus: status,
          ...(row.publisherBio ? { publisherBio: row.publisherBio } : {}),
          createdAt: new Date(row.createdAt).toISOString(),
        },
        status,
        ...(row.reason ? { reason: row.reason } : {}),
        ...(status === 'suspended' ? {} : { publicRepositories: counts.get(row.id) ?? 0 }),
        isOperator: row.isOperator === true,
        ...(row.updatedBy ? { statusChangedAt: new Date(row.updatedAt!).toISOString() } : {}),
      };
    }),
  };
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Every organisation, by name, with its publisher status and how many public playbooks it shows,
 * a page at a time (C9 listPublishers). Operators only; anyone else gets NOT_FOUND.
 */
export const listPublishers = defineService<
  ListPublishersInput,
  PlatformResource,
  OperatorPage<Publisher>
>({
  action: 'operator.curate-publishers',
  resourceKind: 'publisher',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      orgId: { type: 'string', minLength: 1, maxLength: 100 },
      status: { enum: [...PUBLISHER_STATUSES] },
      q: { type: 'string', maxLength: 200 },
      cursor: { type: 'string', maxLength: 200 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: (tx) => operatorConsole(tx, 'publisher', 'publishers'),
  act: async ({ tx, input }) => {
    const after = decodeCursor(input.cursor, (v) =>
      typeof v.offset === 'number' && Number.isInteger(v.offset) && v.offset >= 0
        ? v.offset
        : undefined,
    );
    const limit = input.limit ?? 50;
    const offset = after ?? 0;
    const words = input.q?.trim();
    const conditions: SQL[] = [];
    if (input.orgId) conditions.push(eq(o.id, input.orgId));
    if (input.status === 'none')
      conditions.push(sql`coalesce(${p.publisherStatus}, 'none') = 'none'`);
    else if (input.status) conditions.push(eq(p.publisherStatus, input.status));
    if (words) {
      const pattern = `%${escapeLike(words)}%`;
      conditions.push(or(ilike(o.name, pattern), ilike(o.slug, pattern))!);
    }
    const { rows, more } = await readPublishers(
      tx,
      conditions.length > 0 ? and(...conditions) : undefined,
      { offset, limit },
    );
    return more
      ? { items: rows, nextCursor: encodeCursor({ offset: offset + limit }) }
      : { items: rows };
  },
  auditDetails: (output) => ({ count: output.items.length }),
});

interface OrganisationTarget {
  kind: 'organisation';
  id: string;
  orgId: string;
}

/** Loads an organisation an operator acts on, through row-level security (operators read all). */
export async function loadTargetOrganisation(
  tx: Transaction,
  orgId: string,
): Promise<OrganisationTarget | null> {
  const [row] = await tx.select({ id: o.id }).from(o).where(eq(o.id, orgId)).limit(1);
  return row ? { kind: 'organisation', id: row.id, orgId: row.id } : null;
}

/**
 * Verifies, features or suspends a publisher, or clears its status (C9 setPublisherStatus).
 * Operators only, and never for their own organisation (C7 rule 11). Takes effect at once:
 * suspending hides every repository of the organisation outside it.
 */
export const setPublisherStatus = defineService<
  SetPublisherStatusInput,
  OrganisationTarget,
  Publisher
>({
  action: 'operator.curate-publishers',
  resourceKind: 'organisation',
  input: {
    type: 'object',
    required: ['orgId', 'status'],
    additionalProperties: false,
    properties: {
      orgId: { type: 'string', minLength: 1, maxLength: 100 },
      status: { enum: [...PUBLISHER_STATUSES] },
      reason: { type: 'string', maxLength: 1000 },
    },
  },
  load: (tx, input) => loadTargetOrganisation(tx, input.orgId),
  act: async ({ tx, actor, input }) => {
    if (input.orgId === actor.orgId)
      throw new HubError('FORBIDDEN', {
        message:
          'An operator organisation cannot change its own publisher status. Ask another operator.',
      });
    const [previous] = await tx
      .select({ status: p.publisherStatus })
      .from(p)
      .where(eq(p.orgId, input.orgId))
      .limit(1);
    const values = {
      publisherStatus: input.status,
      publisherStatusReason: input.reason?.trim() || null,
      updatedBy: actor.kind === 'user' ? actor.id : null,
      updatedAt: new Date().toISOString(),
    };
    await tx
      .insert(p)
      .values({ orgId: input.orgId, ...values })
      .onConflictDoUpdate({ target: p.orgId, set: values });
    await recordPlatformAudit(tx, actor, {
      action: 'operator.curate-publishers',
      resourceKind: 'organisation',
      resourceId: input.orgId,
      details: { status: input.status, previous: previous?.status ?? 'none' },
    });
    const { rows } = await readPublishers(tx, eq(o.id, input.orgId), { offset: 0, limit: 1 });
    return rows[0]!;
  },
  auditDetails: (output) => ({ status: output.status }),
});
