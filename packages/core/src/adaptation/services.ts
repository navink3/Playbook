/**
 * Adaptation services (Adaptation): what a fork needs and has, and linking its data requirements to
 * company data by hand.
 *
 * Data links are hub.data-link entries (company-private) in the fork, written through
 * core/repositories (putDraftEntry), which checks them like any entry: their type, that the
 * repository is private, and that what they point at exists in the organisation (checkEntries).
 * People may write to the main version directly (a draft is started, saved and applied for them) or
 * to a draft; AI agents must name a draft they own, and a person then saves it
 * (agents-write-drafts). A fork that requires review is changed only through drafts.
 */
import { randomUUID } from 'node:crypto';
import { eq, max, sql } from 'drizzle-orm';
import {
  PlaybookError,
  PATTERNS,
  validationError,
  type Actor,
  type Basis,
  type DataSourceValue,
  type Entry,
  type EntryProvenance,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Database, type Transaction } from '@playbook/db';
import { validateEntry } from '@playbook/ontology';
import { entryTitle } from '@playbook/vcs';
import { brainLinkIssues } from '../links/index.js';
import {
  createDraft,
  deleteDraft,
  entryProvenanceOf,
  loadHistoryIndex,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  saveVersion,
  type EntryView,
  type ProvenanceInput,
} from '../repositories/index.js';
import { entryView } from '../repositories/entries.js';
import { assertActive, personOf } from '../repositories/load.js';
import { defineService, type ServiceOptions } from '../service/index.js';
import { analyseAdaptation, summaryOf } from './analyse.js';
import {
  brainReader,
  checkBases,
  checkLinks,
  industryFit,
  loadAdaptationFork,
  readAdaptationRow,
  readForkState,
  readLastProposal,
  type BrainState,
  type ForkResource,
  type ForkState,
} from './load.js';
import { ADAPTATION_TYPES, type Adaptation } from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;

/** The title of drafts started to write the main version for a person. */
export const DATA_LINKS_DRAFT_TITLE = 'Data links';

// ------------------------------------------------------------ reading

export interface GetAdaptationInput {
  repositoryId: string;
  /** Read a draft (with its unsaved changes) instead of the main version. */
  draftId?: string;
}

/** Works out the whole adaptation of a version of the fork, inside a transaction. */
export async function buildAdaptation(
  tx: Transaction,
  actor: Actor,
  resource: ForkResource,
  draftId?: string,
): Promise<Adaptation> {
  const fork = await readForkState(tx, resource, draftId);
  const brain = brainReader(tx, actor);
  const linkChecks = await checkLinks(tx, actor, fork, brain);
  const analysis = analyseAdaptation({
    registry: fork.registry,
    state: fork.state,
    linkChecks,
    checkBases: await checkBases(tx, resource, fork),
  });
  const row = await readAdaptationRow(tx, resource.id);
  const lastProposal = await readLastProposal(tx, row?.lastProposalChangeRequestId ?? null);
  return {
    forkRepositoryId: resource.id,
    versionId: fork.versionId,
    ...(fork.draftId !== undefined ? { draftId: fork.draftId } : {}),
    ...analysis,
    industry: await industryFit(tx, actor, resource),
    ...(lastProposal ? { lastProposal } : {}),
  };
}

/**
 * For a fork: what the playbook needs (its data requirements, parameters, where it applies and its
 * automation recipes), what is linked to company data, what is missing, which conditions the
 * company is not shown to meet, and which recipes its linked data makes possible (the API contract
 * getAdaptation). Inside the forking organisation only; anyone else gets NOT_FOUND.
 */
export const getAdaptation = defineService<GetAdaptationInput, ForkResource, Adaptation>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, draftId: UUID },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: ({ tx, actor, input, resource }) => buildAdaptation(tx, actor, resource, input.draftId),
  auditDetails: (out) => ({
    versionId: out.versionId,
    ...(out.draftId ? { draftId: out.draftId } : {}),
    requirements: out.requirements.length,
    gaps: out.gaps.length,
  }),
});

// ------------------------------------------------------------ the adaptations row

interface RecordInput {
  repositoryId: string;
  changeRequestId?: string;
}

/**
 * Records that the fork is being adapted (adaptations): its status and the counts of its main
 * version, refreshed by every adaptation write, and the latest proposal's change request.
 */
export const recordAdaptation = defineService<
  RecordInput,
  ForkResource,
  { status: string; summary: Record<string, unknown> }
>({
  action: 'adaptation.run',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, changeRequestId: UUID },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const fork = await readForkState(tx, resource);
    const linkChecks = await checkLinks(tx, actor, fork, brainReader(tx, actor));
    const analysis = analyseAdaptation({
      registry: fork.registry,
      state: fork.state,
      linkChecks,
      checkBases: await checkBases(tx, resource, fork),
    });
    const summary = summaryOf(analysis, fork.versionId) as unknown as Record<string, unknown>;
    const a = schema.adaptations;
    await tx
      .insert(a)
      .values({
        orgId: resource.orgId,
        forkRepositoryId: resource.id,
        status: analysis.status,
        summary,
        lastProposalChangeRequestId: input.changeRequestId ?? null,
        createdBy: personOf(actor),
      })
      .onConflictDoUpdate({
        target: a.forkRepositoryId,
        set: {
          status: analysis.status,
          summary,
          ...(input.changeRequestId ? { lastProposalChangeRequestId: input.changeRequestId } : {}),
          updatedAt: sql`now()`,
        },
      });
    return { status: analysis.status, summary };
  },
  auditDetails: (out, { input }) => ({
    status: out.status,
    ...(input.changeRequestId ? { changeRequestId: input.changeRequestId } : {}),
  }),
});

// ------------------------------------------------------------ where a write goes

/**
 * People may write to the main version or to a draft; agents only to a draft they own. A fork that
 * requires review moves its main version only through a change request.
 */
export function assertWritable(
  actor: Actor,
  resource: ForkResource,
  draftId?: string,
  what = 'data links',
): void {
  assertActive(resource.row);
  if (draftId !== undefined) return;
  if (actor.kind !== 'user')
    throw new PlaybookError('AGENT_NOT_ALLOWED', {
      message: `An AI agent writes ${what} in a draft it owns. Name the draft; a person then saves it.`,
    });
  if (resource.row.reviewRequired)
    throw new PlaybookError('REVIEW_REQUIRED', {
      message:
        'This fork requires review. Make the change in a draft and propose it as a change request.',
    });
}

/**
 * Writes to the main version for a person: starts a draft, makes the change, saves it and applies
 * it, then discards the draft. Nothing is applied if any step fails, and the draft is discarded.
 */
export async function writeToMain<T>(
  db: Database,
  actor: Actor,
  plan: { repositoryId: string; message: string; draftTitle?: string },
  write: (draftId: string) => Promise<T>,
  changed: (result: T) => boolean,
  options: ServiceOptions,
): Promise<{ result: T; versionId?: string }> {
  const { repositoryId } = plan;
  const draft = await createDraft(
    db,
    actor,
    { repositoryId, title: plan.draftTitle ?? DATA_LINKS_DRAFT_TITLE },
    options,
  );
  const discard = () =>
    deleteDraft(db, actor, { repositoryId, draftId: draft.id }, options).catch(() => undefined);
  let out: { result: T; versionId?: string };
  try {
    const result = await write(draft.id);
    out = { result };
    if (changed(result)) {
      await saveVersion(
        db,
        actor,
        { repositoryId, draftId: draft.id, message: plan.message },
        options,
      );
      const published = await publishDraft(db, actor, { repositoryId, draftId: draft.id }, options);
      out.versionId = published.version.id;
    }
  } catch (error) {
    await discard();
    throw error;
  }
  // The draft now points at the main version; it is housekeeping to remove it. A failure is
  // audited by deleteDraft and leaves only an empty draft behind.
  await discard();
  return out;
}

/** Validation issues of a repository write, at the paths of this service's input. */
export function remapped(error: unknown, from: string, to: string): unknown {
  if (!(error instanceof PlaybookError) || error.code !== 'VALIDATION_FAILED') return error;
  const issues = (error.details as { issues?: ValidationIssue[] } | undefined)?.issues;
  if (!issues) return error;
  return validationError(
    issues.map((i) =>
      i.field.startsWith(from) ? { ...i, field: to + i.field.slice(from.length) } : i,
    ),
  );
}

// ------------------------------------------------------------ linking

export interface LinkRequirementInput {
  repositoryId: string;
  /** The playbook's data requirement (hub.data-requirement) in the fork. */
  requirementId: string;
  /** Write to this draft. Left out, a person's link is applied to the main version. */
  draftId?: string;
  /** The company data: a Company Brain fact, a dataset column or a connected app's tool. */
  source: DataSourceValue;
  /** A formula adjusting the data to what the requirement needs. */
  transformation?: string;
  note?: string;
}

export interface LinkRequirementOutput {
  link: EntryView;
  provenance: EntryProvenance;
  change: 'added' | 'changed' | 'unchanged';
  /** The draft written to, when one was named. */
  draftId?: string;
  /** The main version, when the link was applied to it. */
  versionId?: string;
}

interface LinkPlan {
  repositoryId: string;
  draftId?: string;
  entryId: string;
  requirementTitle: string;
  entry: { typeId: string; typeVersion: number; data: Record<string, unknown> };
  provenance: ProvenanceInput;
  /** The requirement already has exactly this link: nothing is written. */
  unchanged?: { link: EntryView; provenance: EntryProvenance };
}

/** JSON with keys in order, so the same data compares equal however it was built. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** The data requirement of a version, or NOT_FOUND. */
function requirementIn(fork: ForkState, requirementId: string): Entry {
  const requirement = fork.state.get(requirementId);
  if (!requirement || requirement.typeId !== ADAPTATION_TYPES.requirement)
    throw new PlaybookError('NOT_FOUND', {
      message: 'This playbook has no such data requirement.',
    });
  return requirement;
}

/** The data links of a requirement in a version, by entry id. */
export function linksOf(fork: ForkState, requirementId: string): Entry[] {
  return [...fork.state.values()]
    .filter(
      (e) =>
        e.typeId === ADAPTATION_TYPES.link &&
        (e.data.requirement as { entryId?: unknown } | undefined)?.entryId === requirementId,
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The dataset version a link to a column reads now: the current one, or the latest. */
async function datasetVersionOf(tx: Transaction, datasetId: string): Promise<number | null> {
  const d = schema.datasets;
  const [dataset] = await tx
    .select({ current: d.currentVersion })
    .from(d)
    .where(eq(d.id, datasetId))
    .limit(1);
  if (!dataset) return null;
  if (dataset.current !== null) return dataset.current;
  const v = schema.datasetVersions;
  const [latest] = await tx
    .select({ version: max(v.version) })
    .from(v)
    .where(eq(v.datasetId, datasetId));
  return latest?.version ?? null;
}

/**
 * Where a link's data comes from, as provenance sources (pointers): the dataset version and column,
 * the connected app's tool, or the Company Brain fact at its version; and, for a person, their own
 * statement that this is the company's data.
 */
async function linkSources(
  tx: Transaction,
  actor: Actor,
  source: DataSourceValue,
  brain: BrainState | null,
): Promise<SourceRef[]> {
  const sources: SourceRef[] = [];
  switch (source.kind) {
    case 'dataset-column': {
      const version = await datasetVersionOf(tx, source.datasetId);
      if (version !== null)
        sources.push({
          kind: 'dataset',
          datasetId: source.datasetId,
          version,
          column: source.column,
        });
      break;
    }
    case 'connector-tool':
      sources.push({
        kind: 'connector',
        connectionId: source.connectionId,
        toolId: source.toolId,
        retrievedAt: new Date().toISOString(),
      });
      break;
    case 'brain-entry':
      if (brain?.entries.has(source.entryId))
        sources.push({
          kind: 'entry',
          repositoryId: brain.repositoryId,
          entryId: source.entryId,
          commitId: brain.commitId,
          ...(source.field !== undefined ? { fieldPath: `/${source.field}` } : {}),
        });
      break;
  }
  if (actor.kind === 'user')
    sources.push({ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() });
  return sources;
}

/**
 * A person linking a requirement states that this is the company's data for it (verified). An
 * agent's link is an assumption until a person saves it.
 */
function linkBasis(actor: Actor): Basis {
  return actor.kind === 'user' ? 'verified-fact' : 'assumption';
}

const planLink = defineService<LinkRequirementInput, ForkResource, LinkPlan>({
  action: 'adaptation.run',
  input: {
    type: 'object',
    required: ['repositoryId', 'requirementId', 'source'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      requirementId: { type: 'string', pattern: PATTERNS.uuid },
      draftId: UUID,
      source: { type: 'object' },
      transformation: { type: 'string', minLength: 1, maxLength: 2000 },
      note: { type: 'string', minLength: 1, maxLength: 20000 },
    },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    assertWritable(actor, resource, input.draftId);
    const fork = await readForkState(tx, resource, input.draftId);
    const requirement = requirementIn(fork, input.requirementId);
    const requirementTitle = entryTitle(fork.registry, requirement);
    const type = fork.registry.latestType(ADAPTATION_TYPES.link);
    if (!type)
      throw new PlaybookError('INTERNAL', { message: 'The data link type is not installed.' });
    const existing = linksOf(fork, requirement.id)[0];
    const data: Record<string, unknown> = {
      name: requirementTitle.slice(0, 200) || 'Data link',
      requirement: { entryId: requirement.id },
      source: input.source,
      ...(input.transformation !== undefined ? { transformation: input.transformation } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    };
    const entry: Entry = {
      id: existing?.id ?? randomUUID(),
      typeId: type.id,
      typeVersion: type.version,
      data,
    };
    // Checked here, at the input's own paths, before anything is written: the data against its
    // type, then what the source points at in the organisation.
    const issues = await validateEntry(
      fork.registry,
      { id: type.id, version: type.version },
      data,
      {
        resolveEntry: (id) => fork.state.get(id),
      },
    );
    const brain = brainReader(tx, actor);
    if (issues.length === 0)
      issues.push(
        ...(await brainLinkIssues(tx, fork.registry, actor, entry, fork.state, null, {
          brainEntries: async () => (await brain())?.entries ?? new Map(),
        })),
      );
    if (issues.length > 0) throw validationError(issues);
    const provenance: ProvenanceInput = {
      basis: linkBasis(actor),
      sources: await linkSources(tx, actor, input.source, await brain()),
      ai: 'none',
    };
    const plan: LinkPlan = {
      repositoryId: resource.id,
      ...(input.draftId !== undefined ? { draftId: input.draftId } : {}),
      entryId: entry.id,
      requirementTitle,
      entry: { typeId: entry.typeId, typeVersion: entry.typeVersion, data },
      provenance,
    };
    // Linking again to the same data changes nothing: the link keeps the record it was saved with.
    if (
      existing &&
      existing.typeVersion === entry.typeVersion &&
      canonical(existing.data) === canonical(data)
    ) {
      const records = entryProvenanceOf(
        await loadHistoryIndex(tx, resource.id, fork.versionId),
        resource.row.kind,
      );
      plan.unchanged = {
        link: entryView(fork.registry, existing),
        provenance: records[existing.id] ?? {
          entryId: existing.id,
          basis: provenance.basis ?? linkBasis(actor),
          sources: provenance.sources ?? [],
          ai: 'none',
        },
      };
    }
    return plan;
  },
  auditDetails: (out) => ({
    requirementId: (out.entry.data.requirement as { entryId: string }).entryId,
  }),
});

/**
 * Links a data requirement of the playbook to company data in the fork (linkRequirement): a
 * hub.data-link entry, company-private, replacing the requirement's link if it has one. Checked
 * before anything is written; what it points at must exist in the organisation. Returns the link.
 */
export async function linkRequirement(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<LinkRequirementOutput> {
  const plan = await planLink(db, actor, input, options);
  if (plan.unchanged)
    return {
      ...plan.unchanged,
      change: 'unchanged',
      ...(plan.draftId !== undefined ? { draftId: plan.draftId } : {}),
    };
  const put = async (draftId: string) => {
    try {
      return await putDraftEntry(
        db,
        actor,
        {
          repositoryId: plan.repositoryId,
          draftId,
          entryId: plan.entryId,
          entry: plan.entry,
          provenance: plan.provenance,
        },
        options,
      );
    } catch (error) {
      throw remapped(error, '/entry/data/', '/');
    }
  };
  let written: { result: Awaited<ReturnType<typeof put>>; versionId?: string; draftId?: string };
  if (plan.draftId !== undefined)
    written = { result: await put(plan.draftId), draftId: plan.draftId };
  else
    written = await writeToMain(
      db,
      actor,
      {
        repositoryId: plan.repositoryId,
        message: `Linked "${plan.requirementTitle}" to company data`,
      },
      put,
      (result) => result.change !== 'unchanged',
      options,
    );
  await recordAdaptation(db, actor, { repositoryId: plan.repositoryId }, options);
  return {
    link: written.result.entry,
    provenance: written.result.provenance,
    change: written.result.change,
    ...(written.draftId !== undefined ? { draftId: written.draftId } : {}),
    ...(written.versionId !== undefined ? { versionId: written.versionId } : {}),
  };
}

export interface UnlinkRequirementInput {
  repositoryId: string;
  requirementId: string;
  draftId?: string;
}

interface UnlinkPlan {
  repositoryId: string;
  draftId?: string;
  requirementTitle: string;
  linkIds: string[];
}

const planUnlink = defineService<UnlinkRequirementInput, ForkResource, UnlinkPlan>({
  action: 'adaptation.run',
  input: {
    type: 'object',
    required: ['repositoryId', 'requirementId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      requirementId: { type: 'string', pattern: PATTERNS.uuid },
      draftId: UUID,
    },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: async ({ actor, tx, input, resource }) => {
    assertWritable(actor, resource, input.draftId);
    const fork = await readForkState(tx, resource, input.draftId);
    const requirement = requirementIn(fork, input.requirementId);
    const linkIds = linksOf(fork, requirement.id).map((e) => e.id);
    if (linkIds.length === 0)
      throw new PlaybookError('NOT_FOUND', {
        message: 'This requirement is not linked to any data.',
      });
    return {
      repositoryId: resource.id,
      ...(input.draftId !== undefined ? { draftId: input.draftId } : {}),
      requirementTitle: entryTitle(fork.registry, requirement),
      linkIds,
    };
  },
  auditDetails: (out) => ({ links: out.linkIds.length }),
});

/**
 * Removes every data link of a requirement (unlinkRequirement), from the main version for a person
 * or from a named draft. NOT_FOUND when the requirement has no link.
 */
export async function unlinkRequirement(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<{ removedLinkIds: string[]; draftId?: string; versionId?: string }> {
  const plan = await planUnlink(db, actor, input, options);
  const remove = async (draftId: string) => {
    for (const entryId of plan.linkIds)
      await removeDraftEntry(
        db,
        actor,
        { repositoryId: plan.repositoryId, draftId, entryId },
        options,
      );
    return plan.linkIds;
  };
  const written =
    plan.draftId !== undefined
      ? { result: await remove(plan.draftId), draftId: plan.draftId, versionId: undefined }
      : {
          ...(await writeToMain(
            db,
            actor,
            {
              repositoryId: plan.repositoryId,
              message: `Removed the data link for "${plan.requirementTitle}"`,
            },
            remove,
            () => true,
            options,
          )),
          draftId: undefined,
        };
  await recordAdaptation(db, actor, { repositoryId: plan.repositoryId }, options);
  return {
    removedLinkIds: written.result,
    ...(written.draftId !== undefined ? { draftId: written.draftId } : {}),
    ...(written.versionId !== undefined ? { versionId: written.versionId } : {}),
  };
}
