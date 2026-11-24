/**
 * The automation life cycle (C5 lifecycle, C7 automation.*, C9 Automations, WP-31): automations
 * are company-private, versioned hub.automation entries in a fork or the Company Brain, each with
 * an automations row holding its state.
 *
 *   draft -> (a test run succeeds) tested -> approved -> active <-> paused; any -> retired.
 *
 * A test run of the workflow as it stands is required before approval (TEST_RUN_REQUIRED).
 * Approval is by an owner, admin or approver who did not build or change it, never an AI agent
 * (C7 N cell and AGENT_FORBIDDEN), and stores the approved version with its spec hash, which the
 * runner checks before every step. Any edit sends it back to draft ("Needs approval again"), and
 * so does adopting a source update that changes an entry it is based on (returnAutomationsToDraft,
 * called by core/forks). The job queue's schedule is brought into line after every state change.
 *
 * Every spec is checked with the C5 validator (@hub/automation/validate) before it is stored, and
 * again before it is tested, approved or switched on, so it is never stored or run with a problem
 * the safety rules find.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import {
  AUTOMATION_STATES,
  HubError,
  type Actor,
  type AutomationSpec,
  type AutomationState,
  type Entry,
  type InvalidationReason,
  type RepositoryKind,
} from '@hub/contracts';
import { schema, type Database, type Transaction } from '@hub/db';
import { entryHistory, readEntryAt } from '@hub/vcs';
import {
  specInvalidError,
  validateSpecAsActor,
  validationResultForApi,
} from '@hub/automation/validate';
import { loadToolAccess } from '@hub/automation/validate/tools';
import { explain, explanationForApi } from '@hub/automation/explain';
import type { ProvenanceInput } from '../repositories/index.js';
import { registryFor } from '../repositories/index.js';
import {
  loadRepository,
  organisationResource,
  readRepositoryRow,
  type OrganisationResource,
  type RepositoryResource,
} from '../repositories/load.js';
import {
  readApprovedSpec,
  readSpecAt,
  removeSchedule,
  specHash,
  startRun,
  syncAutomationSchedule,
  type RunView,
} from '../runs/index.js';
import { defineService, type Service, type ServiceOptions } from '../service/index.js';
import { draftValues } from './invalidate.js';
import {
  automationViewOf,
  currentSpecOf,
  loadAutomation,
  readRunRow,
  requireSpec,
  settleTested,
  type AutomationRow,
  type CurrentSpec,
  type LifecycleResource,
} from './load.js';
import type { AutomationVersion, AutomationView } from './model.js';
import { automationProvenance, writeEntryToMain, type WrittenEntry } from './write.js';

/** The entry type that holds an automation (C2). */
export const AUTOMATION_TYPE_ID = 'hub.automation';

const UUID = { type: 'string', format: 'uuid' } as const;
const NAME = { type: 'string', minLength: 1, maxLength: 200 } as const;
const MESSAGE = { type: 'string', minLength: 1, maxLength: 2000 } as const;
const PROVENANCE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    basis: { type: 'string' },
    sources: { type: 'array', maxItems: 50, items: { type: 'object' } },
    ai: { type: 'string' },
    aiCallId: { type: 'string' },
    acceptedBy: { type: 'string' },
  },
} as const;
const AUTOMATION_INPUT = {
  type: 'object',
  required: ['automationId'],
  additionalProperties: false,
  properties: { automationId: UUID },
} as const;

// ------------------------------------------------------------ helpers

/** The spec checked as the actor, or AUTOMATION_INVALID listing every issue. */
async function requireValid(
  db: Database,
  actor: Actor,
  spec: unknown,
  automationId: string,
): Promise<AutomationSpec> {
  const validation = await validateSpecAsActor(db, actor, spec, { automationId });
  if (!validation.ok) throw specInvalidError(validation.issues);
  return spec as AutomationSpec;
}

function retired(): HubError {
  return new HubError('AUTOMATION_NOT_APPROVED', {
    message: 'This automation has been retired. Create a new one instead.',
  });
}

/** A step of the life cycle that does not fit the automation's state now. */
function notInState(message: string): HubError {
  return new HubError('CONFLICT_STALE', { message });
}

async function updateRow(
  tx: Transaction,
  id: string,
  values: Partial<typeof schema.automations.$inferInsert>,
): Promise<AutomationRow> {
  const [row] = await tx
    .update(schema.automations)
    .set({ ...values, updatedAt: new Date().toISOString() })
    .where(eq(schema.automations.id, id))
    .returning();
  return row!;
}

/** The automation as it stands, with a succeeded test run recorded first (draft to tested). */
async function settled(
  tx: Transaction,
  row: AutomationRow,
): Promise<{ row: AutomationRow; current: CurrentSpec }> {
  const current = await currentSpecOf(tx, row);
  return { row: await settleTested(tx, row, current), current };
}

/**
 * Brings the job queue's schedule into line after a state change (WP-29 syncAutomationSchedule).
 * An AI agent may not manage schedules (automation.pause); the only state change an agent makes is
 * back to draft, so its automation's schedule is simply removed.
 */
async function syncSchedule(
  db: Database,
  actor: Actor,
  automationId: string,
  options: ServiceOptions | undefined,
): Promise<void> {
  if (actor.kind === 'agent') await removeSchedule(db, automationId);
  else await syncAutomationSchedule(db, actor, { automationId }, options);
}

/** Per database, as validation and tool lookups open their own transactions on it. */
function perDatabase<T>(make: (db: Database) => T): (db: Database) => T {
  const cache = new WeakMap<Database, T>();
  return (db) => {
    let made = cache.get(db);
    if (!made) {
      made = make(db);
      cache.set(db, made);
    }
    return made;
  };
}

interface Changed {
  automation: AutomationView;
  written?: WrittenEntry & { repositoryKind: RepositoryKind };
  from?: AutomationState;
}

function contentChanges(out: Changed, kind: RepositoryKind) {
  return {
    repositoryKind: out.written?.repositoryKind ?? kind,
    changedEntryIds: out.written ? [out.written.provenance.entryId] : [],
    records: out.written ? [out.written.provenance] : [],
  };
}

// ------------------------------------------------------------ create

export interface CreateAutomationInput {
  /** A fork (knowledge repository) or the Company Brain of the actor's organisation. */
  repositoryId: string;
  name: string;
  description?: string;
  /** The hub.automation-recipe entry in the same repository it was built from. */
  recipeEntryId?: string;
  spec: AutomationSpec;
  /** Version message. Defaults to "Added the automation ...". */
  message?: string;
  /** Automation generation (WP-33): proposed rather than built by hand. */
  generated?: boolean;
  /** The entry's provenance (C4). Defaults by repository kind, written by a person. */
  provenance?: ProvenanceInput;
}

const createFor = perDatabase((db) =>
  defineService<CreateAutomationInput, RepositoryResource, Changed>({
    action: 'automation.edit',
    resourceKind: 'repository',
    input: {
      type: 'object',
      required: ['repositoryId', 'name', 'spec'],
      additionalProperties: false,
      properties: {
        repositoryId: UUID,
        name: NAME,
        description: { type: 'string', maxLength: 50_000 },
        recipeEntryId: UUID,
        spec: { type: 'object' },
        message: MESSAGE,
        generated: { type: 'boolean' },
        provenance: PROVENANCE,
      },
    },
    // C7 brain-private: automations exist only inside their organisation.
    load: async (tx, input, actor) => {
      const resource = await loadRepository(tx, input.repositoryId);
      return resource && resource.orgId === actor.orgId ? resource : null;
    },
    act: async ({ tx, actor, input, resource }) => {
      const repository = resource.row;
      const id = randomUUID();
      const entryId = randomUUID();
      const spec = await requireValid(db, actor, input.spec, id);
      const registry = await registryFor(tx);
      const entry: Entry = {
        id: entryId,
        typeId: AUTOMATION_TYPE_ID,
        typeVersion: registry.latestType(AUTOMATION_TYPE_ID)!.version,
        data: {
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.recipeEntryId ? { recipe: { entryId: input.recipeEntryId } } : {}),
          spec,
        },
      };
      const provenance = automationProvenance(actor, repository, entryId, input.provenance);
      const written = await writeEntryToMain(
        tx,
        actor,
        repository,
        entry,
        provenance,
        input.message ?? `Added the automation "${input.name}"`,
      );
      const [row] = await tx
        .insert(schema.automations)
        .values({
          id,
          orgId: repository.orgId,
          repositoryId: repository.id,
          entryId,
          name: input.name,
          state: 'draft',
          createdByKind: actor.kind,
          createdById: actor.id,
          generated: input.generated ?? false,
        })
        .returning();
      const current: CurrentSpec = {
        commitId: written.commit.id,
        entry,
        spec,
        hash: specHash(spec),
      };
      return {
        automation: await automationViewOf(tx, row!, current),
        written: { ...written, repositoryKind: repository.kind },
      };
    },
    provenance: (out, { resource }) => contentChanges(out, resource.row.kind),
    auditDetails: (out) => ({
      automationId: out.automation.id,
      versionId: out.automation.versionId,
      generated: out.automation.generated,
    }),
  }),
);

/**
 * Creates a draft automation (C9 createAutomation): its workflow is checked against C5 and the
 * organisation's connections (AUTOMATION_INVALID listing every issue), then saved as a new
 * hub.automation entry in the repository's main version. It cannot run until a person tests and
 * approves it.
 */
export async function createAutomation(
  db: Database,
  actor: Actor,
  input: CreateAutomationInput,
  options?: ServiceOptions,
): Promise<AutomationView> {
  return (await createFor(db)(db, actor, input, options)).automation;
}

// ------------------------------------------------------------ read

/** One automation with its workflow as it stands (C9 getAutomation). */
export const getAutomation = defineService<
  { automationId: string },
  LifecycleResource,
  AutomationView
>({
  action: 'automation.view',
  resourceKind: 'automation',
  input: AUTOMATION_INPUT,
  load: (tx, input) => loadAutomation(tx, input.automationId),
  act: async ({ tx, resource }) => {
    const { row, current } = await settled(tx, resource.row);
    return automationViewOf(tx, row, current);
  },
  auditDetails: (out) => ({ automationId: out.id }),
});

export interface ListAutomationsInput {
  orgId?: string;
  state?: AutomationState;
  repositoryId?: string;
}

/** The organisation's automations, newest first (C9 listAutomations), optionally in one state. */
export const listAutomations = defineService<
  ListAutomationsInput,
  OrganisationResource,
  AutomationView[]
>({
  action: 'automation.view',
  resourceKind: 'organisation',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      orgId: { type: 'string', minLength: 1 },
      state: { enum: [...AUTOMATION_STATES] },
      repositoryId: UUID,
    },
  },
  load: async (_tx, input, actor) => organisationResource(actor, input.orgId),
  act: async ({ tx, input, resource }) => {
    const a = schema.automations;
    const rows = await tx
      .select()
      .from(a)
      .where(
        and(
          eq(a.orgId, resource.id),
          input.repositoryId ? eq(a.repositoryId, input.repositoryId) : undefined,
        ),
      )
      .orderBy(desc(a.createdAt), desc(a.id));
    const out: AutomationView[] = [];
    for (const found of rows) {
      const { row, current } = await settled(tx, found);
      if (input.state && row.state !== input.state) continue;
      out.push(await automationViewOf(tx, row, current));
    }
    return out;
  },
  auditDetails: (out) => ({ count: out.length }),
});

/**
 * Every version of an automation's workflow, newest first, each with the workflow it held: the
 * history of its entry, across every version of its repository (C5: an automation is a versioned
 * spec).
 */
export const listAutomationVersions = defineService<
  { automationId: string },
  LifecycleResource,
  AutomationVersion[]
>({
  action: 'automation.view',
  resourceKind: 'automation',
  input: AUTOMATION_INPUT,
  load: (tx, input) => loadAutomation(tx, input.automationId),
  act: async ({ tx, resource }) => {
    const row = resource.row;
    const versions = await entryHistory(tx, row.repositoryId, { ref: 'main' }, row.entryId);
    const out: AutomationVersion[] = [];
    for (const v of versions) {
      const base = {
        versionId: v.commit.id,
        author: v.commit.author,
        message: v.commit.message,
        createdAt: v.commit.createdAt,
        change: v.change,
      };
      if (v.change === 'removed') {
        out.push({ ...base, approved: false });
        continue;
      }
      const entry = await readEntryAt(tx, row.repositoryId, v.commit.id, row.entryId);
      const spec = (entry.data as { spec?: AutomationSpec }).spec;
      const hash = spec ? specHash(spec) : undefined;
      const name = (entry.data as { name?: unknown }).name;
      out.push({
        ...base,
        ...(spec ? { spec, specHash: hash } : {}),
        ...(typeof name === 'string' ? { name } : {}),
        approved: !!hash && hash === row.approvedSpecHash,
      });
    }
    return out;
  },
  auditDetails: (out, { input }) => ({ automationId: input.automationId, count: out.length }),
});

// ------------------------------------------------------------ check and explain

/** C9 ValidationResult. */
export interface AutomationValidation {
  valid: boolean;
  issues: { rule: string; stepId?: string; message: string; field: string; code: string }[];
}

const validateFor = perDatabase((db) =>
  defineService<{ automationId: string }, LifecycleResource, AutomationValidation>({
    action: 'automation.view',
    resourceKind: 'automation',
    input: AUTOMATION_INPUT,
    load: (tx, input) => loadAutomation(tx, input.automationId),
    act: async ({ tx, actor, resource }) => {
      const { spec } = requireSpec(await currentSpecOf(tx, resource.row));
      return validationResultForApi(
        await validateSpecAsActor(db, actor, spec, { automationId: resource.id }),
      );
    },
    auditDetails: (out) => ({ valid: out.valid, issues: out.issues.length }),
  }),
);

/**
 * Checks the workflow as it stands against the C5 safety rules and the organisation's connections
 * now (C9 validateAutomation). A connection lost since it was saved shows here.
 */
export function validateAutomation(
  db: Database,
  actor: Actor,
  input: { automationId: string },
  options?: ServiceOptions,
): Promise<AutomationValidation> {
  return validateFor(db)(db, actor, input, options);
}

/** C9 Explanation. */
export interface AutomationExplanation {
  trigger: string;
  steps: { stepId: string; label: string; explanation: string; risk: string }[];
  [key: string]: unknown;
}

const explainFor = perDatabase((db) =>
  defineService<{ automationId: string }, LifecycleResource, AutomationExplanation>({
    action: 'automation.view',
    resourceKind: 'automation',
    input: AUTOMATION_INPUT,
    load: (tx, input) => loadAutomation(tx, input.automationId),
    act: async ({ tx, actor, resource }) => {
      const { spec } = requireSpec(await currentSpecOf(tx, resource.row));
      const tools = await loadToolAccess(db, actor);
      return explanationForApi(explain(spec, { tools })) as AutomationExplanation;
    },
    auditDetails: (out) => ({ steps: out.steps.length }),
  }),
);

/** A plain-language explanation of each step of the workflow as it stands (C9 explainAutomation). */
export function explainAutomation(
  db: Database,
  actor: Actor,
  input: { automationId: string },
  options?: ServiceOptions,
): Promise<AutomationExplanation> {
  return explainFor(db)(db, actor, input, options);
}

// ------------------------------------------------------------ edit

export interface UpdateAutomationSpecInput {
  automationId: string;
  spec: AutomationSpec;
  /** Version message. Defaults to "Changed the workflow of ...". */
  message?: string;
}

const updateFor = perDatabase((db) =>
  defineService<UpdateAutomationSpecInput, LifecycleResource, Changed>({
    action: 'automation.edit',
    resourceKind: 'automation',
    input: {
      type: 'object',
      required: ['automationId', 'spec'],
      additionalProperties: false,
      properties: { automationId: UUID, spec: { type: 'object' }, message: MESSAGE },
    },
    load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true }),
    act: async ({ tx, actor, input, resource }) => {
      const before = resource.row;
      if (before.state === 'retired') throw retired();
      const spec = await requireValid(db, actor, input.spec, before.id);
      const current = await currentSpecOf(tx, before);
      const hash = specHash(spec);
      if (hash === current.hash) {
        // The workflow is already this. When it differs from the approved one (it was changed in
        // the repository outside the life cycle), taking it as the automation's sends it back to
        // draft with no new version; otherwise nothing changes.
        const approvedOther =
          !!before.approvedSpecHash &&
          before.approvedSpecHash !== hash &&
          before.state !== 'draft' &&
          before.state !== 'tested';
        if (!approvedOther) {
          const { row } = await settled(tx, before);
          return { automation: await automationViewOf(tx, row, current) };
        }
        const row = await updateRow(tx, before.id, draftValues('edited'));
        return { automation: await automationViewOf(tx, row, current), from: before.state };
      }
      const repository = await readRepositoryRow(tx, before.repositoryId);
      if (!repository) throw new HubError('NOT_FOUND');
      const entry: Entry = current.entry
        ? { ...current.entry, data: { ...current.entry.data, spec } }
        : {
            id: before.entryId,
            typeId: AUTOMATION_TYPE_ID,
            typeVersion: (await registryFor(tx)).latestType(AUTOMATION_TYPE_ID)!.version,
            data: { name: before.name, spec },
          };
      const written = await writeEntryToMain(
        tx,
        actor,
        repository,
        entry,
        automationProvenance(actor, repository, entry.id),
        input.message ?? `Changed the workflow of "${before.name}"`,
      );
      // C5 lifecycle rule 3: any edit sends it back to draft, its test and approval withdrawn.
      const row = await updateRow(
        tx,
        before.id,
        draftValues(
          before.state === 'draft'
            ? (before.invalidatedReason as InvalidationReason | null)
            : 'edited',
        ),
      );
      const after: CurrentSpec = { commitId: written.commit.id, entry, spec, hash };
      return {
        automation: await automationViewOf(tx, row, after),
        written: { ...written, repositoryKind: repository.kind },
        from: before.state,
      };
    },
    provenance: (out) => contentChanges(out, 'knowledge'),
    auditDetails: (out) => ({
      versionId: out.automation.versionId,
      changed: !!out.written,
      ...(out.from ? { from: out.from, to: out.automation.state } : {}),
    }),
  }),
);

/**
 * Edits the workflow (C9 updateAutomationSpec): checked as on create, then saved as a new version
 * of its entry. Any change sends the automation back to draft, so an active automation is switched
 * off and needs a test run and approval again. The same workflow again changes nothing.
 */
export async function updateAutomationSpec(
  db: Database,
  actor: Actor,
  input: UpdateAutomationSpecInput,
  options?: ServiceOptions,
): Promise<AutomationView> {
  const out = await updateFor(db)(db, actor, input, options);
  if (out.from && out.from !== 'draft') await syncSchedule(db, actor, out.automation.id, options);
  return out.automation;
}

// ------------------------------------------------------------ name and description

export interface UpdateAutomationInput {
  automationId: string;
  /** The new name. Left out, the name stays. */
  name?: string;
  /** The new description; an empty one removes it. Left out, the description stays. */
  description?: string;
  /** Version message. Defaults to "Renamed ..." or "Changed the description of ...". */
  message?: string;
}

const detailsFor = defineService<UpdateAutomationInput, LifecycleResource, Changed>({
  action: 'automation.edit',
  resourceKind: 'automation',
  input: {
    type: 'object',
    required: ['automationId'],
    additionalProperties: false,
    properties: {
      automationId: UUID,
      name: { ...NAME, pattern: '\\S' },
      description: { type: 'string', maxLength: 50_000 },
      message: MESSAGE,
    },
  },
  load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    const before = resource.row;
    if (before.state === 'retired') throw retired();
    const current = await currentSpecOf(tx, before);
    const { entry } = requireSpec(current);
    const name = input.name?.trim() ?? before.name;
    const oldDescription =
      typeof entry.data.description === 'string' ? entry.data.description : undefined;
    const description =
      input.description === undefined ? oldDescription : input.description.trim() || undefined;
    if (name === before.name && name === entry.data.name && description === oldDescription)
      return { automation: await automationViewOf(tx, before, current) };
    const repository = await readRepositoryRow(tx, before.repositoryId);
    if (!repository) throw new HubError('NOT_FOUND');
    // The workflow itself is not touched, so its test run and approval stand: the name and
    // description are labels people read, not something a run does.
    const { description: _dropped, ...rest } = entry.data;
    void _dropped;
    const next: Entry = {
      ...entry,
      data: { ...rest, name, ...(description !== undefined ? { description } : {}) },
    };
    const written = await writeEntryToMain(
      tx,
      actor,
      repository,
      next,
      automationProvenance(actor, repository, entry.id),
      input.message ??
        (name !== before.name
          ? `Renamed "${before.name}" to "${name}"`
          : `Changed the description of "${name}"`),
    );
    const row = name === before.name ? before : await updateRow(tx, before.id, { name });
    const after: CurrentSpec = { ...current, commitId: written.commit.id, entry: next };
    return {
      automation: await automationViewOf(tx, row, after),
      written: { ...written, repositoryKind: repository.kind },
    };
  },
  provenance: (out) => contentChanges(out, 'knowledge'),
  auditDetails: (out) => ({ versionId: out.automation.versionId, changed: !!out.written }),
});

/**
 * Changes an automation's name or description (C9 updateAutomation, change request 039), saved as
 * a new version of its entry. The workflow is unchanged, so the automation keeps its state, its
 * test run and its approval; the person who made the change counts among its authors, so they
 * cannot approve it later. A retired automation cannot be changed.
 */
export async function updateAutomation(
  db: Database,
  actor: Actor,
  input: UpdateAutomationInput,
  options?: ServiceOptions,
): Promise<AutomationView> {
  return (await detailsFor(db, actor, input, options)).automation;
}

// ------------------------------------------------------------ test run

const prepareTestFor = perDatabase((db) =>
  defineService<
    { automationId: string },
    LifecycleResource,
    { spec: AutomationSpec; commitId: string }
  >({
    action: 'automation.test-run',
    resourceKind: 'automation',
    input: AUTOMATION_INPUT,
    load: (tx, input) => loadAutomation(tx, input.automationId),
    act: async ({ tx, actor, resource }) => {
      if (resource.row.state === 'retired') throw retired();
      const current = await currentSpecOf(tx, resource.row);
      const { spec } = requireSpec(current);
      await requireValid(db, actor, spec, resource.id);
      return { spec, commitId: current.commitId };
    },
    auditDetails: (out) => ({ versionId: out.commitId }),
  }),
);

/** Records a test run as the automation's latest, the one approval needs. */
const recordTestRun = defineService<
  { automationId: string; runId: string },
  LifecycleResource,
  { automationId: string; runId: string }
>({
  action: 'automation.test-run',
  resourceKind: 'automation',
  input: {
    type: 'object',
    required: ['automationId', 'runId'],
    additionalProperties: false,
    properties: { automationId: UUID, runId: UUID },
  },
  load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true }),
  act: async ({ tx, input, resource }) => {
    const row = resource.row;
    const run = await readRunRow(tx, input.runId);
    if (!run || run.automationId !== row.id || run.mode !== 'test') throw new HubError('NOT_FOUND');
    if (row.state !== 'retired')
      await updateRow(tx, row.id, {
        lastTestRunId: run.id,
        testedCommitId: run.specCommitId,
        // A new test replaces the one approval was waiting on: tested again only once it succeeds.
        ...(row.state === 'tested' ? { state: 'draft' as const } : {}),
      });
    return { automationId: row.id, runId: run.id };
  },
  auditDetails: (out) => ({ runId: out.runId }),
});

export interface TestRunAutomationInput {
  automationId: string;
  /** Values for the inputs bound to run-input (C9 RunRequest.inputs). */
  inputs?: Record<string, unknown>;
}

/**
 * Starts a test run of the workflow as it stands (C9 testRunAutomation): every side effect is
 * simulated and labelled (C5 lifecycle rule 1). The workflow is checked first. Once the run
 * succeeds, the automation is tested and ready for approval. AI agents may test.
 */
export async function testRunAutomation(
  db: Database,
  actor: Actor,
  input: TestRunAutomationInput,
  options?: ServiceOptions,
): Promise<RunView> {
  const { spec, commitId } = await prepareTestFor(db)(
    db,
    actor,
    { automationId: input?.automationId },
    options,
  );
  const run = await startRun(
    db,
    actor,
    {
      automationId: input.automationId,
      mode: 'test',
      spec,
      specCommitId: commitId,
      ...(input.inputs !== undefined ? { inputs: input.inputs } : {}),
    },
    options,
  );
  await recordTestRun(db, actor, { automationId: input.automationId, runId: run.id }, options);
  return run;
}

// ------------------------------------------------------------ approve

const approveFor = perDatabase((db) =>
  defineService<{ automationId: string }, LifecycleResource, Changed>({
    action: 'automation.approve',
    resourceKind: 'automation',
    input: AUTOMATION_INPUT,
    // The N cell refuses everyone who built or changed it (SELF_APPROVAL_NOT_ALLOWED).
    load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true, authors: true }),
    act: async ({ tx, actor, resource }) => {
      const { row: before, current } = await settled(tx, resource.row);
      if (before.state === 'retired') throw retired();
      if (before.state === 'approved')
        return { automation: await automationViewOf(tx, before, current) };
      if (before.state === 'active' || before.state === 'paused')
        throw notInState('This automation is already approved.');
      const run = before.lastTestRunId ? await readRunRow(tx, before.lastTestRunId) : null;
      if (before.state === 'draft') {
        const message = !run
          ? 'Run a test of this automation before asking for approval.'
          : run.status === 'succeeded'
            ? 'The workflow changed after its test run. Test it again before approval.'
            : run.status === 'failed' || run.status === 'cancelled'
              ? 'The last test run did not complete. Fix the problem and test it again.'
              : 'The test run has not finished yet. Approve it once it has completed.';
        throw new HubError('TEST_RUN_REQUIRED', { message });
      }
      // Tested: the test run succeeded on exactly the workflow as it stands.
      const { spec, hash } = requireSpec(current);
      if (!run || run.specHash !== hash || !before.testedCommitId)
        throw new HubError('TEST_RUN_REQUIRED', {
          message: 'The workflow changed after its test run. Test it again before approval.',
        });
      const tested = await readSpecAt(tx, before, before.testedCommitId);
      if (specHash(tested) !== hash)
        throw new HubError('TEST_RUN_REQUIRED', {
          message: 'The workflow changed after its test run. Test it again before approval.',
        });
      await requireValid(db, actor, spec, before.id);
      const row = await updateRow(tx, before.id, {
        state: 'approved',
        invalidatedReason: null,
        approvedCommitId: before.testedCommitId,
        approvedSpecHash: hash,
        approvedBy: actor.id,
        approvedAt: new Date().toISOString(),
      });
      return { automation: await automationViewOf(tx, row, current), from: before.state };
    },
    auditDetails: (out) => ({
      approvedVersionId: out.automation.approvedVersionId,
      specHash: out.automation.approvedSpecHash,
    }),
  }),
);

/**
 * Approves the tested version (C9 approveAutomation). Needs a succeeded test run of the workflow
 * as it stands (TEST_RUN_REQUIRED), an owner, admin or approver who did not build or change it
 * (SELF_APPROVAL_NOT_ALLOWED) and never an AI agent (AGENT_NOT_ALLOWED). Stores the version and its
 * spec hash: the only version live runs may execute.
 */
export async function approveAutomation(
  db: Database,
  actor: Actor,
  input: { automationId: string },
  options?: ServiceOptions,
): Promise<AutomationView> {
  return (await approveFor(db)(db, actor, input, options)).automation;
}

// ------------------------------------------------------------ switch on, pause, retire

const activateFor = perDatabase((db) =>
  defineService<{ automationId: string }, LifecycleResource, Changed>({
    action: 'automation.activate',
    resourceKind: 'automation',
    input: AUTOMATION_INPUT,
    load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true }),
    act: async ({ tx, actor, resource }) => {
      const { row: before, current } = await settled(tx, resource.row);
      if (before.state === 'retired') throw retired();
      if (before.state === 'active')
        return { automation: await automationViewOf(tx, before, current), from: before.state };
      if (before.state === 'draft' || before.state === 'tested')
        throw new HubError('AUTOMATION_NOT_APPROVED', {
          message:
            before.state === 'draft'
              ? 'This automation needs a test run and an approval before it can be switched on.'
              : 'This automation needs an approval before it can be switched on.',
        });
      // Approved or paused: the approved version, unchanged since, and still valid now.
      const { spec } = await readApprovedSpec(tx, before);
      if (current.hash !== before.approvedSpecHash)
        throw new HubError('AUTOMATION_NOT_APPROVED', {
          message:
            'The workflow changed after it was approved. Test it and have it approved again.',
        });
      await requireValid(db, actor, spec, before.id);
      const row = await updateRow(tx, before.id, {
        state: 'active',
        pausedReason: null,
        activatedBy: actor.id,
        activatedAt: new Date().toISOString(),
      });
      return { automation: await automationViewOf(tx, row, current), from: before.state };
    },
    auditDetails: (out) => ({
      from: out.from,
      approvedVersionId: out.automation.approvedVersionId,
    }),
  }),
);

/**
 * Switches on an approved (or paused) automation (C9 activateAutomation). Refused with
 * AUTOMATION_NOT_APPROVED without a test run and an approval, or when the workflow changed since
 * it was approved. Scheduled and event runs then act as the person who switched it on.
 */
export async function activateAutomation(
  db: Database,
  actor: Actor,
  input: { automationId: string },
  options?: ServiceOptions,
): Promise<AutomationView> {
  const out = await activateFor(db)(db, actor, input, options);
  await syncSchedule(db, actor, out.automation.id, options);
  return out.automation;
}

function defineMove(
  action: 'automation.pause' | 'automation.retire',
  to: 'paused' | 'retired',
): Service<{ automationId: string }, Changed> {
  return defineService<{ automationId: string }, LifecycleResource, Changed>({
    action,
    resourceKind: 'automation',
    input: AUTOMATION_INPUT,
    load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true }),
    act: async ({ tx, resource }) => {
      const { row: before, current } = await settled(tx, resource.row);
      if (before.state === to)
        return { automation: await automationViewOf(tx, before, current), from: before.state };
      if (before.state === 'retired') throw retired();
      if (to === 'paused' && before.state !== 'active')
        throw notInState('Only an automation that is switched on can be paused.');
      // Why it is paused is shown with the paused state (change request 027).
      const row = await updateRow(tx, before.id, {
        state: to,
        pausedReason: to === 'paused' ? 'by-person' : null,
      });
      return { automation: await automationViewOf(tx, row, current), from: before.state };
    },
    auditDetails: (out) => ({ from: out.from, to }),
  });
}

const pause = defineMove('automation.pause', 'paused');
const retire = defineMove('automation.retire', 'retired');

/** Pauses an active automation (C9 pauseAutomation): runs under way stop before their next step. */
export async function pauseAutomation(
  db: Database,
  actor: Actor,
  input: { automationId: string },
  options?: ServiceOptions,
): Promise<AutomationView> {
  const out = await pause(db, actor, input, options);
  await syncSchedule(db, actor, out.automation.id, options);
  return out.automation;
}

/** Retires an automation for good (C9 retireAutomation): it never runs again, not even as a test. */
export async function retireAutomation(
  db: Database,
  actor: Actor,
  input: { automationId: string },
  options?: ServiceOptions,
): Promise<AutomationView> {
  const out = await retire(db, actor, input, options);
  await syncSchedule(db, actor, out.automation.id, options);
  return out.automation;
}
