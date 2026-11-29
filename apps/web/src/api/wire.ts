/**
 * Shaping service results for the wire. Services return the versioning rules/provenance shapes that
 * sometimes hold null where the API contract leaves a field out; `conform` drops those nulls by the
 * response schema, so the JSON matches the document. `paged` turns a full list into an API page
 * with a cursor.
 */
import { PlaybookError, validationError } from '@playbook/contracts';
import { deref, type Schema } from './openapi';

function allowsNull(schema: Schema | undefined): boolean {
  if (!schema) return true;
  const s = deref<Schema>(schema);
  if (!s || Object.keys(s).length === 0) return true;
  const type = s.type;
  if (type === 'null' || (Array.isArray(type) && type.includes('null'))) return true;
  for (const key of ['oneOf', 'anyOf'] as const) {
    const branches = s[key] as Schema[] | undefined;
    if (branches?.some((b) => allowsNull(b))) return true;
  }
  return false;
}

/** The object properties a schema describes, through $ref, allOf and nullable oneOf. */
function propertiesOf(schema: Schema | undefined): Record<string, Schema> | undefined {
  if (!schema) return undefined;
  const s = deref<Schema>(schema);
  if (!s) return undefined;
  let out = s.properties as Record<string, Schema> | undefined;
  for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
    for (const branch of (s[key] as Schema[] | undefined) ?? []) {
      const inner = propertiesOf(branch);
      if (inner) out = { ...(out ?? {}), ...inner };
    }
  }
  return out;
}

function itemsOf(schema: Schema | undefined): Schema | undefined {
  if (!schema) return undefined;
  const s = deref<Schema>(schema);
  if (!s) return undefined;
  if (s.items) return s.items as Schema;
  for (const key of ['allOf', 'oneOf', 'anyOf'] as const)
    for (const branch of (s[key] as Schema[] | undefined) ?? []) {
      const inner = itemsOf(branch);
      if (inner) return inner;
    }
  return undefined;
}

/**
 * The value with every null the schema does not allow left out, recursively. Fields the schema does
 * not describe are kept (objects allow more properties) but lose their nulls too.
 */
export function conform(value: unknown, schema?: Schema): unknown {
  if (value === null) return allowsNull(schema) && schema !== undefined ? null : undefined;
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    const items = itemsOf(schema);
    return value.map((v) => conform(v, items) ?? null);
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return value;
  const properties = propertiesOf(schema) ?? {};
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    const shaped = conform(inner, properties[key]);
    if (shaped !== undefined) out[key] = shaped;
  }
  return out;
}

interface Cursor {
  offset: number;
}

function decodeOffset(cursor: unknown): number {
  if (cursor === undefined) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8')) as Cursor;
    if (Number.isInteger(parsed.offset) && parsed.offset >= 0) return parsed.offset;
  } catch {
    // Falls through to the error below.
  }
  throw validationError([
    {
      field: '/cursor',
      code: 'invalid',
      message: 'This page link is not valid. Start again from the first page.',
    },
  ]);
}

/** Default and largest page size (limit). */
export const DEFAULT_PAGE_SIZE = 50;

/** One page of a full list: `{ items, nextCursor? }`, the cursor being an opaque offset. */
export function paged<T>(
  items: readonly T[],
  query: { cursor?: unknown; limit?: unknown },
): { items: T[]; nextCursor?: string } {
  const offset = decodeOffset(query.cursor);
  const limit = typeof query.limit === 'number' ? query.limit : DEFAULT_PAGE_SIZE;
  const page = items.slice(offset, offset + limit);
  const next = offset + limit;
  return next < items.length
    ? {
        items: page,
        nextCursor: Buffer.from(JSON.stringify({ offset: next })).toString('base64url'),
      }
    : { items: page };
}

/** NOT_FOUND unless the organisation in the path is the one the caller acts in. */
export function sameOrganisation(pathOrgId: unknown, actorOrgId: string): void {
  if (pathOrgId !== actorOrgId) throw new PlaybookError('NOT_FOUND');
}
