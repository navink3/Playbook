/**
 * The industry list (C2), read from the industries table rather than the contract file, so an
 * industry an operator adds is used at once with no code change. Operators add and change
 * industries with upsertIndustry (C7 operator.manage-industries); every actor reads the list.
 * A company's own industry is organization_settings.industry_code, chosen on the Organisation
 * settings screen (WP-07); industryOf is the read side, under the C7 organisation-directory rule.
 */
import { asc, eq, gt } from 'drizzle-orm';
import { PATTERNS, validationError, type Actor, type ValidationIssue } from '@hub/contracts';
import { schema, withActor, type Database, type Transaction } from '@hub/db';
import { canSeeOrganization, type AccessResource } from '../access/index.js';
import { recordPlatformAudit } from '../operators/access.js';
import { defineService, inputSchema } from '../service/index.js';

/** Whether an industry can still be chosen. Deprecated industries stay readable. */
export const INDUSTRY_STATUSES = ['active', 'deprecated'] as const;
export type IndustryStatus = (typeof INDUSTRY_STATUSES)[number];

/** One industry: a sector (no parent) or a sub-industry of one (C9 Industry, plus its status). */
export interface Industry {
  code: string;
  label: string;
  parent?: string;
  description?: string;
  status: IndustryStatus;
}

/** A page of results. `nextCursor` is absent on the last page. */
export interface IndustryPage<T> {
  items: T[];
  nextCursor?: string;
}

type IndustryRow = typeof schema.industries.$inferSelect;

function toIndustry(row: IndustryRow): Industry {
  return {
    code: row.code,
    label: row.label,
    ...(row.parentCode ? { parent: row.parentCode } : {}),
    ...(row.description ? { description: row.description } : {}),
    status: row.status,
  };
}

/** Every industry as stored now, by code, read in the caller's transaction. */
export async function readIndustries(
  tx: Transaction,
  options: { includeDeprecated?: boolean } = {},
): Promise<Industry[]> {
  const rows = await tx.select().from(schema.industries).orderBy(asc(schema.industries.code));
  return rows.filter((row) => options.includeDeprecated || row.status === 'active').map(toIndustry);
}

/** One industry by code, or null when there is none. */
export async function readIndustry(tx: Transaction, code: string): Promise<Industry | null> {
  const [row] = await tx
    .select()
    .from(schema.industries)
    .where(eq(schema.industries.code, code))
    .limit(1);
  return row ? toIndustry(row) : null;
}

/**
 * An industry's code followed by the codes of its parent sector (and any further ancestors an
 * operator has added), nearest first. Unknown codes give just themselves.
 */
export async function industryLineage(tx: Transaction, code: string): Promise<string[]> {
  const rows = await tx
    .select({ code: schema.industries.code, parentCode: schema.industries.parentCode })
    .from(schema.industries);
  const parentOf = new Map(rows.map((r) => [r.code, r.parentCode]));
  const lineage = [code];
  for (let next = parentOf.get(code); next && !lineage.includes(next); next = parentOf.get(next))
    lineage.push(next);
  return lineage;
}

// ------------------------------------------------------------ list

export interface ListIndustriesInput {
  cursor?: string;
  limit?: number;
  /** Also list deprecated industries (for operators maintaining the list). */
  includeDeprecated?: boolean;
}

const parseList = inputSchema<ListIndustriesInput>({
  type: 'object',
  additionalProperties: false,
  properties: {
    cursor: { type: 'string', maxLength: 200 },
    limit: { type: 'integer', minimum: 1, maximum: 200 },
    includeDeprecated: { type: 'boolean' },
  },
});

/** Opaque page cursors: base64url JSON of the last code. A cursor that does not decode is VALIDATION_FAILED. */
export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor<T>(
  cursor: string | undefined,
  check: (value: unknown) => value is T,
): T | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (check(value)) return value;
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

const isCodeCursor = (value: unknown): value is { code: string } =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { code?: unknown }).code === 'string';

/**
 * The industry list, by code, a page at a time (C9 listIndustries). Platform data is readable by
 * every signed-in actor and is not tenant content, so this takes no C7 matrix action and is not
 * audited, like the type registry (WP-02). It still reads as the actor, through withActor.
 */
export async function listIndustries(
  db: Database,
  actor: Actor,
  raw: unknown = {},
): Promise<IndustryPage<Industry>> {
  const input = parseList(raw ?? {});
  const after = decodeCursor(input.cursor, isCodeCursor);
  const limit = input.limit ?? 50;
  return withActor(db, actor, async (tx) => {
    const rows = await tx
      .select()
      .from(schema.industries)
      .where(after ? gt(schema.industries.code, after.code) : undefined)
      .orderBy(asc(schema.industries.code));
    const shown = rows.filter((row) => input.includeDeprecated || row.status === 'active');
    const items = shown.slice(0, limit).map(toIndustry);
    const last = items[items.length - 1];
    return shown.length > limit && last
      ? { items, nextCursor: encodeCursor({ code: last.code }) }
      : { items };
  });
}

// ------------------------------------------------------------ add or change (operators)

export interface UpsertIndustryInput {
  code: string;
  label: string;
  /** The parent sector's code. Absent: the industry is a sector. */
  parent?: string;
  description?: string;
  /** Absent: active. */
  status?: IndustryStatus;
}

/** An industry as the resource of operator.manage-industries: platform data, no organisation. */
export interface IndustryResource extends AccessResource {
  kind: 'industry';
  orgId: null;
}

/** Problems with an industry's parent: it must exist, and must not be the industry or under it. */
async function parentIssues(
  tx: Transaction,
  code: string,
  parent: string | undefined,
): Promise<ValidationIssue[]> {
  if (parent === undefined) return [];
  if (parent === code)
    return [
      {
        field: '/parent',
        code: 'invalid-reference',
        message: 'An industry cannot be its own parent. Choose a sector.',
      },
    ];
  if (!(await readIndustry(tx, parent)))
    return [
      {
        field: '/parent',
        code: 'invalid-reference',
        message: 'This parent is not in the industry list. Add the sector first.',
      },
    ];
  if ((await industryLineage(tx, parent)).includes(code))
    return [
      {
        field: '/parent',
        code: 'invalid-reference',
        message: 'This parent sits under this industry already. Choose a sector above it.',
      },
    ];
  return [];
}

/**
 * Adds an industry to the list, or changes one, as data (C9 upsertIndustry). Operators only
 * (operator.manage-industries); agents never. The body replaces the stored industry: a parent or
 * description left out is cleared, and a status left out is active. Takes effect at once: the
 * next call to any service that reads the list sees it.
 */
export const upsertIndustry = defineService<UpsertIndustryInput, IndustryResource, Industry>({
  action: 'operator.manage-industries',
  resourceKind: 'industry',
  input: {
    type: 'object',
    required: ['code', 'label'],
    additionalProperties: false,
    properties: {
      code: { type: 'string', minLength: 1, maxLength: 100, pattern: PATTERNS.industryCode },
      label: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' },
      parent: { type: 'string', minLength: 1, maxLength: 100, pattern: PATTERNS.industryCode },
      description: { type: 'string', maxLength: 2000 },
      status: { enum: [...INDUSTRY_STATUSES] },
    },
  },
  load: async (_tx, input) => ({ kind: 'industry', id: input.code, orgId: null }),
  act: async ({ tx, actor, input }) => {
    const issues = await parentIssues(tx, input.code, input.parent);
    if (issues.length > 0) throw validationError(issues);
    const values = {
      label: input.label.trim(),
      parentCode: input.parent ?? null,
      description: input.description?.trim() || null,
      status: input.status ?? 'active',
    };
    const [row] = await tx
      .insert(schema.industries)
      .values({ code: input.code, ...values })
      .onConflictDoUpdate({ target: schema.industries.code, set: values })
      .returning();
    // The platform-level row the operator console's audit viewer shows (change request 035).
    await recordPlatformAudit(tx, actor, {
      action: 'operator.manage-industries',
      resourceKind: 'industry',
      resourceId: input.code,
      details: { status: values.status },
    });
    return toIndustry(row!);
  },
  auditDetails: (output) => ({ code: output.code, status: output.status }),
});

// ------------------------------------------------------------ a company's industry

/**
 * The industry an organisation chose (organization_settings.industry_code), read in the caller's
 * transaction. Null when it has chosen none, or when the actor cannot see the organisation under
 * the C7 organisation-directory rule (members, organisations in a group with it, readers of one
 * of its releases), so an organisation outside that learns nothing, not even that it exists.
 * Operators read organisations through row-level security to curate publishers; they are held
 * to the directory rule here like everyone else.
 */
export async function industryOf(tx: Transaction, orgId: string): Promise<Industry | null> {
  if (!(await canSeeOrganization(tx, orgId))) return null;
  const [settings] = await tx
    .select({ industryCode: schema.organizationSettings.industryCode })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId))
    .limit(1);
  const code = settings?.industryCode;
  if (!code) return null;
  // An industry later removed from the table still shows by its code.
  return (await readIndustry(tx, code)) ?? { code, label: code, status: 'deprecated' };
}
