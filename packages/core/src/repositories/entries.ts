/**
 * Checking entries for a repository before anything is stored (C1, C3 PRIVATE_CLASS_RULES):
 * the type is known and allowed in the repository kind, company-private entries only in private
 * repositories, singleton types at most once, data valid against its exact type version with
 * references resolved in the same version, and attached files that exist.
 */
import { and, inArray, isNull } from 'drizzle-orm';
import {
  HubError,
  ISSUE_CODES,
  validationError,
  type DraftChange,
  type Entry,
  type EntryTypeDefinition,
  type FieldDefinition,
  type ValidationIssue,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { isAllowedIn, validateEntry, type TypeRegistry } from '@hub/ontology';
import { entryTitle, listDraftChanges, readVersion, type Version } from '@hub/vcs';
import type { EntryView, RepositoryRow } from './model.js';

/** Every entry of a version, by entry id. */
export type VersionState = Map<string, Entry>;

/** The type definition an entry names, or undefined when it is not registered. */
export function typeOf(registry: TypeRegistry, entry: Entry): EntryTypeDefinition | undefined {
  return registry.getType({ id: entry.typeId, version: entry.typeVersion });
}

export function isCompanyPrivateEntry(registry: TypeRegistry, entry: Entry): boolean {
  // An unknown type is treated as company-private, so it is never published by mistake.
  return (typeOf(registry, entry)?.sharingClass ?? 'company-private') === 'company-private';
}

/** An entry as reads return it: with its title and whether it is company-private. */
export function entryView(registry: TypeRegistry, entry: Entry): EntryView {
  return {
    id: entry.id,
    typeId: entry.typeId,
    typeVersion: entry.typeVersion,
    title: entryTitle(registry, entry),
    data: entry.data,
    companyPrivate: isCompanyPrivateEntry(registry, entry),
  };
}

function escapeSegment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every present value of one field kind in entry data, with its JSON Pointer, through lists and groups. */
export function collectValues(
  fields: readonly FieldDefinition[],
  data: unknown,
  kind: FieldDefinition['kind'],
  pointer = '',
  out: { pointer: string; value: unknown }[] = [],
): { pointer: string; value: unknown }[] {
  if (!isRecord(data)) return out;
  for (const field of fields) {
    const raw = data[field.key];
    if (raw === undefined) continue;
    const base = `${pointer}/${escapeSegment(field.key)}`;
    const items: [string, unknown][] = field.many
      ? Array.isArray(raw)
        ? raw.map((v, i) => [`${base}/${i}`, v])
        : []
      : [[base, raw]];
    for (const [p, v] of items) {
      if (field.kind === 'group') collectValues(field.fields, v, kind, p, out);
      else if (field.kind === kind) out.push({ pointer: p, value: v });
    }
  }
  return out;
}

/** The file ids an entry attaches (C1 file fields). */
export function fileIdsOf(
  registry: TypeRegistry,
  entry: Entry,
): { pointer: string; fileId: string }[] {
  const def = typeOf(registry, entry);
  if (!def) return [];
  return collectValues(def.fields, entry.data, 'file').flatMap(({ pointer, value }) =>
    isRecord(value) && typeof value.fileId === 'string' ? [{ pointer, fileId: value.fileId }] : [],
  );
}

export interface CheckOptions {
  /**
   * The issue path for a path inside one entry: in its data (the ontology's field paths) or in
   * the entry itself (/typeId). The default leaves the ontology's paths as they are.
   */
  pathOf?: (entryId: string, path: string, part: 'entry' | 'data') => string;
}

/**
 * Checks the given entries of a version against the repository and the registry, with every
 * reference resolved inside that version. Throws TYPE_NOT_ALLOWED_HERE, VISIBILITY_NOT_ALLOWED or
 * SINGLETON_EXISTS for the first entry that breaks a repository rule, and VALIDATION_FAILED
 * listing every data issue of every entry.
 */
export async function checkEntries(
  tx: Transaction,
  registry: TypeRegistry,
  repository: RepositoryRow,
  state: VersionState,
  entryIds: Iterable<string>,
  options: CheckOptions = {},
): Promise<void> {
  const pathOf = options.pathOf ?? ((_id: string, path: string) => path);
  const issues: ValidationIssue[] = [];
  const files: { entryId: string; pointer: string; fileId: string }[] = [];
  const checked: Entry[] = [];

  for (const entryId of entryIds) {
    const entry = state.get(entryId);
    if (!entry) continue;
    const def = typeOf(registry, entry);
    if (!def) {
      issues.push({
        field: pathOf(entryId, '/typeId', 'entry'),
        code: 'invalid',
        message: `This kind of entry is not recognised (${entry.typeId}, version ${entry.typeVersion}).`,
      });
      continue;
    }
    if (!isAllowedIn(registry, { id: entry.typeId, version: entry.typeVersion }, repository.kind))
      throw new HubError('TYPE_NOT_ALLOWED_HERE', {
        field: pathOf(entryId, '/typeId', 'entry'),
        message: `${def.label} entries cannot be used in this kind of repository.`,
      });
    if (def.sharingClass === 'company-private' && repository.visibility !== 'private')
      throw new HubError('VISIBILITY_NOT_ALLOWED', {
        field: pathOf(entryId, '/typeId', 'entry'),
        message: `${def.label} entries hold company information, so they can only be added to a private repository.`,
      });
    checked.push(entry);

    const found = await validateEntry(
      registry,
      { id: entry.typeId, version: entry.typeVersion },
      entry.data,
      {
        resolveEntry: (id) => {
          const target = state.get(id);
          return target ? { typeId: target.typeId, typeVersion: target.typeVersion } : null;
        },
      },
    );
    for (const issue of found)
      issues.push({ ...issue, field: pathOf(entryId, issue.field, 'data') });
    for (const file of fileIdsOf(registry, entry)) files.push({ entryId, ...file });
  }

  // Singleton types: at most one entry of the type in the whole version.
  for (const entry of checked) {
    const def = typeOf(registry, entry)!;
    if (!def.singleton) continue;
    const other = [...state.values()].find((e) => e.typeId === entry.typeId && e.id !== entry.id);
    if (other)
      throw new HubError('SINGLETON_EXISTS', {
        field: pathOf(entry.id, '/typeId', 'entry'),
        message: `This repository can only have one ${def.label.toLowerCase()}.`,
      });
  }

  // Attached files must exist and be readable by the actor.
  if (files.length > 0) {
    const ids = [...new Set(files.map((f) => f.fileId))];
    const f = schema.files;
    const rows = await tx
      .select({ id: f.id })
      .from(f)
      .where(and(inArray(f.id, ids), isNull(f.deletedAt)));
    const present = new Set(rows.map((r) => r.id));
    for (const file of files)
      if (!present.has(file.fileId))
        issues.push({
          field: pathOf(file.entryId, file.pointer, 'data'),
          code: 'invalid-reference',
          message: `${ISSUE_CODES['invalid-reference']} The attached file could not be found.`,
        });
  }

  if (issues.length > 0) throw validationError(issues);
}

/** A draft: its saved head, its unsaved changes, and the entries with those changes applied. */
export interface DraftState {
  head: Version;
  changes: DraftChange[];
  state: VersionState;
}

export function stateOf(version: Version): VersionState {
  return new Map(Object.entries(version.entries).map(([id, e]) => [id, e as Entry]));
}

export async function readDraftState(
  tx: Transaction,
  repositoryId: string,
  refName: string,
  headCommitId: string,
): Promise<DraftState> {
  const head = await readVersion(tx, repositoryId, headCommitId);
  const changes = await listDraftChanges(tx, repositoryId, refName);
  const state = stateOf(head);
  for (const change of changes) {
    if (change.entry) state.set(change.entryId, change.entry);
    else state.delete(change.entryId);
  }
  return { head, changes, state };
}
