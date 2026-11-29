/**
 * Screen words for history and compare: what kind of version something is, field and type labels
 * from the entry types, and how a version is named in a list. Pure functions, no data access.
 */
import {
  TERMS,
  type Actor,
  type CommitKind,
  type EntryTypeDefinition,
  type FieldDefinition,
} from '@playbook/contracts';

/** How each kind of version is described on screen. A plain save has no label of its own. */
export const VERSION_KIND_LABELS: Record<CommitKind, string> = {
  edit: 'Saved',
  initial: 'Repository created',
  merge: 'Changes accepted',
  fork: `${TERMS.fork.label} created`,
  'update-from-source': TERMS.update.label,
  contribution: TERMS.contribution.label,
  import: 'Imported',
};

/** Entry types by id, for looking up labels. */
export type TypeIndex = ReadonlyMap<string, EntryTypeDefinition>;

export function typeIndex(types: readonly EntryTypeDefinition[]): TypeIndex {
  return new Map(types.map((t) => [t.id, t]));
}

/** The type's label, or "Entry" for a type this screen does not know. */
export function typeLabel(types: TypeIndex, typeId: string): string {
  return types.get(typeId)?.label ?? TERMS.entry.label;
}

/** The plural label of a type, or "Entries". */
export function typePluralLabel(types: TypeIndex, typeId: string): string {
  return types.get(typeId)?.pluralLabel ?? TERMS.entry.plural;
}

/** The top-level field key named by a field path such as /steps (JSON Pointer, RFC 6901). */
export function fieldKeyOf(path: string): string {
  const segment = path.startsWith('/') ? path.slice(1).split('/')[0]! : path;
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** A field key in words: "ownerRole" becomes "Owner role". */
export function keyInWords(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Unnamed field';
}

/** The definition of a field in a type, when the type defines it. */
export function fieldDefinition(
  type: EntryTypeDefinition | undefined,
  key: string,
): FieldDefinition | undefined {
  return type?.fields.find((f) => f.key === key);
}

/** The label of a field, or its key in words when the type does not define it. */
export function fieldLabel(type: EntryTypeDefinition | undefined, key: string): string {
  return fieldDefinition(type, key)?.label ?? keyInWords(key);
}

/** Orders field changes as the type defines its fields, unknown fields last by key. */
export function byFieldOrder<T extends { path: string }>(
  type: EntryTypeDefinition | undefined,
  changes: readonly T[],
): T[] {
  const order = new Map((type?.fields ?? []).map((f, i) => [f.key, i]));
  const rank = (c: T) => order.get(fieldKeyOf(c.path)) ?? Number.MAX_SAFE_INTEGER;
  return [...changes].sort(
    (a, b) => rank(a) - rank(b) || fieldKeyOf(a.path).localeCompare(fieldKeyOf(b.path)),
  );
}

/** Words for an entry change. */
export const CHANGE_LABELS = {
  added: 'Added',
  changed: 'Changed',
  removed: 'Removed',
} as const;

/**
 * Names people and agents. Members of the organisation that owns the repository are shown by
 * name; anyone the reader cannot look up is described instead.
 */
export function actorNamer(
  names: ReadonlyMap<string, string>,
  options: { insider: boolean },
): (actor: Actor) => string {
  const person = (id: string) =>
    names.get(id) ??
    (options.insider ? 'A former member' : 'A member of the publishing organisation');
  return (actor) => {
    if (actor.kind === 'system') return 'Playbook';
    if (actor.kind === 'agent')
      return actor.onBehalfOf
        ? `${TERMS.agent.label} working for ${person(actor.onBehalfOf)}`
        : TERMS.agent.label;
    return person(actor.id);
  };
}

/** A version's place in history, shown as a release badge or its kind. */
export function versionBadgeLabel(version: { kind: CommitKind; releaseVersion?: string }): string {
  if (version.releaseVersion) return `${TERMS.release.label} ${version.releaseVersion}`;
  return VERSION_KIND_LABELS[version.kind];
}

/** Shortens text to at most `max` characters, at a word boundary where possible. */
export function shorten(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
