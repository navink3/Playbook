/**
 * Company Brain services (WP-16). The brain is the organisation's one repository of kind brain,
 * created on first use through createRepository, which keeps it private, single, unshared and
 * unforkable (C3 REPOSITORY_KIND_RULES brain). Facts are hub.company.* entries written through the
 * repository services into drafts; a person applies a draft with publishDraft (brain.edit), and
 * agents only ever write drafts (C7 agents-write-drafts). Reads of the brain are brain.view and
 * never leave the organisation.
 */
import { randomUUID } from 'node:crypto';
import {
  AI_INVOLVEMENT,
  BASES,
  HubError,
  PATTERNS,
  validationError,
  type Actor,
  type Entry,
  type EntryProvenance,
  type ValidationIssue,
} from '@hub/contracts';
import type { Database } from '@hub/db';
import { sameAttestation } from '@hub/vcs';
import { provenanceIssues } from '../provenance/index.js';
import {
  checkEntries,
  createDraft,
  createRepository,
  deleteDraft,
  entryProvenanceOf,
  listRepositories,
  loadDraft,
  loadHistoryIndex,
  putDraftEntry,
  registryFor,
  toRepository,
  type ProvenanceInput,
  type PutDraftEntryOutput,
  type RepositoryDetails,
  type RepositoryResource,
} from '../repositories/index.js';
import { readDraftState, type VersionState } from '../repositories/entries.js';
import { defineService, type ServiceOptions } from '../service/index.js';
import { entriesOf, loadBrain, readBrainDraft, readBrainMain } from './load.js';
import { isProfileComplete, missingInformation, pageOf, relationshipsOf } from './missing.js';
import { BRAIN_NAME, type Brain, type MissingItemPage, type RelationshipPage } from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const ORG_ID = { type: 'string', minLength: 1, maxLength: 200 } as const;
const PAGE_PROPERTIES = {
  cursor: { type: 'string', maxLength: 2000 },
  limit: { type: 'integer', minimum: 1, maximum: 200 },
} as const;
const DEFAULT_PAGE_SIZE = 50;

/** The title of a draft putBrainEntry starts when it is given none. */
export const BRAIN_DRAFT_TITLE = 'Company Brain changes';

// ------------------------------------------------------------ the brain itself

async function findOrCreateBrain(
  db: Database,
  actor: Actor,
  options: ServiceOptions,
): Promise<{ repository: RepositoryDetails; created: boolean }> {
  const find = async () =>
    (await listRepositories(db, actor, { kind: 'brain', limit: 1 }, options))[0];
  const found = await find();
  if (found) return { repository: found, created: false };
  try {
    const repository = await createRepository(
      db,
      actor,
      { kind: 'brain', name: BRAIN_NAME },
      options,
    );
    return { repository, created: true };
  } catch (error) {
    // Someone else started it at the same moment: use theirs.
    if (error instanceof HubError && error.code === 'SINGLETON_EXISTS') {
      const again = await find();
      if (again) return { repository: again, created: false };
    }
    throw error;
  }
}

/**
 * The organisation's Company Brain, created on first use (private, the only one). Creating it
 * needs repo.create, so a viewer gets FORBIDDEN when there is none yet.
 */
export async function ensureBrain(
  db: Database,
  actor: Actor,
  options: ServiceOptions = {},
): Promise<RepositoryDetails> {
  return (await findOrCreateBrain(db, actor, options)).repository;
}

function asksOwnOrganisation(actor: Actor, raw: unknown): boolean {
  if (raw === undefined) return true;
  if (raw === null || typeof raw !== 'object') return false;
  const orgId = (raw as { orgId?: unknown }).orgId;
  return orgId === undefined || orgId === actor.orgId;
}

/**
 * Runs a brain read; when the actor's own organisation has no brain yet, starts it (if the actor
 * may) and reads again. Anyone who cannot start it keeps the NOT_FOUND.
 */
async function readStartingBrain<O>(
  read: (db: Database, actor: Actor, raw: unknown, options?: ServiceOptions) => Promise<O>,
  db: Database,
  actor: Actor,
  raw: unknown,
  options: ServiceOptions,
): Promise<O> {
  try {
    return await read(db, actor, raw, options);
  } catch (error) {
    if (!(error instanceof HubError) || error.code !== 'NOT_FOUND') throw error;
    if (!asksOwnOrganisation(actor, raw)) throw error;
    let created: boolean;
    try {
      created = (await findOrCreateBrain(db, actor, options)).created;
    } catch (refused) {
      if (
        refused instanceof HubError &&
        ['NOT_FOUND', 'FORBIDDEN', 'AGENT_NOT_ALLOWED'].includes(refused.code)
      )
        throw error;
      throw refused;
    }
    if (!created) throw error;
    return read(db, actor, raw, options);
  }
}

export interface GetBrainInput {
  /** Defaults to the actor's organisation; any other is NOT_FOUND. */
  orgId?: string;
}

const readBrain = defineService<GetBrainInput, RepositoryResource, Brain>({
  action: 'brain.view',
  input: { type: 'object', additionalProperties: false, properties: { orgId: ORG_ID } },
  load: (tx, input, actor) => loadBrain(tx, actor, input.orgId),
  act: async ({ tx, resource }) => {
    const registry = await registryFor(tx);
    const { versionId, state } = await readBrainMain(tx, resource.id);
    const entries = entriesOf(state);
    const entryCounts: Record<string, number> = {};
    for (const entry of entries) entryCounts[entry.typeId] = (entryCounts[entry.typeId] ?? 0) + 1;
    return {
      repository: toRepository(resource.row),
      profileComplete: isProfileComplete(registry, entries),
      entryCounts,
      versionId,
    };
  },
});

/**
 * The Company Brain (C9 getBrain): its repository, whether the profile is complete, and how many
 * entries of each type it holds. Started on first use; NOT_FOUND for another organisation.
 */
export async function getBrain(
  db: Database,
  actor: Actor,
  input: unknown = {},
  options: ServiceOptions = {},
): Promise<Brain> {
  return readStartingBrain(readBrain, db, actor, input, options);
}

// ------------------------------------------------------------ missing information

export interface ListMissingInformationInput {
  orgId?: string;
  cursor?: string;
  limit?: number;
}

const readMissingInformation = defineService<
  ListMissingInformationInput,
  RepositoryResource,
  MissingItemPage
>({
  action: 'brain.view',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: { orgId: ORG_ID, ...PAGE_PROPERTIES },
  },
  load: (tx, input, actor) => loadBrain(tx, actor, input.orgId),
  act: async ({ tx, input, resource }) => {
    const registry = await registryFor(tx);
    const { versionId, state } = await readBrainMain(tx, resource.id);
    const index = await loadHistoryIndex(tx, resource.id, versionId);
    const provenance = entryProvenanceOf(index, 'brain');
    return pageOf(
      missingInformation(registry, entriesOf(state), provenance),
      input.cursor,
      input.limit ?? DEFAULT_PAGE_SIZE,
    );
  },
});

/**
 * What the Company Brain is still missing (C9 listMissingInformation), worked out from its main
 * version when read: expected types with no entry, required fields left empty, and assumptions
 * to confirm. A page at a time.
 */
export async function listMissingInformation(
  db: Database,
  actor: Actor,
  input: unknown = {},
  options: ServiceOptions = {},
): Promise<MissingItemPage> {
  return readStartingBrain(readMissingInformation, db, actor, input, options);
}

// ------------------------------------------------------------ relationships

export interface ListRelationshipsInput {
  orgId?: string;
  /** Only relationships from or to this entry. */
  entryId?: string;
  cursor?: string;
  limit?: number;
}

const readRelationships = defineService<
  ListRelationshipsInput,
  RepositoryResource,
  RelationshipPage
>({
  action: 'brain.view',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      orgId: ORG_ID,
      entryId: { type: 'string', pattern: PATTERNS.uuid },
      ...PAGE_PROPERTIES,
    },
  },
  load: (tx, input, actor) => loadBrain(tx, actor, input.orgId),
  act: async ({ tx, input, resource }) => {
    const registry = await registryFor(tx);
    const { state } = await readBrainMain(tx, resource.id);
    return pageOf(
      relationshipsOf(
        registry,
        entriesOf(state),
        input.entryId ? { entryId: input.entryId } : undefined,
      ),
      input.cursor,
      input.limit ?? DEFAULT_PAGE_SIZE,
    );
  },
});

/**
 * The typed relationships between Company Brain entries in its main version (C9
 * listRelationships), optionally only those from or to one entry. A page at a time.
 */
export async function listRelationships(
  db: Database,
  actor: Actor,
  input: unknown = {},
  options: ServiceOptions = {},
): Promise<RelationshipPage> {
  return readStartingBrain(readRelationships, db, actor, input, options);
}

// ------------------------------------------------------------ writing facts

export interface BrainEntryInput {
  /** The draft to write into. Left out, putBrainEntry starts one. */
  draftId?: string;
  /** Left out for a new entry: an id is made. */
  entryId?: string;
  entry: { typeId: string; typeVersion?: number; data: Record<string, unknown> };
  /** Required: what the fact rests on and at least one source (C4 brain-needs-source). */
  provenance?: ProvenanceInput;
}

export interface CheckedBrainEntry {
  repositoryId: string;
  draftId?: string;
  entryId: string;
  entry: Entry;
  provenance: ProvenanceInput;
}

const ENTRY_INPUT = {
  type: 'object',
  required: ['entry'],
  additionalProperties: false,
  properties: {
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
    provenance: {
      type: 'object',
      additionalProperties: false,
      properties: {
        basis: { enum: [...BASES] },
        sources: { type: 'array', maxItems: 50, items: { type: 'object' } },
        ai: { enum: [...AI_INVOLVEMENT] },
        aiCallId: { type: 'string' },
        acceptedBy: { type: 'string' },
      },
    },
  },
} as const;

/** The provenance problems of a brain fact, at /provenance in the input. */
function brainProvenanceIssues(entryId: string, input: ProvenanceInput | undefined) {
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
  const record: EntryProvenance = {
    entryId,
    basis: input?.basis ?? 'assumption',
    sources: input?.sources ?? [],
    ai: input?.ai ?? 'none',
    ...(input?.aiCallId !== undefined ? { aiCallId: input.aiCallId } : {}),
    ...(input?.acceptedBy !== undefined ? { acceptedBy: input.acceptedBy } : {}),
  };
  const reported = new Set(issues.map((i) => i.field));
  for (const found of provenanceIssues('brain', [record])) {
    const field = found.field.replace(/^\/provenance\/0/, '/provenance');
    if (!reported.has(field)) issues.push({ ...found, field });
  }
  return { issues, record };
}

/**
 * Checks a Company Brain fact without saving it, listing every problem at once: its type and data
 * (as putDraftEntry checks them, with references resolved in the draft or the main version), what
 * it links to (datasets, connected apps, brain entries, sources) existing in the organisation, and
 * an explicit basis and at least one source.
 */
export const checkBrainEntry = defineService<
  BrainEntryInput,
  RepositoryResource,
  CheckedBrainEntry
>({
  action: 'brain.view',
  input: ENTRY_INPUT,
  load: (tx, _input, actor) => loadBrain(tx, actor),
  act: async ({ tx, actor, input, resource }) => {
    const registry = await registryFor(tx);
    let state: VersionState;
    if (input.draftId) {
      const draft = await loadDraft(tx, resource.id, input.draftId);
      if (!draft) throw new HubError('NOT_FOUND');
      state = await readBrainDraft(tx, resource.id, draft.ref.name, draft.ref.commitId);
    } else state = (await readBrainMain(tx, resource.id)).state;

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
    state.set(entryId, entry);

    const issues: ValidationIssue[] = [];
    const provenance = brainProvenanceIssues(entryId, input.provenance);
    try {
      // checkEntries also checks what the fact links to (core/links, change request 012).
      await checkEntries(tx, actor, registry, resource.row, state, [entryId], {
        pathOf: (_id, path, part) => (part === 'data' ? `/entry/data${path}` : `/entry${path}`),
        provenanceOf: () => provenance.record,
      });
    } catch (error) {
      // Repository rules (type not allowed here, one profile) stand alone; data and link issues
      // are listed with everything else.
      if (!(error instanceof HubError) || error.code !== 'VALIDATION_FAILED') throw error;
      issues.push(...(error.details?.issues ?? []));
    }
    issues.push(...provenance.issues);
    if (issues.length > 0) throw validationError(issues);
    return {
      repositoryId: resource.id,
      ...(input.draftId ? { draftId: input.draftId } : {}),
      entryId,
      entry,
      provenance: input.provenance!,
    };
  },
  auditDetails: (out) => ({ entryId: out.entryId, typeId: out.entry.typeId }),
});

export interface PutBrainEntryOutput extends PutDraftEntryOutput {
  repositoryId: string;
}

/**
 * Adds or changes a Company Brain fact in a draft (started when no draftId is given), after
 * checkBrainEntry: valid against its type, links that exist in the organisation, and an explicit
 * basis and source. The Company Brain is started on first use. A person then saves the draft
 * (saveVersion) and applies it (publishDraft, which needs brain.edit); an agent's draft waits
 * for a person.
 */
export async function putBrainEntry(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<PutBrainEntryOutput> {
  await ensureBrain(db, actor, options);
  const checked = await checkBrainEntry(db, actor, input, options);
  const repositoryId = checked.repositoryId;
  let draftId = checked.draftId;
  let started = false;
  if (!draftId) {
    draftId = (await createDraft(db, actor, { repositoryId, title: BRAIN_DRAFT_TITLE }, options))
      .id;
    started = true;
  }
  try {
    const out = await putDraftEntry(
      db,
      actor,
      {
        repositoryId,
        draftId,
        entryId: checked.entryId,
        entry: {
          typeId: checked.entry.typeId,
          typeVersion: checked.entry.typeVersion,
          data: checked.entry.data,
        },
        provenance: checked.provenance,
      },
      options,
    );
    return { repositoryId, ...out };
  } catch (error) {
    // Do not leave behind an empty draft started only for this change.
    if (started)
      await deleteDraft(db, actor, { repositoryId, draftId }, options).catch(() => undefined);
    throw error;
  }
}

// ------------------------------------------------------------ confirming a fact

export interface ConfirmBrainEntryInput {
  /** The draft to confirm it in. Left out, putBrainEntry starts one. */
  draftId?: string;
  entryId: string;
  /** What the fact now rests on: typically basis verified-fact and the source that confirms it. */
  provenance: ProvenanceInput;
}

/** A brain fact as it stands (in the draft, or in the main version) and the record behind it. */
const readBrainFact = defineService<
  ConfirmBrainEntryInput,
  RepositoryResource,
  { entry: Entry; provenance: EntryProvenance }
>({
  action: 'brain.view',
  input: {
    type: 'object',
    required: ['entryId', 'provenance'],
    additionalProperties: false,
    properties: {
      draftId: UUID,
      entryId: { type: 'string', pattern: PATTERNS.uuid },
      provenance: ENTRY_INPUT.properties.provenance,
    },
  },
  load: (tx, _input, actor) => loadBrain(tx, actor),
  act: async ({ tx, input, resource }) => {
    let head: string;
    let entry: Entry | undefined;
    let pending: EntryProvenance | undefined;
    if (input.draftId) {
      const draft = await loadDraft(tx, resource.id, input.draftId);
      if (!draft) throw new HubError('NOT_FOUND');
      const state = await readDraftState(tx, resource.id, draft.ref.name, draft.ref.commitId);
      head = draft.ref.commitId;
      entry = state.state.get(input.entryId);
      pending = state.changes.find((c) => c.entryId === input.entryId)?.provenance;
    } else {
      const main = await readBrainMain(tx, resource.id);
      head = main.versionId;
      entry = main.state.get(input.entryId);
    }
    if (!entry) throw new HubError('NOT_FOUND', { field: '/entryId' });
    const provenance =
      pending ??
      entryProvenanceOf(await loadHistoryIndex(tx, resource.id, head), 'brain')[input.entryId]!;
    return { entry, provenance };
  },
});

/**
 * Confirms a Company Brain fact without editing it (change request 012): the fact as it stands is
 * written into a draft with new provenance only, such as an assumption that is now a verified
 * fact with its source. VALIDATION_FAILED when the provenance is the same as the record behind
 * the fact. Saving the draft (saveVersion) records it, and applying it (publishDraft) takes the
 * fact off the missing-information list. The checks are putBrainEntry's.
 */
export async function confirmBrainEntry(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<PutBrainEntryOutput> {
  const fact = await readBrainFact(db, actor, input, options);
  const given = input as ConfirmBrainEntryInput;
  const record: EntryProvenance = {
    entryId: fact.entry.id,
    basis: given.provenance.basis ?? fact.provenance.basis,
    sources: given.provenance.sources ?? [],
    ai: given.provenance.ai ?? 'none',
  };
  if (sameAttestation(fact.provenance, record))
    throw validationError([
      {
        field: '/provenance',
        code: 'invalid',
        message:
          'This fact already rests on this basis and these sources. Choose a new basis or add a source to confirm it.',
      },
    ]);
  return putBrainEntry(
    db,
    actor,
    {
      ...(given.draftId ? { draftId: given.draftId } : {}),
      entryId: fact.entry.id,
      entry: {
        typeId: fact.entry.typeId,
        typeVersion: fact.entry.typeVersion,
        data: fact.entry.data,
      },
      provenance: given.provenance,
    },
    options,
  );
}
