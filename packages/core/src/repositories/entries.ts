/**
 * Checking entries for a repository before anything is stored (PRIVATE_CLASS_RULES): the type is
 * known and allowed in the repository kind, company-private entries only in private repositories,
 * singleton types at most once, data valid against its exact type version with references resolved
 * in the same version, attached files that exist, and what company-private entries link to existing
 * in the organisation (core/links).
 */
import { and, inArray, isNull } from 'drizzle-orm';
import {
  PlaybookError,
  ISSUE_CODES,
  validationError,
  type Actor,
  type DraftChange,
  type Entry,
  type EntryProvenance,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { isAllowedIn, validateEntry, type TypeRegistry } from '@playbook/ontology';
import { entryTitle, listDraftChanges, readVersion, type Version } from '@playbook/vcs';
import { brainLinkIssues, collectValues, orgBrainEntries, typeOf } from '../links/index.js';
import { isRecord } from '../links/fields.js';
import type { EntryView, RepositoryRow } from './model.js';

export { collectValues, typeOf };

/** Every entry of a version, by entry id. */
export type VersionState = Map<string, Entry>;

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

/** The file ids an entry attaches (file fields). */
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
  /**
   * The provenance an entry is being written with, where the caller has it (a draft change), so
   * the company sources of a company-private entry are checked too.
   */
  provenanceOf?: (entryId: string) => EntryProvenance | null | undefined;
  /** Where an entry's provenance sits, for issue paths. Defaults to /provenance. */
  provenancePathOf?: (entryId: string) => string;
}

/**
 * Checks the given entries of a version against the repository and the registry, with every
 * reference resolved inside that version. Throws TYPE_NOT_ALLOWED_HERE, VISIBILITY_NOT_ALLOWED or
 * SINGLETON_EXISTS for the first entry that breaks a repository rule, and VALIDATION_FAILED listing
 * every issue of every entry: its data, its attached files, and for a company-private entry what it
 * links to (data sources, a system's connection, company sources in its Provenance), which must
 * exist in the actor's organisation (brainLinkIssues). Brain-entry links resolve in `state` in a
 * Company Brain, and in the organisation's brain elsewhere.
 */
export async function checkEntries(
  tx: Transaction,
  actor: Actor,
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
      throw new PlaybookError('TYPE_NOT_ALLOWED_HERE', {
        field: pathOf(entryId, '/typeId', 'entry'),
        message: `${def.label} entries cannot be used in this kind of repository.`,
      });
    if (def.sharingClass === 'company-private' && repository.visibility !== 'private')
      throw new PlaybookError('VISIBILITY_NOT_ALLOWED', {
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
      throw new PlaybookError('SINGLETON_EXISTS', {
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

  // What company-private entries link to must exist in the actor's organisation.
  let brain: ReturnType<typeof orgBrainEntries> | undefined;
  const brainEntries =
    repository.kind === 'brain' ? undefined : () => (brain ??= orgBrainEntries(tx, actor));
  for (const entry of checked) {
    if (typeOf(registry, entry)!.sharingClass !== 'company-private') continue;
    const found = await brainLinkIssues(
      tx,
      registry,
      actor,
      entry,
      state,
      options.provenanceOf?.(entry.id) ?? null,
      {
        dataPathOf: (pointer) => pathOf(entry.id, pointer, 'data'),
        provenancePath: options.provenancePathOf?.(entry.id) ?? '/provenance',
        ...(brainEntries ? { brainEntries } : {}),
      },
    );
    issues.push(...found);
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
