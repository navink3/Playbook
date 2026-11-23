/**
 * Drafts (C3): start, list, read and discard a draft; put and remove entries in it; save it as a
 * version; and apply it to the main version when the repository does not require review
 * (C7 draft.*, version.save-to-main; PERMISSION_RULES agents-write-drafts).
 */
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
  AI_INVOLVEMENT,
  BASES,
  DEFAULT_BASIS,
  HubError,
  PATTERNS,
  validationError,
  type Actor,
  type AiInvolvement,
  type Basis,
  type Comparison,
  type Conflict,
  type Entry,
  type EntryChange,
  type EntryProvenance,
  type Resolution,
  type SourceRef,
  type TreeObject,
  type ValidationIssue,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import type { TypeRegistry } from '@hub/ontology';
import { registryFor } from './registry.js';
import {
  changedEntryIds,
  commitMerge,
  compareVersions,
  createRef,
  deleteRef,
  describeChanges,
  entryObjectsOf,
  entryTitle,
  findMergeBase,
  hashEntry,
  listHistory,
  listRefs,
  mergeTrees,
  moveRef,
  openRepository,
  putDraftChange,
  readCommit,
  readRef,
  readTreeAt,
  readVersion,
  removeDraftChange,
  sameAttestation,
  saveDraft,
} from '@hub/vcs';
import { authorize, principalFor } from '../access/index.js';
import { returnAutomationsToDraft } from '../automations/invalidate.js';
import { recordCommitProvenance } from '../provenance/index.js';
import { defineService, type ContentChanges } from '../service/index.js';
import { entryProvenanceOf, loadHistoryIndex, type HistoryIndex } from './authorship.js';
import {
  checkEntries,
  entryView,
  isCompanyPrivateEntry,
  readDraftState,
  type DraftState,
} from './entries.js';
import {
  assertActive,
  isOutsider,
  loadDraft,
  loadRepository,
  personOf,
  type DraftResource,
  type RepositoryResource,
} from './load.js';
import {
  draftIdOf,
  draftRefName,
  toVersionSummary,
  type DraftDetails,
  type EntryView,
  type PendingChange,
  type RepositoryRow,
  type VersionSummary,
} from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const HASH = { type: 'string', pattern: '^[0-9a-f]{64}$' } as const;
const DRAFT_INPUT = {
  type: 'object',
  required: ['repositoryId', 'draftId'],
  additionalProperties: false,
  properties: { repositoryId: UUID, draftId: UUID },
} as const;

interface DraftInput {
  repositoryId: string;
  draftId: string;
}

function pendingChangesOf(registry: TypeRegistry, draft: DraftState): PendingChange[] {
  return draft.changes.map((change) => {
    const before = draft.head.entries[change.entryId];
    const shown = change.entry ?? before;
    return {
      entryId: change.entryId,
      change: change.entry === null ? 'removed' : before ? 'changed' : 'added',
      title: shown ? entryTitle(registry, shown) : '',
    };
  });
}

async function baseVersionOf(
  tx: Transaction,
  repositoryId: string,
  head: string,
): Promise<string | null> {
  const main = await readRef(tx, repositoryId, 'main');
  if (main.commitId === head) return head;
  const base = await findMergeBase(tx, repositoryId, main.commitId, head);
  return base.commitId ?? base.candidates[0] ?? null;
}

/** The parts of a draft ref the details need: a C3 Ref or a refs row. */
interface DraftRef {
  name: string;
  commitId: string;
  ownerUserId?: string | null;
  title?: string | null;
  updatedAt: string;
}

async function draftDetails(
  tx: Transaction,
  registry: TypeRegistry,
  repositoryId: string,
  ref: DraftRef,
  draft?: DraftState,
): Promise<DraftDetails> {
  const state = draft ?? (await readDraftState(tx, repositoryId, ref.name, ref.commitId));
  return {
    id: draftIdOf(ref.name),
    refName: ref.name,
    title: ref.title ?? '',
    ownerUserId: ref.ownerUserId ?? null,
    baseVersionId: await baseVersionOf(tx, repositoryId, ref.commitId),
    headVersionId: ref.commitId,
    pendingChanges: pendingChangesOf(registry, state),
    updatedAt: new Date(ref.updatedAt).toISOString(),
  };
}

// ------------------------------------------------------------ drafts

export interface CreateDraftInput {
  repositoryId: string;
  title?: string;
  /** The version to start from. Defaults to the main version. */
  fromVersionId?: string;
}

/** Starts a draft owned by the person (for an agent, the person it acts for). */
export const createDraft = defineService<CreateDraftInput, RepositoryResource, DraftDetails>({
  action: 'draft.create',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      title: { type: 'string', maxLength: 200 },
      fromVersionId: HASH,
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    assertActive(resource.row);
    const scope = await openRepository(tx, resource.id);
    const from = input.fromVersionId
      ? (await readCommit(tx, resource.id, input.fromVersionId)).id
      : (await readRef(tx, resource.id, 'main')).commitId;
    const ref = await createRef(tx, scope, {
      name: draftRefName(randomUUID()),
      commitId: from,
      ownerUserId: personOf(actor),
      ...(input.title !== undefined ? { title: input.title } : {}),
    });
    const registry = await registryFor(tx);
    return draftDetails(tx, registry, resource.id, ref);
  },
  auditDetails: (out) => ({ draftId: out.id }),
});

/** The drafts of a repository. Drafts never leave the organisation, so others see none. */
export const listDrafts = defineService<
  { repositoryId: string },
  RepositoryResource,
  DraftDetails[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    if (isOutsider(actor, resource.row)) return [];
    const refs = await listRefs(tx, resource.id, { kind: 'draft' });
    const registry = await registryFor(tx);
    const out: DraftDetails[] = [];
    for (const ref of refs) out.push(await draftDetails(tx, registry, resource.id, ref));
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  },
});

export interface DraftWithEntries extends DraftDetails {
  /** Every entry as it stands in the draft, unsaved changes included. */
  entries: EntryView[];
}

/** A draft with its unsaved changes and every entry as it stands in the draft. */
export const getDraft = defineService<DraftInput, DraftResource, DraftWithEntries>({
  action: 'repo.view',
  input: DRAFT_INPUT,
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, resource }) => {
    const registry = await registryFor(tx);
    const draft = await readDraftState(
      tx,
      resource.row.id,
      resource.ref.name,
      resource.ref.commitId,
    );
    const details = await draftDetails(tx, registry, resource.row.id, resource.ref, draft);
    const entries = [...draft.state.values()]
      .map((e) => entryView(registry, e))
      .sort((a, b) => a.typeId.localeCompare(b.typeId) || a.title.localeCompare(b.title));
    return { ...details, entries };
  },
});

/** Discards a draft and its unsaved changes. Saved versions stay in history. */
export const deleteDraft = defineService<DraftInput, DraftResource, { deleted: true }>({
  action: 'draft.delete',
  input: DRAFT_INPUT,
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, resource }) => {
    await deleteRef(tx, { repositoryId: resource.row.id, name: resource.ref.name });
    return { deleted: true };
  },
});

// ------------------------------------------------------------ entries in a draft

export interface ProvenanceInput {
  basis?: Basis;
  sources?: SourceRef[];
  ai?: AiInvolvement;
  aiCallId?: string;
  acceptedBy?: string;
}

export interface PutDraftEntryInput extends DraftInput {
  /** Left out for a new entry: an id is made. */
  entryId?: string;
  entry: { typeId: string; typeVersion?: number; data: Record<string, unknown> };
  provenance?: ProvenanceInput;
}

export interface PutDraftEntryOutput {
  draftId: string;
  entryId: string;
  /** unchanged: the entry is the same as the draft's saved version, so no change is kept. */
  change: 'added' | 'changed' | 'unchanged';
  entry: EntryView;
  provenance: EntryProvenance;
}

const PROVENANCE_INPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    basis: { enum: [...BASES] },
    sources: { type: 'array', maxItems: 50, items: { type: 'object' } },
    ai: { enum: [...AI_INVOLVEMENT] },
    aiCallId: { type: 'string' },
    acceptedBy: { type: 'string' },
  },
} as const;

/**
 * The Company Brain rule (the WP-16 decision, test report D-02): a fact is saved only with an
 * explicit basis and at least one source, whichever way it is written (the Company Brain screens,
 * the API, MCP). The problems, at /provenance in the input.
 */
export function brainSourceIssues(input: ProvenanceInput | undefined): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!input?.basis)
    issues.push({
      field: '/provenance/basis',
      code: 'required',
      message: 'Say what this rests on: verified, industry knowledge or an assumption.',
    });
  if (!input?.sources || input.sources.length === 0)
    issues.push({
      field: '/provenance/sources',
      code: 'required',
      message: 'Add at least one source, so everyone can see where this comes from.',
    });
  return issues;
}

/**
 * The provenance of a change. Left out, a person's change is "from the author" (knowledge), or
 * industry knowledge (industry packs); a person typing into the Company Brain is the source of an
 * assumption (C4 decision 1), although putDraftEntry now asks for the basis and source of a
 * Company Brain fact explicitly (D-02). Agents get no default sources.
 */
function provenanceFor(
  actor: Actor,
  row: RepositoryRow,
  entryId: string,
  input: ProvenanceInput | undefined,
): EntryProvenance {
  const sources: SourceRef[] =
    input?.sources ??
    (row.kind === 'brain' && actor.kind === 'user'
      ? [{ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() }]
      : []);
  return {
    entryId,
    basis: input?.basis ?? DEFAULT_BASIS[row.kind],
    sources,
    ai: input?.ai ?? 'none',
    ...(input?.aiCallId !== undefined ? { aiCallId: input.aiCallId } : {}),
    ...(input?.acceptedBy !== undefined ? { acceptedBy: input.acceptedBy } : {}),
  };
}

/**
 * Whether explicit provenance for an entry the draft already holds unchanged says something new:
 * its basis, sources or AI involvement differ from the record behind the saved content.
 */
async function reattests(
  tx: Transaction,
  resource: DraftResource,
  entryId: string,
  given: ProvenanceInput | undefined,
  record: EntryProvenance,
): Promise<boolean> {
  if (given === undefined) return false;
  const index = await loadHistoryIndex(tx, resource.row.id, resource.ref.commitId);
  const behind = entryProvenanceOf(index, resource.row.kind)[entryId];
  return behind === undefined || !sameAttestation(behind, record);
}

/**
 * Adds or changes an entry in a draft. The entry is checked before it is stored: its type must be
 * allowed in the repository kind (TYPE_NOT_ALLOWED_HERE), company-private entries only in a private
 * repository (VISIBILITY_NOT_ALLOWED), singleton types once (SINGLETON_EXISTS), and its data must
 * pass its type (VALIDATION_FAILED, with the ontology's issues and fields). Putting an entry back
 * as saved is `unchanged` and leaves no unsaved change, unless the provenance given differs from
 * the record behind it: then the provenance alone is the change, and saving re-attests the entry.
 */
export const putDraftEntry = defineService<PutDraftEntryInput, DraftResource, PutDraftEntryOutput>({
  action: 'draft.edit',
  input: {
    type: 'object',
    required: ['repositoryId', 'draftId', 'entry'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      draftId: UUID,
      entryId: { type: 'string', pattern: PATTERNS.uuid },
      entry: {
        type: 'object',
        required: ['typeId', 'data'],
        additionalProperties: false,
        properties: {
          typeId: { type: 'string', minLength: 1 },
          typeVersion: { type: 'integer', minimum: 1 },
          data: { type: 'object' },
        },
      },
      provenance: PROVENANCE_INPUT,
    },
  },
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, actor, input, resource }) => {
    assertActive(resource.row);
    const registry = await registryFor(tx);
    const typeVersion = input.entry.typeVersion ?? registry.latestType(input.entry.typeId)?.version;
    if (typeVersion === undefined)
      throw validationError([
        {
          field: '/entry/typeId',
          code: 'invalid',
          message: 'This kind of entry is not recognised.',
        },
      ]);
    const entryId = input.entryId ?? randomUUID();
    const entry: Entry = {
      id: entryId,
      typeId: input.entry.typeId,
      typeVersion,
      data: input.entry.data,
    };
    const draft = await readDraftState(
      tx,
      resource.row.id,
      resource.ref.name,
      resource.ref.commitId,
    );
    const saved = draft.head.entries[entryId];
    const change = draft.state.has(entryId) ? 'changed' : 'added';
    draft.state.set(entryId, entry);
    const provenance = provenanceFor(actor, resource.row, entryId, input.provenance);
    // A Company Brain fact needs an explicit basis and source, as checkBrainEntry demands (D-02).
    const brainIssues = resource.row.kind === 'brain' ? brainSourceIssues(input.provenance) : [];
    try {
      await checkEntries(tx, actor, registry, resource.row, draft.state, [entryId], {
        provenanceOf: () => provenance,
      });
    } catch (error) {
      if (brainIssues.length > 0 && error instanceof HubError && error.code === 'VALIDATION_FAILED')
        throw validationError([...(error.details?.issues ?? []), ...brainIssues]);
      throw error;
    }
    if (brainIssues.length > 0) throw validationError(brainIssues);
    // Put back exactly as the draft's saved version holds it: there is nothing to save, so drop
    // any unsaved change instead of keeping one that saving would skip. Unless the caller gave
    // provenance that differs from the record behind the saved content: that is a change of its
    // own, and saving it re-attests the entry (confirming an assumption, change request 012).
    if (
      saved &&
      hashEntry(saved) === hashEntry(entry) &&
      !(await reattests(tx, resource, entryId, input.provenance, provenance))
    ) {
      await removeDraftChange(tx, resource.row.id, resource.ref.name, entryId);
      return {
        draftId: resource.id,
        entryId,
        change: 'unchanged' as const,
        entry: entryView(registry, entry),
        provenance,
      };
    }
    const scope = await openRepository(tx, resource.row.id);
    await putDraftChange(tx, scope, {
      refName: resource.ref.name,
      entryId,
      entry,
      provenance,
      updatedBy: personOf(actor),
    });
    return {
      draftId: resource.id,
      entryId,
      change,
      entry: entryView(registry, entry),
      provenance,
    };
  },
  provenance: (out, { resource }): ContentChanges => ({
    repositoryKind: resource.row.kind,
    changedEntryIds: out.change === 'unchanged' ? [] : [out.entryId],
    records: out.change === 'unchanged' ? [] : [out.provenance],
  }),
  auditDetails: (out) => ({ draftId: out.draftId, entryId: out.entryId, change: out.change }),
});

export interface DraftEntryInput extends DraftInput {
  entryId: string;
}

const DRAFT_ENTRY_INPUT = {
  type: 'object',
  required: ['repositoryId', 'draftId', 'entryId'],
  additionalProperties: false,
  properties: { repositoryId: UUID, draftId: UUID, entryId: { type: 'string', minLength: 1 } },
} as const;

/** Removes an entry in a draft. An entry the draft only added is simply discarded. */
export const removeDraftEntry = defineService<
  DraftEntryInput,
  DraftResource,
  { draftId: string; entryId: string }
>({
  action: 'draft.edit',
  input: DRAFT_ENTRY_INPUT,
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, actor, input, resource }) => {
    assertActive(resource.row);
    const draft = await readDraftState(
      tx,
      resource.row.id,
      resource.ref.name,
      resource.ref.commitId,
    );
    if (!draft.state.has(input.entryId)) throw new HubError('NOT_FOUND');
    if (draft.head.entries[input.entryId]) {
      const scope = await openRepository(tx, resource.row.id);
      await putDraftChange(tx, scope, {
        refName: resource.ref.name,
        entryId: input.entryId,
        entry: null,
        updatedBy: personOf(actor),
      });
    } else await removeDraftChange(tx, resource.row.id, resource.ref.name, input.entryId);
    return { draftId: resource.id, entryId: input.entryId };
  },
  provenance: (_out, { resource }) => ({
    repositoryKind: resource.row.kind,
    changedEntryIds: [],
    records: [],
  }),
  auditDetails: (out) => ({ draftId: out.draftId, entryId: out.entryId, change: 'removed' }),
});

/** Throws away the unsaved change to one entry, so it is as in the draft's last saved version. */
export const discardDraftChange = defineService<
  DraftEntryInput,
  DraftResource,
  { discarded: boolean }
>({
  action: 'draft.edit',
  input: DRAFT_ENTRY_INPUT,
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, input, resource }) => ({
    discarded: await removeDraftChange(tx, resource.row.id, resource.ref.name, input.entryId),
  }),
});

// ------------------------------------------------------------ saving

/** Marks the repository as having held company data (PRIVATE_CLASS_RULES sticky). */
async function markPrivateClass(
  tx: Transaction,
  registry: TypeRegistry,
  row: RepositoryRow,
  entries: Iterable<Entry>,
): Promise<void> {
  if (row.containsPrivateClass) return;
  for (const entry of entries)
    if (isCompanyPrivateEntry(registry, entry)) {
      if (row.visibility !== 'private')
        throw new HubError('VISIBILITY_NOT_ALLOWED', {
          message: 'Company information can only be saved in a private repository.',
        });
      await tx
        .update(schema.repositories)
        .set({ containsPrivateClass: true, updatedAt: sql`now()` })
        .where(eq(schema.repositories.id, row.id));
      return;
    }
}

/**
 * The entries a version changes, for the provenance check: those whose content it adds or
 * changes, and those it only re-attests (a record for an unchanged entry, change request 012).
 */
function withReattested(out: { changedEntryIds: string[]; provenance: EntryProvenance[] }) {
  return [...new Set([...out.changedEntryIds, ...out.provenance.map((p) => p.entryId)])];
}

export interface SaveVersionInput extends DraftInput {
  message: string;
}

export interface SavedVersion {
  version: VersionSummary;
  /** Entries added or changed by this version. */
  changedEntryIds: string[];
  provenance: EntryProvenance[];
}

/**
 * Saves a draft's unsaved changes as a version of the draft. Every entry added or changed is
 * checked again against the version it will be in (and every entry when something is removed,
 * so no reference is left pointing at nothing), with issues at /entries/<id>/data/<field>.
 */
export const saveVersion = defineService<SaveVersionInput, DraftResource, SavedVersion>({
  action: 'draft.edit',
  input: {
    type: 'object',
    required: ['repositoryId', 'draftId', 'message'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      draftId: UUID,
      message: { type: 'string', minLength: 1, maxLength: 2000 },
    },
  },
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, actor, input, resource }) => {
    const row = resource.row;
    assertActive(row);
    const registry = await registryFor(tx);
    const draft = await readDraftState(tx, row.id, resource.ref.name, resource.ref.commitId);
    const removes = draft.changes.some((c) => c.entry === null && draft.head.entries[c.entryId]);
    const toCheck = removes
      ? [...draft.state.keys()]
      : draft.changes.filter((c) => c.entry !== null).map((c) => c.entryId);
    const pending = new Map(draft.changes.map((c) => [c.entryId, c.provenance]));
    await checkEntries(tx, actor, registry, row, draft.state, toCheck, {
      pathOf: (id, path, part) => `/entries/${id}${part === 'data' ? '/data' : ''}${path}`,
      provenanceOf: (id) => pending.get(id),
      provenancePathOf: (id) => `/changes/${id}/provenance`,
    });
    await markPrivateClass(tx, registry, row, draft.state.values());

    const scope = await openRepository(tx, row.id);
    const commit = await saveDraft(tx, scope, {
      refName: resource.ref.name,
      author: actor,
      message: input.message,
      isCompanyPrivate: (e) => isCompanyPrivateEntry(registry, e),
    });
    await recordCommitProvenance(tx, scope, commit);
    const changed = changedEntryIds(await readTreeAt(tx, row.id, commit.id), draft.head.tree);
    return {
      version: toVersionSummary(commit),
      changedEntryIds: changed,
      provenance: commit.provenance,
    };
  },
  provenance: (out, { resource }) => ({
    repositoryKind: resource.row.kind,
    changedEntryIds: withReattested(out),
    records: out.provenance,
  }),
  auditDetails: (out) => ({ versionId: out.version.id, changed: out.changedEntryIds.length }),
});

// ------------------------------------------------------------ to the main version

export interface DraftPreview {
  mainVersionId: string;
  draftVersionId: string;
  /** True when the main version has not moved since the draft started from it. */
  fastForward: boolean;
  /** The changes the main version would take. */
  changes: EntryChange[];
  summary: string[];
  /** Overlaps with changes made on the main version meanwhile. Each needs a resolution. */
  conflicts: Conflict[];
  /** When true, the draft can reach the main version only through a change request. */
  reviewRequired: boolean;
  /** The draft has unsaved changes, which must be saved as a version first. */
  hasUnsavedChanges: boolean;
}

async function isAncestor(
  tx: Transaction,
  repositoryId: string,
  ancestor: string,
  of: string,
): Promise<boolean> {
  const { commits } = await listHistory(tx, repositoryId, { commitId: of }, { mode: 'full' });
  return commits.some((c) => c.id === ancestor);
}

async function previewOf(
  tx: Transaction,
  registry: TypeRegistry,
  repositoryId: string,
  mainHead: string,
  draftHead: string,
): Promise<{
  fastForward: boolean;
  changes: EntryChange[];
  summary: string[];
  conflicts: Conflict[];
}> {
  if (mainHead === draftHead) return { fastForward: true, changes: [], summary: [], conflicts: [] };
  if (await isAncestor(tx, repositoryId, mainHead, draftHead)) {
    const comparison: Comparison = await compareVersions(tx, repositoryId, mainHead, draftHead, {
      registry,
    });
    return {
      fastForward: true,
      changes: comparison.changes,
      summary: comparison.summary,
      conflicts: [],
    };
  }
  const base = await findMergeBase(tx, repositoryId, mainHead, draftHead);
  const ours = await readVersion(tx, repositoryId, mainHead);
  const theirs = await readVersion(tx, repositoryId, draftHead);
  const entries = new Map([...base.entries, ...entryObjectsOf(ours, theirs)]);
  const result = mergeTrees({
    base: base.tree,
    ours: ours.tree,
    theirs: theirs.tree,
    entries,
    titleOf: (e) => entryTitle(registry, e),
  });
  return {
    fastForward: false,
    changes: result.applied,
    summary: describeChanges(result.applied, registry),
    conflicts: result.conflicts,
  };
}

/** What applying a draft to the main version would do, before anything changes. */
export const previewPublishDraft = defineService<DraftInput, DraftResource, DraftPreview>({
  action: 'repo.view',
  input: DRAFT_INPUT,
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, resource }) => {
    const registry = await registryFor(tx);
    const main = await readRef(tx, resource.row.id, 'main');
    const draft = await readDraftState(
      tx,
      resource.row.id,
      resource.ref.name,
      resource.ref.commitId,
    );
    const preview = await previewOf(
      tx,
      registry,
      resource.row.id,
      main.commitId,
      resource.ref.commitId,
    );
    return {
      mainVersionId: main.commitId,
      draftVersionId: resource.ref.commitId,
      ...preview,
      reviewRequired: resource.row.reviewRequired,
      hasUnsavedChanges: draft.changes.length > 0,
    };
  },
});

export interface PublishDraftInput extends DraftInput {
  /** The main version the person saw; CONFLICT_STALE if it has moved since. */
  expectedMainVersionId?: string;
  /** One resolution per conflict, when the main version moved and changes overlap. */
  resolutions?: Resolution[];
  message?: string;
}

export interface PublishedDraft {
  /** The main version now. */
  version: VersionSummary;
  /** True when the main version simply moved to the draft's version; false for a new version. */
  fastForward: boolean;
  changedEntryIds: string[];
  provenance: EntryProvenance[];
}

/**
 * Entries that versions after `since` (in the index, which starts at a descendant of it) only
 * re-attest: a record for content the newest version still holds, other than `changed`.
 */
function reattestedSince(index: HistoryIndex, since: string, changed: readonly string[]): string[] {
  const byId = new Map(index.commits.map((c) => [c.id, c]));
  const before = new Set<string>();
  const stack = [since];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (before.has(id) || !byId.has(id)) continue;
    before.add(id);
    stack.push(...byId.get(id)!.parents);
  }
  const tip = index.commits[0];
  const current = (tip && index.trees.get(tip.tree)?.entries) || {};
  const skip = new Set(changed);
  const out = new Set<string>();
  for (const commit of index.commits) {
    if (before.has(commit.id)) continue;
    const tree = index.trees.get(commit.tree);
    for (const p of commit.provenance)
      if (
        !skip.has(p.entryId) &&
        Object.hasOwn(current, p.entryId) &&
        tree?.entries[p.entryId] === current[p.entryId]
      )
        out.add(p.entryId);
  }
  return [...out].sort();
}

/** Refuses a direct change to the main version of a repository that requires review. */
async function refuseWhenReviewed(
  tx: Transaction,
  actor: Actor,
  resource: RepositoryResource | null,
): Promise<RepositoryResource | null> {
  // Checked before the matrix, so that every member, whatever their role, is told why
  // (C3: main moves only through a change request). Outsiders are refused as usual.
  if (
    resource?.row.reviewRequired &&
    (await principalFor(tx, actor, resource.orgId))?.inOwnOrganisation
  )
    throw new HubError('REVIEW_REQUIRED');
  return resource;
}

/** Entries in the earlier tree that the later one no longer holds. */
function removedEntryIds(
  tree: { entries: Record<string, unknown> },
  before: { entries: Record<string, unknown> },
): string[] {
  return Object.keys(before.entries).filter((id) => !(id in tree.entries));
}

/**
 * Refuses to apply a Company Brain draft that adds or changes an entry with no source (test
 * report D-02): every fact in the Company Brain links to where it comes from, however it was
 * written. VALIDATION_FAILED at /entries/<entry id>/provenance/sources for each such entry.
 */
async function refuseUnsourcedBrainEntries(
  tx: Transaction,
  repositoryId: string,
  draftCommitId: string,
  draftTree: TreeObject,
  mainTree: TreeObject,
): Promise<void> {
  const changed = changedEntryIds(draftTree, mainTree);
  if (changed.length === 0) return;
  const records = entryProvenanceOf(
    await loadHistoryIndex(tx, repositoryId, draftCommitId),
    'brain',
  );
  const unsourced = changed.filter((id) => (records[id]?.sources.length ?? 0) === 0);
  if (unsourced.length > 0)
    throw validationError(
      unsourced.map((entryId) => ({
        field: `/entries/${entryId}/provenance/sources`,
        code: 'required' as const,
        message:
          'This Company Brain entry has no source. Add at least one source, so everyone can see where it comes from.',
      })),
    );
}

/**
 * Applies a saved draft to the main version (C7 version.save-to-main): the main version moves to
 * the draft's version when it has not moved meanwhile, and otherwise a new version takes both,
 * with every overlap resolved. REVIEW_REQUIRED, for every actor, when the repository requires
 * review; AGENT_NOT_ALLOWED for agents always. An automation whose entry, or an entry it is based
 * on, changes goes back to draft in the same transaction (change request 031 A).
 */
export const publishDraft = defineService<PublishDraftInput, RepositoryResource, PublishedDraft>({
  action: 'version.save-to-main',
  input: {
    type: 'object',
    required: ['repositoryId', 'draftId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      draftId: UUID,
      expectedMainVersionId: HASH,
      resolutions: {
        type: 'array',
        items: {
          type: 'object',
          required: ['conflictId', 'choice'],
          additionalProperties: false,
          properties: {
            conflictId: { type: 'string' },
            choice: { enum: ['ours', 'theirs', 'edited'] },
            value: {},
          },
        },
      },
      message: { type: 'string', minLength: 1, maxLength: 2000 },
    },
  },
  load: async (tx, input, actor) =>
    refuseWhenReviewed(tx, actor, await loadRepository(tx, input.repositoryId)),
  act: async ({ tx, actor, input, resource }) => {
    const row = resource.row;
    assertActive(row);
    if (row.kind === 'brain') await authorize(tx, actor, 'brain.edit', resource);
    const refName = draftRefName(input.draftId);
    const draftRef = await readRef(tx, row.id, refName);
    const draft = await readDraftState(tx, row.id, refName, draftRef.commitId);
    if (draft.changes.length > 0)
      throw validationError([
        {
          field: '/draftId',
          code: 'invalid',
          message: 'This draft has unsaved changes. Save them as a version first.',
        },
      ]);
    const main = await readRef(tx, row.id, 'main');
    if (input.expectedMainVersionId && input.expectedMainVersionId !== main.commitId)
      throw new HubError('CONFLICT_STALE');
    if (main.commitId === draftRef.commitId)
      throw validationError([
        {
          field: '/draftId',
          code: 'invalid',
          message: 'The main version already has these changes.',
        },
      ]);

    const scope = await openRepository(tx, row.id);
    const mainTree = await readTreeAt(tx, row.id, main.commitId);
    if (row.kind === 'brain')
      await refuseUnsourcedBrainEntries(tx, row.id, draftRef.commitId, draft.head.tree, mainTree);
    if (await isAncestor(tx, row.id, main.commitId, draftRef.commitId)) {
      await moveRef(tx, {
        repositoryId: row.id,
        name: 'main',
        expected: main.commitId,
        next: draftRef.commitId,
      });
      const changed = changedEntryIds(draft.head.tree, mainTree);
      // C5 lifecycle rule 3 (change request 031 A): an automation whose entry, or an entry it is
      // based on, changed here needs approval again.
      await returnAutomationsToDraft(tx, actor, {
        repositoryId: row.id,
        entryIds: [...changed, ...removedEntryIds(draft.head.tree, mainTree)],
        reason: 'edited',
      });
      const index = await loadHistoryIndex(tx, row.id, draftRef.commitId);
      const records = entryProvenanceOf(index, row.kind);
      const reattested = reattestedSince(index, main.commitId, changed);
      return {
        version: toVersionSummary(draft.head.commit),
        fastForward: true,
        changedEntryIds: changed,
        provenance: [...changed, ...reattested].map((id) => records[id]!),
      };
    }

    const registry = await registryFor(tx);
    const { commit } = await commitMerge(tx, scope, {
      ref: 'main',
      ours: main.commitId,
      theirs: draftRef.commitId,
      resolutions: input.resolutions ?? [],
      registry,
      isCompanyPrivate: (e) => isCompanyPrivateEntry(registry, e),
      author: actor,
      message:
        input.message ?? `Saved the draft "${draftRef.title ?? 'Untitled'}" to the main version`,
    });
    const merged = await readVersion(tx, row.id, commit.id);
    const mergedChanges = changedEntryIds(merged.tree, mainTree);
    // commitMerge checks each entry against its type only. The repository's own rules (one
    // entry of a singleton type, types allowed in this kind, attached files) apply to the merged
    // whole, so two drafts that each pass alone cannot together break them. Throwing here
    // rolls back the merge commit and the move of the main version.
    await checkEntries(
      tx,
      actor,
      registry,
      row,
      new Map(Object.entries(merged.entries)),
      mergedChanges,
    );
    await recordCommitProvenance(tx, scope, commit);
    await markPrivateClass(tx, registry, row, Object.values(merged.entries));
    await returnAutomationsToDraft(tx, actor, {
      repositoryId: row.id,
      entryIds: [...mergedChanges, ...removedEntryIds(merged.tree, mainTree)],
      reason: 'edited',
    });
    return {
      version: toVersionSummary(commit),
      fastForward: false,
      changedEntryIds: mergedChanges,
      provenance: commit.provenance,
    };
  },
  provenance: (out, { resource }) => ({
    repositoryKind: resource.row.kind,
    changedEntryIds: withReattested(out),
    records: out.provenance,
  }),
  auditDetails: (out, { input }) => ({
    draftId: input.draftId,
    versionId: out.version.id,
    fastForward: out.fastForward,
    changed: out.changedEntryIds.length,
  }),
});
