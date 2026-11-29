/**
 * Automation generation (generateAutomation and listAutomationRecommendations): a company-specific
 * automation proposed from an adapted playbook's recipe, or from a description in plain language.
 *
 * 1. **From a recipe**: when the recipe has a workflow template and every data requirement it
 *    needs is linked to company data (core/adaptation), the workflow is built directly, without
 *    AI: each requirement binding is replaced by what its data link points at, so nothing is left
 *    as a placeholder. A requirement that is not linked yet is VALIDATION_FAILED, naming each.
 *    A recipe with no template is proposed by AI from the recipe and the data links.
 * 2. **From a description**: AI proposes the workflow, through the AI gateway, from the
 *    organisation's own sources only (sources.ts).
 * 3. **Every proposal passes the automation spec validator** (@playbook/automation/validate, as the
 * actor, against the organisation's app actions and the sources given) before it is saved or shown.
 * A proposal from AI that fails is AI_OUTPUT_INVALID listing every problem, audited, and never
 * stored.
 * 4. **Proposals arrive as draft automations** (core/automations createAutomation, `generated`),
 *    with an explanation worked out from the validated workflow and a list of assumptions. A
 *    draft never runs: a person tests it and someone else approves it first (lifecycle).
 * 5. **Recommendations**: every recipe of the organisation's forks, with whether its linked data
 *    makes it possible.
 */
import { and, eq, isNotNull } from 'drizzle-orm';
import {
  PlaybookError,
  STATUS_LABELS,
  validationError,
  type Actor,
  type AutomationSpec,
  type Binding,
  type Entry,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Database, type Transaction } from '@playbook/db';
import type { TypeRegistry } from '@playbook/ontology';
import { entryTitle, readRef, readVersion } from '@playbook/vcs';
import { specInvalidError, validateSpecAsActor } from '@playbook/automation/validate';
import { loadToolAccess } from '@playbook/automation/validate/tools';
import { explain } from '@playbook/automation/explain';
import { analyseAdaptation, type Analysis } from '../adaptation/analyse.js';
import { brainReader, checkLinks, linkSource } from '../adaptation/load.js';
import { ADAPTATION_TYPES } from '../adaptation/model.js';
import { aiGateway } from '../ai-gateway/index.js';
import { createAutomation } from '../automations/index.js';
import { ensureBrain } from '../brain/index.js';
import { isCompanyPrivateEntry, registryFor, type ProvenanceInput } from '../repositories/index.js';
import { stateOf } from '../repositories/entries.js';
import {
  assertActive,
  loadRepository,
  organisationResource,
  personOf,
  type OrganisationResource,
  type RepositoryResource,
} from '../repositories/load.js';
import type { RepositoryRow } from '../repositories/model.js';
import { inputSchema, defineService, type ServiceOptions } from '../service/index.js';
import {
  GENERATION_PURPOSE,
  GENERATION_SOURCES,
  MAX_DESCRIPTION_LENGTH,
  MAX_GENERATION_SOURCES,
  type AutomationRecommendation,
  type GenerateAutomationInput,
  type GeneratedAutomation,
  type ListAutomationRecommendationsInput,
} from './model.js';
import {
  GENERATION_INSTRUCTIONS,
  GENERATION_OUTPUT_SCHEMA,
  descriptionTask,
  recipeTask,
  type GenerationOutput,
} from './prompt.js';
import {
  allSteps,
  basedOnFor,
  bindingForLink,
  explanationLines,
  referenceIds,
  requirementIdsOf,
  resolveTemplate,
} from './recipe.js';
import {
  GENERATION_SOURCE_READERS,
  datasetSources,
  usableTools,
  type PromptSource,
} from './sources.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const RECIPE_TYPE = ADAPTATION_TYPES.recipe;
/** Most sources a generated automation's provenance lists (core/automations' limit). */
const MAX_PROVENANCE_SOURCES = 50;

type ResolveBinding = (binding: Binding) => Promise<boolean>;

// ------------------------------------------------------------ reading a repository

interface RepositoryState {
  registry: TypeRegistry;
  versionId: string;
  state: Map<string, Entry>;
}

async function readMain(tx: Transaction, repositoryId: string): Promise<RepositoryState> {
  const registry = await registryFor(tx);
  const main = await readRef(tx, repositoryId, 'main');
  const version = await readVersion(tx, repositoryId, main.commitId);
  return { registry, versionId: main.commitId, state: stateOf(version) };
}

const isFork = (row: RepositoryRow) =>
  Boolean(row.forkOfRepositoryId && row.forkOfReleaseId && row.forkOfCommitId);

/** The adaptation of a fork as it stands: its requirements, links and opportunities. */
async function analyseFork(
  tx: Transaction,
  actor: Actor,
  read: RepositoryState,
): Promise<Analysis> {
  const linkChecks = await checkLinks(
    tx,
    actor,
    { registry: read.registry, state: read.state, versionId: read.versionId },
    brainReader(tx, actor),
  );
  return analyseAdaptation({ registry: read.registry, state: read.state, linkChecks });
}

const byTitle = (registry: TypeRegistry) => (a: Entry, b: Entry) =>
  a.typeId.localeCompare(b.typeId) ||
  entryTitle(registry, a).localeCompare(entryTitle(registry, b)) ||
  a.id.localeCompare(b.id);

// ------------------------------------------------------------ the plan

interface DirectPlan {
  kind: 'direct';
  name: string;
  description?: string;
  spec: AutomationSpec;
  assumptions: string[];
  /** The recipe and the data links used, as the automation's sources. */
  sources: SourceRef[];
}

interface AiPlan {
  kind: 'ai';
  task: string;
  sources: PromptSource[];
  /** Sources left out of the prompt because of the limit. */
  leftOut: number;
}

interface Plan {
  repositoryId: string;
  repositoryKind: RepositoryRow['kind'];
  versionId: string;
  state: Map<string, Entry>;
  registry: TypeRegistry;
  recipe?: Entry;
  requestedBy: string;
  work: DirectPlan | AiPlan;
}

interface PrepareInput {
  from: (typeof GENERATION_SOURCES)[number];
  repositoryId: string;
  recipeEntryId?: string;
  description?: string;
}

/** The recipe of a fork, or VALIDATION_FAILED at /recipeEntryId. */
function recipeOf(read: RepositoryState, recipeEntryId: string): Entry {
  const recipe = read.state.get(recipeEntryId);
  if (!recipe || recipe.typeId !== RECIPE_TYPE)
    throw validationError([
      {
        field: '/recipeEntryId',
        code: 'invalid-reference',
        message: 'This is not an automation recipe of this playbook.',
      },
    ]);
  return recipe;
}

function templateOf(recipe: Entry): AutomationSpec | undefined {
  const template = recipe.data.specTemplate;
  return template !== null && typeof template === 'object' && !Array.isArray(template)
    ? (template as AutomationSpec)
    : undefined;
}

/**
 * The bindings for the requirements a recipe needs, from the fork's usable data links, or
 * VALIDATION_FAILED naming each requirement that is not linked yet.
 */
function linkedBindings(
  read: RepositoryState,
  analysis: Analysis,
  needed: readonly string[],
): Map<string, { binding: Binding; link: Entry; title: string }> {
  const byId = new Map(analysis.requirements.map((r) => [r.entryId, r]));
  const issues: ValidationIssue[] = [];
  const out = new Map<string, { binding: Binding; link: Entry; title: string }>();
  for (const id of needed) {
    const requirement = byId.get(id);
    if (!requirement) {
      issues.push({
        field: '/recipeEntryId',
        code: 'invalid-reference',
        message:
          'The recipe needs a data requirement that is no longer in this playbook. Ask the author to correct the recipe, or build the automation by hand.',
      });
      continue;
    }
    const link = requirement.link ? read.state.get(requirement.link.id) : undefined;
    const source = link ? linkSource(link) : undefined;
    if (!requirement.linked || !link || !source) {
      issues.push({
        field: '/recipeEntryId',
        code: 'required',
        message:
          requirement.status === 'link-broken'
            ? `It needs "${requirement.title}", whose linked data can no longer be used: ${requirement.problems.join(' ')} Link it again in the adaptation workspace first.`
            : `It needs "${requirement.title}", which is not linked to your company’s data yet. Link it in the adaptation workspace first.`,
      });
      continue;
    }
    const dataKind = read.state.get(id)?.data.dataKind;
    out.set(id, { binding: bindingForLink(source, dataKind), link, title: requirement.title });
  }
  if (issues.length > 0) throw validationError(issues);
  return out;
}

/** What a workflow built from a recipe assumes, for a person to check before approving it. */
function directAssumptions(
  analysis: Analysis,
  recipe: Entry,
  spec: AutomationSpec,
  linked: ReadonlyMap<string, { binding: Binding; link: Entry; title: string }>,
  description: string | undefined,
): string[] {
  const out: string[] = [];
  for (const [id, { link, title }] of linked) {
    const requirement = analysis.requirements.find((r) => r.entryId === id);
    const basis = requirement?.evidenceBasis;
    if (basis && basis !== 'verified-fact')
      out.push(
        `"${title}" is linked to information that is not confirmed (${STATUS_LABELS.basis[basis]}). Confirm it before approving the automation.`,
      );
    if (typeof link.data.transformation === 'string' && link.data.transformation.trim())
      out.push(
        `The adjustment on the data link for "${title}" is not applied: the automation reads the linked data as it is.`,
      );
    const source = linkSource(link);
    if (source?.kind === 'connector-tool' && source.outputPath)
      out.push(
        `"${title}" reads the whole result of the app action, not only the part the data link names.`,
      );
  }
  const parameterIds = new Set(referenceIds(recipe.data.parameters));
  for (const input of spec.inputs)
    if (input.binding.kind === 'parameter') parameterIds.add(input.binding.entryId);
  for (const step of allSteps(spec))
    if (step.kind === 'read-data' && step.config.source.kind === 'parameter')
      parameterIds.add(step.config.source.entryId);
  for (const parameter of analysis.parameters)
    if (parameterIds.has(parameter.entryId) && !parameter.set)
      out.push(
        `"${parameter.title}" has no setting of your own yet, so the playbook’s default is used until you set one in the adaptation workspace.`,
      );
  if (description?.trim())
    out.push(
      'The recipe’s own workflow was used as the playbook wrote it, so your description did not change it. Edit the draft to make changes.',
    );
  return out;
}

/** The sources a model may read for a proposal, most relevant first, within the limit. */
async function gatherSources(
  tx: Transaction,
  actor: Actor,
  resource: RepositoryResource,
  read: RepositoryState,
  recipe: Entry | undefined,
): Promise<{ sources: PromptSource[]; leftOut: number }> {
  const { registry, state, versionId } = read;
  const repositoryId = resource.id;
  const isBrain = resource.row.kind === 'brain';
  const ordered: PromptSource[] = [];
  const seen = new Set<string>();
  const entrySource = (entry: Entry): PromptSource => {
    const source = { kind: 'entry' as const, repositoryId, entryId: entry.id, commitId: versionId };
    return isBrain ? { use: 'brain-entry', source } : { use: 'fork-entry', source, entry };
  };
  const addEntry = (entry: Entry | undefined) => {
    if (!entry || seen.has(entry.id)) return;
    seen.add(entry.id);
    ordered.push(entrySource(entry));
  };

  // Most relevant first, as sources beyond the limit are left out: the recipe and what it needs,
  // uses and sets; the company's own entries (data links, settings, notes); its datasets and app
  // actions; the rest of the repository; then its Company Brain.
  if (recipe) {
    addEntry(recipe);
    for (const key of ['requires', 'parameters', 'uses'])
      for (const id of referenceIds(recipe.data[key])) addEntry(state.get(id));
  }
  const entries = [...state.values()].sort(byTitle(registry));
  for (const entry of entries)
    if (isCompanyPrivateEntry(registry, entry) && entry.typeId !== 'hub.automation')
      addEntry(entry);

  for (const source of await datasetSources(tx, actor)) ordered.push({ use: 'dataset', source });
  const retrievedAt = new Date().toISOString();
  for (const tool of await usableTools(tx, actor))
    ordered.push({
      use: 'tool',
      source: {
        kind: 'connector',
        connectionId: tool.connectionId,
        toolId: tool.tool.id,
        retrievedAt,
      },
    });
  for (const entry of entries)
    if (!isCompanyPrivateEntry(registry, entry) && entry.typeId !== RECIPE_TYPE) addEntry(entry);
  if (!isBrain) {
    const brain = await brainReader(tx, actor)();
    if (brain)
      for (const entry of [...brain.entries.values()].sort((a, b) => a.id.localeCompare(b.id)))
        ordered.push({
          use: 'brain-entry',
          source: {
            kind: 'entry',
            repositoryId: brain.repositoryId,
            entryId: entry.id,
            commitId: brain.commitId,
          },
        });
  }
  return {
    sources: ordered.slice(0, MAX_GENERATION_SOURCES),
    leftOut: Math.max(0, ordered.length - MAX_GENERATION_SOURCES),
  };
}

const prepareGeneration = defineService<PrepareInput, RepositoryResource, Plan>({
  action: 'automation.edit',
  resourceKind: 'repository',
  input: {
    type: 'object',
    required: ['from', 'repositoryId'],
    additionalProperties: false,
    properties: {
      from: { enum: [...GENERATION_SOURCES] },
      repositoryId: UUID,
      recipeEntryId: UUID,
      description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
    },
  },
  // Brain-private: automations exist only inside their organisation.
  load: async (tx, input, actor) => {
    const resource = await loadRepository(tx, input.repositoryId);
    if (!resource || resource.orgId !== actor.orgId) return null;
    // A recipe is read from an adapted playbook: a fork of the organisation's own.
    if (input.from === 'recipe' && !isFork(resource.row)) return null;
    return resource;
  },
  act: async ({ tx, actor, input, resource }) => {
    assertActive(resource.row);
    const read = await readMain(tx, resource.id);
    const recipe =
      input.recipeEntryId !== undefined ? recipeOf(read, input.recipeEntryId) : undefined;
    const base = {
      repositoryId: resource.id,
      repositoryKind: resource.row.kind,
      versionId: read.versionId,
      state: read.state,
      registry: read.registry,
      requestedBy: personOf(actor),
      ...(recipe ? { recipe } : {}),
    };

    if (input.from === 'recipe' && recipe) {
      const analysis = await analyseFork(tx, actor, read);
      const template = templateOf(recipe);
      const needed = [
        ...new Set([
          ...referenceIds(recipe.data.requires),
          ...(template ? requirementIdsOf(template) : []),
        ]),
      ];
      const linked = linkedBindings(read, analysis, needed);
      if (template) {
        const { spec } = resolveTemplate(
          template,
          new Map([...linked].map(([id, l]) => [id, l.binding])),
        );
        const recipeTitle = entryTitle(read.registry, recipe);
        const purpose = typeof recipe.data.purpose === 'string' ? recipe.data.purpose : undefined;
        const description = (spec.description ?? purpose)?.slice(0, MAX_DESCRIPTION_LENGTH);
        const basedOn = basedOnFor({
          spec,
          state: read.state,
          repositoryId: resource.id,
          commitId: read.versionId,
          recipe,
          isCompanyPrivate: (e) => isCompanyPrivateEntry(read.registry, e),
        });
        const built: AutomationSpec = {
          ...spec,
          name: (spec.name || recipeTitle).slice(0, 200),
          ...(description ? { description } : {}),
        };
        delete built.basedOn;
        if (basedOn.length > 0) built.basedOn = basedOn;
        const at = (entryId: string): SourceRef => ({
          kind: 'entry',
          repositoryId: resource.id,
          entryId,
          commitId: read.versionId,
        });
        return {
          ...base,
          work: {
            kind: 'direct',
            name: built.name,
            ...(description ? { description } : {}),
            spec: built,
            assumptions: directAssumptions(analysis, recipe, built, linked, input.description),
            sources: [at(recipe.id), ...[...linked.values()].map((l) => at(l.link.id))],
          },
        };
      }
      const gathered = await gatherSources(tx, actor, resource, read, recipe);
      return {
        ...base,
        work: {
          kind: 'ai',
          task: recipeTask(entryTitle(read.registry, recipe), input.description),
          ...gathered,
        },
      };
    }

    const gathered = await gatherSources(tx, actor, resource, read, recipe);
    return {
      ...base,
      work: {
        kind: 'ai',
        task: descriptionTask(
          input.description ?? '',
          recipe ? entryTitle(read.registry, recipe) : undefined,
        ),
        ...gathered,
      },
    };
  },
  auditDetails: (out) => ({
    from: out.work.kind === 'direct' ? 'recipe' : 'ai',
    versionId: out.versionId,
    ...(out.recipe ? { recipeEntryId: out.recipe.id } : {}),
    ...(out.work.kind === 'ai'
      ? { sources: out.work.sources.length, leftOut: out.work.leftOut }
      : {}),
  }),
});

// ------------------------------------------------------------ checking a proposal

interface ReviewInput {
  repositoryId: string;
  spec: unknown;
  /** Proposed by AI: a failing proposal is AI_OUTPUT_INVALID (otherwise AUTOMATION_INVALID). */
  ai: boolean;
  aiCallId?: string;
}

interface Reviewed {
  spec: AutomationSpec;
  explanation: string[];
}

/**
 * What a workflow may point at: for AI, only what it was given; for a recipe, the entries of the
 * fork (data links were checked by the adaptation).
 */
function resolverFor(plan: Plan): ResolveBinding {
  if (plan.work.kind === 'direct') {
    const state = plan.state;
    return async (binding) => {
      if (binding.kind === 'parameter')
        return state.get(binding.entryId)?.typeId === ADAPTATION_TYPES.parameter;
      if (binding.kind === 'entry') return state.has(binding.entryId);
      return true;
    };
  }
  const datasets = new Set<string>();
  const brainEntries = new Set<string>();
  const forkEntries = new Map<string, Entry>();
  for (const given of plan.work.sources)
    if (given.use === 'dataset') datasets.add(given.source.datasetId);
    else if (given.use === 'brain-entry') brainEntries.add(given.source.entryId);
    else if (given.use === 'fork-entry') forkEntries.set(given.source.entryId, given.entry);
  return async (binding) => {
    switch (binding.kind) {
      case 'dataset':
        return datasets.has(binding.datasetId);
      case 'brain-entry':
        return brainEntries.has(binding.entryId);
      case 'parameter':
        return forkEntries.get(binding.entryId)?.typeId === ADAPTATION_TYPES.parameter;
      case 'entry':
        return forkEntries.has(binding.entryId) || brainEntries.has(binding.entryId);
      default:
        return true;
    }
  };
}

function reviewFor(db: Database, resolveBinding: ResolveBinding) {
  return defineService<ReviewInput, RepositoryResource, Reviewed>({
    action: 'automation.edit',
    resourceKind: 'repository',
    input: (raw) => raw as ReviewInput,
    load: async (tx, input, actor) => {
      const resource = await loadRepository(tx, input.repositoryId);
      return resource && resource.orgId === actor.orgId ? resource : null;
    },
    act: async ({ actor, input }) => {
      const validation = await validateSpecAsActor(db, actor, input.spec, { resolveBinding });
      if (!validation.ok) {
        if (!input.ai) throw specInvalidError(validation.issues);
        throw new PlaybookError('AI_OUTPUT_INVALID', {
          message:
            'The AI proposed an automation that does not pass the safety checks, so nothing was saved. Describe it again, or build it by hand.',
          details: {
            issues: validation.issues.map((i) => ({
              field: i.field,
              code: i.code,
              message: i.message,
              rule: i.rule,
              ...(i.stepId ? { stepId: i.stepId } : {}),
            })),
            ...(input.aiCallId ? { aiCallId: input.aiCallId } : {}),
          },
        });
      }
      const spec = validation.spec.spec;
      const tools = await loadToolAccess(db, actor);
      return { spec, explanation: explanationLines(explain(spec, { tools })) };
    },
    auditDetails: (out, { input }) => ({
      ai: input.ai,
      steps: allSteps(out.spec).length,
      ...(input.aiCallId ? { aiCallId: input.aiCallId } : {}),
    }),
  });
}

// ------------------------------------------------------------ generating

const parsePublicInput = inputSchema<GenerateAutomationInput>({
  type: 'object',
  required: ['from'],
  additionalProperties: false,
  properties: {
    from: { enum: [...GENERATION_SOURCES] },
    forkRepositoryId: UUID,
    recipeEntryId: UUID,
    description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
  },
});

function parseInput(raw: unknown): GenerateAutomationInput {
  const input = parsePublicInput(raw);
  const issues: ValidationIssue[] = [];
  if (input.from === 'recipe') {
    if (!input.forkRepositoryId)
      issues.push({
        field: '/forkRepositoryId',
        code: 'required',
        message: 'Choose the adapted playbook the recipe comes from.',
      });
    if (!input.recipeEntryId)
      issues.push({ field: '/recipeEntryId', code: 'required', message: 'Choose a recipe.' });
  } else {
    if (!input.description?.trim())
      issues.push({
        field: '/description',
        code: 'required',
        message: 'Describe what the automation should do.',
      });
    if (input.recipeEntryId && !input.forkRepositoryId)
      issues.push({
        field: '/forkRepositoryId',
        code: 'required',
        message: 'Choose the adapted playbook the recipe comes from.',
      });
  }
  if (issues.length > 0) throw validationError(issues);
  return input;
}

/** The pointers a workflow uses among the sources given, for its provenance. */
function usedSources(spec: AutomationSpec, given: readonly PromptSource[]): SourceRef[] {
  const json = JSON.stringify(spec);
  const named = (id: string) => json.includes(`"${id}"`);
  return given
    .filter(({ source }) =>
      source.kind === 'entry'
        ? named(source.entryId)
        : source.kind === 'dataset'
          ? named(source.datasetId)
          : named(source.connectionId) && named(source.toolId),
    )
    .map(({ source }) => source);
}

/**
 * Proposes a company-specific automation (generateAutomation): from a recipe of an adapted
 * playbook, built directly from the company's data links where the recipe is complete; or from a
 * description, proposed by AI from the organisation's own sources. Every proposal passes the
 * automation spec validator before it is saved, and arrives as a draft automation marked generated,
 * with an explanation and the assumptions to check. Without AI, a description (or a recipe with no
 * workflow template) is AI_NOT_CONNECTED and nothing is saved; build it by hand instead.
 */
export async function generateAutomation(
  db: Database,
  actor: Actor,
  raw: unknown,
  options: ServiceOptions = {},
): Promise<GeneratedAutomation> {
  const scopes = options.tokenScopes ? { tokenScopes: options.tokenScopes } : {};
  const input = parseInput(raw);
  // A description with nowhere named goes into the organisation's Company Brain.
  const repositoryId = input.forkRepositoryId ?? (await ensureBrain(db, actor, scopes)).id;
  const plan = await prepareGeneration(
    db,
    actor,
    {
      from: input.from,
      repositoryId,
      ...(input.recipeEntryId ? { recipeEntryId: input.recipeEntryId } : {}),
      ...(input.description ? { description: input.description } : {}),
    },
    scopes,
  );
  const review = reviewFor(db, resolverFor(plan));
  const isCompanyPrivate = (e: Entry) => isCompanyPrivateEntry(plan.registry, e);

  let name: string;
  let description: string | undefined;
  let spec: unknown;
  let assumptions: string[];
  let provenance: ProvenanceInput;
  let aiCallId: string | undefined;

  if (plan.work.kind === 'direct') {
    ({ name, spec, assumptions } = plan.work);
    description = plan.work.description;
    provenance = { sources: plan.work.sources.slice(0, MAX_PROVENANCE_SOURCES) };
  } else {
    const work = plan.work;
    const result = await aiGateway().generateStructured<GenerationOutput>(
      db,
      actor,
      {
        purpose: GENERATION_PURPOSE,
        modelTier: 'standard',
        system: GENERATION_INSTRUCTIONS,
        task: work.task,
        sources: work.sources.map((s) => s.source),
        outputSchema: GENERATION_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
        readers: GENERATION_SOURCE_READERS,
      },
      scopes,
    );
    aiCallId = result.aiCallId;
    name = result.output.name;
    description = result.output.description;
    // What the workflow is based on is worked out here, never taken from the model.
    const proposed = { ...result.output.spec } as Record<string, unknown>;
    delete proposed.basedOn;
    if (plan.repositoryKind !== 'brain') {
      const basedOn = basedOnFor({
        spec: proposed as unknown as AutomationSpec,
        state: plan.state,
        repositoryId: plan.repositoryId,
        commitId: plan.versionId,
        ...(plan.recipe ? { recipe: plan.recipe } : {}),
        isCompanyPrivate,
      });
      if (basedOn.length > 0) proposed.basedOn = basedOn;
    }
    spec = proposed;
    assumptions = [
      ...result.output.assumptions,
      ...(work.leftOut > 0
        ? [
            `${work.leftOut} items of your company’s information were left out because there was too much to read at once.`,
          ]
        : []),
    ];
    // What it rests on: the recipe, what the person asked for, and the sources the workflow uses.
    const sources: SourceRef[] = [
      ...(plan.recipe
        ? [
            {
              kind: 'entry' as const,
              repositoryId: plan.repositoryId,
              entryId: plan.recipe.id,
              commitId: plan.versionId,
            },
          ]
        : []),
      ...(input.description
        ? [
            {
              kind: 'person' as const,
              userId: plan.requestedBy,
              statedAt: new Date().toISOString(),
            },
          ]
        : []),
      ...usedSources(proposed as unknown as AutomationSpec, work.sources),
    ];
    provenance = {
      basis: 'assumption',
      sources: [...new Map(sources.map((s) => [JSON.stringify(s), s])).values()].slice(
        0,
        MAX_PROVENANCE_SOURCES,
      ),
      ai: 'ai-proposed',
      aiCallId,
      // The person who asked; the draft still needs a test run and another person's approval.
      acceptedBy: plan.requestedBy,
    };
  }

  const reviewed = await review(
    db,
    actor,
    {
      repositoryId: plan.repositoryId,
      spec,
      ai: aiCallId !== undefined,
      ...(aiCallId ? { aiCallId } : {}),
    },
    scopes,
  );
  const automation = await createAutomation(
    db,
    actor,
    {
      repositoryId: plan.repositoryId,
      name,
      ...(description ? { description } : {}),
      ...(plan.recipe ? { recipeEntryId: plan.recipe.id } : {}),
      spec: reviewed.spec,
      message: `Proposed the automation "${name}"`,
      generated: true,
      provenance,
    },
    scopes,
  );
  return {
    automation,
    explanation: reviewed.explanation,
    assumptions,
    aiUsed: aiCallId !== undefined,
    ...(aiCallId ? { aiCallId } : {}),
  };
}

// ------------------------------------------------------------ recommendations

/**
 * Which automations the organisation's linked data makes possible (the API contract
 * listAutomationRecommendations): every recipe of its forks, ready once every data requirement it
 * needs is linked, with what is still missing. Ready recipes first.
 */
export const listAutomationRecommendations = defineService<
  ListAutomationRecommendationsInput,
  OrganisationResource,
  AutomationRecommendation[]
>({
  action: 'automation.view',
  resourceKind: 'organisation',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: { orgId: { type: 'string', minLength: 1 }, forkRepositoryId: UUID },
  },
  load: async (_tx, input, actor) => organisationResource(actor, input.orgId),
  act: async ({ tx, actor, input, resource }) => {
    const r = schema.repositories;
    const forks = await tx
      .select({ id: r.id, name: r.name, status: r.status })
      .from(r)
      .where(
        and(
          eq(r.orgId, resource.id),
          isNotNull(r.forkOfRepositoryId),
          input.forkRepositoryId ? eq(r.id, input.forkRepositoryId) : undefined,
        ),
      )
      .orderBy(r.name, r.id);
    const out: AutomationRecommendation[] = [];
    for (const fork of forks) {
      if (fork.status === 'archived') continue;
      const read = await readMain(tx, fork.id);
      const analysis = await analyseFork(tx, actor, read);
      const requirements = new Map(analysis.requirements.map((q) => [q.entryId, q]));
      for (const opportunity of analysis.opportunities) {
        const recipe = read.state.get(opportunity.recipeEntryId)!;
        const template = templateOf(recipe);
        // A template may need requirements the recipe does not list; they count too.
        const missingIds = [
          ...new Set([
            ...opportunity.missing,
            ...(template ? requirementIdsOf(template) : []).filter(
              (id) => !(requirements.get(id)?.linked ?? false),
            ),
          ]),
        ].sort(
          (a, b) =>
            Number(requirements.get(b)?.essential ?? false) -
              Number(requirements.get(a)?.essential ?? false) ||
            (requirements.get(a)?.title ?? '').localeCompare(requirements.get(b)?.title ?? ''),
        );
        out.push({
          title: opportunity.title,
          forkRepositoryId: fork.id,
          forkName: fork.name,
          recipeEntryId: opportunity.recipeEntryId,
          ready: missingIds.length === 0,
          missing: missingIds.map(
            (id) => requirements.get(id)?.title ?? 'A data requirement no longer in the playbook',
          ),
          missingRequirementIds: missingIds,
          parametersNotSet: opportunity.parametersNotSet,
          hasTemplate: template !== undefined,
        });
      }
    }
    // Ready first; otherwise in the order of the forks and their recipes.
    return out
      .map((item, index) => ({ item, index }))
      .sort((a, b) => Number(b.item.ready) - Number(a.item.ready) || a.index - b.index)
      .map(({ item }) => item);
  },
  auditDetails: (out) => ({
    count: out.length,
    ready: out.filter((r) => r.ready).length,
  }),
});
