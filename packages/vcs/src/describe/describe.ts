/**
 * Plain-language descriptions of changes, for executives: the type label, the entry's title and the
 * labels of the fields that changed, e.g. 'Changed "Price review" (Process): Owner, Steps.' Never a
 * field path, an identity or a word from standard BANNED_TERMS.
 */
import type { EntryChange, EntryObject, EntryTypeDefinition } from '@playbook/contracts';
import type { TypeRegistry } from '@playbook/ontology';
import { defaultTitleOf } from '../diff/compare-trees.js';
import { fieldKeyOf, fieldOf } from '../diff/values.js';

const TITLE_MAX_LENGTH = 80;
const CHANGE_ORDER: Record<EntryChange['change'], number> = { added: 0, changed: 1, removed: 2 };

/** The type version, or failing that the latest version of the type id. */
function typeDefinition(
  registry: TypeRegistry,
  typeId: string,
  version?: number,
): EntryTypeDefinition | undefined {
  return (
    (version !== undefined ? registry.getType({ id: typeId, version }) : undefined) ??
    registry.latestType(typeId)
  );
}

/** An entry's title: its type's title field, or `name` or `title` when the type is unknown. */
export function entryTitle(registry: TypeRegistry, entry: EntryObject): string {
  const def = typeDefinition(registry, entry.typeId, entry.typeVersion);
  if (def) {
    const value = fieldOf(entry, def.titleField);
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return defaultTitleOf(entry);
}

/** "ownerRole" becomes "Owner role": used only for a field no version of the type defines. */
function humanise(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.length > 0 ? words[0]!.toUpperCase() + words.slice(1) : 'Another field';
}

function fieldLabel(
  registry: TypeRegistry,
  typeId: string,
  version: number | undefined,
  key: string,
) {
  const exact = typeDefinition(registry, typeId, version);
  const found = exact?.fields.find((f) => f.key === key);
  if (found) return found.label;
  for (const v of registry.typeVersions(typeId).reverse()) {
    const field = registry.getType({ id: typeId, version: v })?.fields.find((f) => f.key === key);
    if (field) return field.label;
  }
  return humanise(key);
}

function fieldOrder(registry: TypeRegistry, typeId: string, version: number | undefined) {
  const keys = typeDefinition(registry, typeId, version)?.fields.map((f) => f.key) ?? [];
  return (key: string) => {
    const i = keys.indexOf(key);
    return i < 0 ? keys.length : i;
  };
}

function cleanTitle(title: string): string {
  const flat = title.replace(/\s+/g, ' ').replace(/"/g, "'").trim();
  return flat.length > TITLE_MAX_LENGTH
    ? `${flat.slice(0, TITLE_MAX_LENGTH - 1).trimEnd()}…`
    : flat;
}

function typeLabelOf(registry: TypeRegistry, change: EntryChange): string {
  return typeDefinition(registry, change.typeId, change.typeVersionChanged?.to)?.label ?? 'Entry';
}

/** One sentence (or two, when the entry's type version also changed) for one entry change. */
function describeOne(registry: TypeRegistry, change: EntryChange): string {
  const typeLabel = typeLabelOf(registry, change);
  const title = cleanTitle(change.title);
  const subject = title ? `"${title}" (${typeLabel})` : `an untitled entry (${typeLabel})`;
  if (change.change === 'added') return `Added ${subject}.`;
  if (change.change === 'removed') return `Removed ${subject}.`;

  const version = change.typeVersionChanged?.to;
  const order = fieldOrder(registry, change.typeId, version);
  const keys = [...new Set(change.fields.map((f) => fieldKeyOf(f.path)))].sort(
    (a, b) => order(a) - order(b) || (a < b ? -1 : a > b ? 1 : 0),
  );
  const labels = keys.map((key) => fieldLabel(registry, change.typeId, version, key));
  const list = labels.join(labels.some((l) => l.includes(',')) ? '; ' : ', ');
  const typeNote = change.typeVersionChanged
    ? `it now uses version ${change.typeVersionChanged.to} of the ${typeLabel} type, instead of version ${change.typeVersionChanged.from}.`
    : '';
  if (labels.length === 0) return `Changed ${subject}: ${typeNote || 'its kind of entry.'}`;
  const sentence = `Changed ${subject}: ${list}.`;
  return typeNote ? `${sentence} ${typeNote[0]!.toUpperCase()}${typeNote.slice(1)}` : sentence;
}

/**
 * Plain-language sentences, one per entry change: added entries first, then changed, then
 * removed; within each, by type label, then title. The same changes always give the same text.
 */
export function describeChanges(changes: readonly EntryChange[], registry: TypeRegistry): string[] {
  const keyed = changes.map((change) => ({
    change,
    typeLabel: typeLabelOf(registry, change),
    title: cleanTitle(change.title),
  }));
  keyed.sort(
    (a, b) =>
      CHANGE_ORDER[a.change.change] - CHANGE_ORDER[b.change.change] ||
      compareText(a.typeLabel, b.typeLabel) ||
      compareText(a.title, b.title) ||
      compareText(a.change.entryId, b.change.entryId),
  );
  return keyed.map(({ change }) => describeOne(registry, change));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
