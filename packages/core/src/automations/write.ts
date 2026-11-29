/**
 * Writing an automation's hub.automation entry. Each workflow it is given is a new version of the
 * repository's main version, with its author and provenance, so every version of the workflow stays
 * readable in history. The automation's life cycle (test run, approval by a permitted person) is
 * its review: nothing written here can run until a person approves it.
 */
import { eq, sql } from 'drizzle-orm';
import {
  DEFAULT_BASIS,
  type Actor,
  type Commit,
  type Entry,
  type EntryProvenance,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import {
  createCommit,
  createObjectStore,
  moveRef,
  openRepository,
  readVersion,
  readRef,
} from '@playbook/vcs';
import { recordCommitProvenance } from '../provenance/index.js';
import { checkEntries, isCompanyPrivateEntry, registryFor } from '../repositories/index.js';
import { assertActive, personOf } from '../repositories/load.js';
import type { RepositoryRow } from '../repositories/model.js';
import type { ProvenanceInput } from '../repositories/index.js';

/** The provenance of an automation's entry: given, or the default for the repository kind. */
export function automationProvenance(
  actor: Actor,
  repository: RepositoryRow,
  entryId: string,
  given?: ProvenanceInput,
): EntryProvenance {
  const sources =
    given?.sources ??
    (repository.kind === 'brain'
      ? [{ kind: 'person' as const, userId: personOf(actor), statedAt: new Date().toISOString() }]
      : []);
  return {
    entryId,
    basis: given?.basis ?? DEFAULT_BASIS[repository.kind],
    sources,
    ai: given?.ai ?? 'none',
    ...(given?.aiCallId !== undefined ? { aiCallId: given.aiCallId } : {}),
    ...(given?.acceptedBy !== undefined ? { acceptedBy: given.acceptedBy } : {}),
  };
}

export interface WrittenEntry {
  commit: Commit;
  provenance: EntryProvenance;
}

/**
 * Writes one entry as a new version of the repository's main version. The entry is checked as
 * any entry is (its type, that it is allowed here, company information only in a private
 * repository, its data), with issues at the entry's field paths (`/name`, `/spec/...`; the recipe
 * at `/recipeEntryId`). Main moves by compare-and-swap, so a
 * concurrent change gives CONFLICT_STALE and nothing is written.
 */
export async function writeEntryToMain(
  tx: Transaction,
  actor: Actor,
  repository: RepositoryRow,
  entry: Entry,
  provenance: EntryProvenance,
  message: string,
): Promise<WrittenEntry> {
  assertActive(repository);
  const registry = await registryFor(tx);
  const main = await readRef(tx, repository.id, 'main');
  const version = await readVersion(tx, repository.id, main.commitId);
  const state = new Map(Object.entries(version.entries).map(([id, e]) => [id, e as Entry]));
  state.set(entry.id, entry);
  await checkEntries(tx, actor, registry, repository, state, [entry.id], {
    // Issues at the service's input: /name, /description, /spec/..., and the recipe it names.
    pathOf: (_id, path, part) =>
      part === 'data' && (path === '/recipe' || path.startsWith('/recipe/'))
        ? '/recipeEntryId'
        : path,
    provenanceOf: () => provenance,
  });

  const scope = await openRepository(tx, repository.id);
  const store = createObjectStore(tx, scope, {
    isCompanyPrivate: (e) => isCompanyPrivateEntry(registry, e),
  });
  const hash = await store.putEntry(entry);
  const tree = await store.putTree({ entries: { ...version.tree.entries, [entry.id]: hash } });
  const commit = await createCommit(tx, scope, {
    tree,
    parents: [main.commitId],
    author: actor,
    message,
    kind: 'edit',
    provenance: [provenance],
  });
  await moveRef(tx, {
    repositoryId: repository.id,
    name: 'main',
    expected: main.commitId,
    next: commit.id,
  });
  await recordCommitProvenance(tx, scope, commit);
  // PRIVATE_CLASS_RULES sticky: the repository now holds company information.
  if (!repository.containsPrivateClass && isCompanyPrivateEntry(registry, entry))
    await tx
      .update(schema.repositories)
      .set({ containsPrivateClass: true, updatedAt: sql`now()` })
      .where(eq(schema.repositories.id, repository.id));
  return { commit, provenance };
}
