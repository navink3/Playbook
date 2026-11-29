/**
 * The missing-information list and the relationships, computed from the brain's main version when
 * read. Nothing here is stored. Both are pure: the services read the version and its provenance.
 */
import {
  validationError,
  type Entry,
  type EntryProvenance,
  type EntryTypeDefinition,
} from '@playbook/contracts';
import type { TypeRegistry } from '@playbook/ontology';
import { entryTitle } from '@playbook/vcs';
import {
  BRAIN_EXPECTED_TYPES,
  BRAIN_PROFILE_TYPE,
  BRAIN_RELATIONSHIP_TYPE,
  type MissingItem,
  type Relationship,
} from './model.js';

/** Required means present and not empty; an empty value is the same as no value. */
export function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * The required top-level fields an entry leaves empty, judged by the latest version of its type,
 * so a field a newer type version made required shows as missing on entries saved before it.
 */
export function emptyRequiredFields(
  registry: TypeRegistry,
  entry: Entry,
): EntryTypeDefinition['fields'] {
  const def = registry.latestType(entry.typeId);
  if (!def) return [];
  return def.fields.filter((f) => f.required && isEmptyValue(entry.data[f.key]));
}

/** Whether the profile exists and none of its required fields is empty. */
export function isProfileComplete(registry: TypeRegistry, entries: readonly Entry[]): boolean {
  const profile = entries.find((e) => e.typeId === BRAIN_PROFILE_TYPE);
  return profile !== undefined && emptyRequiredFields(registry, profile).length === 0;
}

/** An item with the key it is ordered by. */
interface Ranked<T> {
  sortKey: string;
  item: T;
}

const SEPARATOR = '\u0000';
const sortKeyOf = (...parts: (string | number)[]) =>
  parts.map((p) => (typeof p === 'number' ? String(p).padStart(4, '0') : p)).join(SEPARATOR);

function lowerTitle(registry: TypeRegistry, entry: Entry): string {
  return entryTitle(registry, entry).toLocaleLowerCase('en-GB');
}

function noEntriesReason(def: EntryTypeDefinition): string {
  return def.singleton
    ? `There is no ${def.label.toLowerCase()} yet.`
    : `No ${def.pluralLabel.toLowerCase()} have been added yet.`;
}

/**
 * Everything the brain is still missing, in order: expected types with no entry
 * (BRAIN_EXPECTED_TYPES), required fields left empty, and facts whose basis is an assumption,
 * to confirm.
 */
export function missingInformation(
  registry: TypeRegistry,
  entries: readonly Entry[],
  provenance: Readonly<Record<string, EntryProvenance>>,
): Ranked<MissingItem>[] {
  const out: Ranked<MissingItem>[] = [];
  const present = new Set(entries.map((e) => e.typeId));

  BRAIN_EXPECTED_TYPES.forEach((typeId, i) => {
    const def = registry.latestType(typeId);
    if (!def || present.has(typeId)) return;
    out.push({
      sortKey: sortKeyOf(1, i),
      item: {
        key: `type:${typeId}`,
        label: def.singleton ? def.label : def.pluralLabel,
        reason: noEntriesReason(def),
        kind: 'no-entries',
        typeId,
      },
    });
  });

  for (const entry of entries) {
    const title = entryTitle(registry, entry);
    for (const field of emptyRequiredFields(registry, entry))
      out.push({
        sortKey: sortKeyOf(2, lowerTitle(registry, entry), entry.id, field.key),
        item: {
          key: `field:${entry.id}:${field.key}`,
          label: `${title}: ${field.label}`,
          reason: 'This is needed but has not been filled in.',
          kind: 'required-field',
          typeId: entry.typeId,
          entryId: entry.id,
          field: field.key,
        },
      });
    if (provenance[entry.id]?.basis === 'assumption')
      out.push({
        sortKey: sortKeyOf(3, lowerTitle(registry, entry), entry.id),
        item: {
          key: `confirm:${entry.id}`,
          label: title,
          reason: 'This is an assumption. Confirm it, or link it to company data.',
          kind: 'assumption',
          typeId: entry.typeId,
          entryId: entry.id,
        },
      });
  }
  return out.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
}

function referencedId(value: unknown): string | null {
  return value !== null &&
    typeof value === 'object' &&
    typeof (value as { entryId?: unknown }).entryId === 'string'
    ? (value as { entryId: string }).entryId
    : null;
}

/** The typed relationships between entries (hub.company.relationship), by from, kind and to. */
export function relationshipsOf(
  registry: TypeRegistry,
  entries: readonly Entry[],
  filter?: { entryId?: string },
): Ranked<Relationship>[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const out: Ranked<Relationship>[] = [];
  for (const entry of entries) {
    if (entry.typeId !== BRAIN_RELATIONSHIP_TYPE) continue;
    const from = referencedId(entry.data.from);
    const to = referencedId(entry.data.to);
    const kind = entry.data.relationKind;
    if (!from || !to || typeof kind !== 'string') continue;
    if (filter?.entryId && filter.entryId !== from && filter.entryId !== to) continue;
    const fromEntry = byId.get(from);
    const toEntry = byId.get(to);
    const fromTitle = fromEntry ? entryTitle(registry, fromEntry) : undefined;
    const toTitle = toEntry ? entryTitle(registry, toEntry) : undefined;
    out.push({
      sortKey: sortKeyOf(
        (fromTitle ?? '').toLocaleLowerCase('en-GB'),
        kind,
        (toTitle ?? '').toLocaleLowerCase('en-GB'),
        entry.id,
      ),
      item: {
        id: entry.id,
        from,
        to,
        kind,
        name: entryTitle(registry, entry),
        ...(fromTitle !== undefined ? { fromTitle } : {}),
        ...(toTitle !== undefined ? { toTitle } : {}),
      },
    });
  }
  return out.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
}

/**
 * One page of a ranked list. The cursor is the sort key of the page's last item, so an item that
 * appears or goes between pages neither repeats nor pushes another off a page.
 */
export function pageOf<T>(
  ranked: readonly Ranked<T>[],
  cursor: string | undefined,
  limit: number,
): { items: T[]; nextCursor?: string } {
  let after: string | undefined;
  if (cursor !== undefined) {
    try {
      const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (
        decoded !== null &&
        typeof decoded === 'object' &&
        typeof (decoded as { after?: unknown }).after === 'string'
      )
        after = (decoded as { after: string }).after;
    } catch {
      // reported below
    }
    if (after === undefined)
      throw validationError([
        {
          field: '/cursor',
          code: 'invalid',
          message: 'This is not valid. Start again from the first page.',
        },
      ]);
  }
  const rest = after === undefined ? ranked : ranked.filter((r) => r.sortKey > after);
  const page = rest.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => r.item),
    ...(rest.length > limit && last
      ? { nextCursor: Buffer.from(JSON.stringify({ after: last.sortKey })).toString('base64url') }
      : {}),
  };
}
