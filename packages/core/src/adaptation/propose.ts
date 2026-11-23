/**
 * AI-proposed customisations (WP-25, C9 proposeCustomisations): a model reads the playbook (the
 * fork) and the organisation's own information (its Company Brain, its data links and the
 * datasets they use) and proposes settings for parameters and edits to steps, processes and
 * decision rules. Nothing else is placed in the prompt, so the call log lists only the
 * organisation's sources and the playbook (rule 6).
 *
 * The proposals never reach content directly (rule 2): they go into a draft and a change request
 * on the fork, marked as proposed by AI, which a person reviews and accepts. Each one carries its
 * basis and its sources: the cited sources as pointers, and a basis worked out from them, never
 * stronger than the weakest company information cited (an assumption when it cites none).
 *
 * Core reaches AI only through the AI gateway (change request 022). Without a model the call is
 * AI_NOT_CONNECTED and nothing is written; adaptation is completed by hand instead.
 */
import { randomUUID } from 'node:crypto';
import {
  HubError,
  STATUS_LABELS,
  validationError,
  type Actor,
  type Basis,
  type Entry,
  type EntryTypeDefinition,
  type SourceRef,
} from '@hub/contracts';
import type { Database } from '@hub/db';
import { validateEntry, type TypeRegistry } from '@hub/ontology';
import { entryTitle } from '@hub/vcs';
import { aiGateway } from '../ai-gateway/index.js';
import { proposedDataSchema } from '../authoring/extract.js';
import { createChangeRequest } from '../change-requests/index.js';
import type { ChangeRequestDetails } from '../change-requests/index.js';
import {
  createDraft,
  deleteDraft,
  entryProvenanceOf,
  isCompanyPrivateEntry,
  loadHistoryIndex,
  putDraftEntry,
  saveVersion,
} from '../repositories/index.js';
import { assertActive, personOf } from '../repositories/load.js';
import { defineService, type ServiceOptions } from '../service/index.js';
import { referenceId, weakestBasis } from './analyse.js';
import {
  brainReader,
  linkSource,
  loadAdaptationFork,
  readForkState,
  type ForkResource,
} from './load.js';
import {
  ADAPTATION_PURPOSE,
  ADAPTATION_TYPES,
  PROPOSAL_SCOPES,
  type ProposalScope,
  type ProposedCustomisation,
} from './model.js';
import { recordAdaptation } from './services.js';

/** Most sources one proposal call may use (the AI gateway's limit). */
export const MAX_PROPOSAL_SOURCES = 200;

/** Most customisations one call may propose. */
export const MAX_CUSTOMISATIONS = 40;

/** The title of the draft and change request proposals go into. */
export const CUSTOMISATIONS_TITLE = 'Customisations proposed by AI';

export interface ProposeCustomisationsInput {
  repositoryId: string;
  /** Which entries to customise (C9 ProposalRequest): all, parameters, steps or rules. */
  scope?: ProposalScope;
  /** What the person asking wants the AI to bear in mind. */
  instructions?: string;
}

export interface ProposeCustomisationsOutput {
  changeRequest: ChangeRequestDetails;
  customisations: ProposedCustomisation[];
  /** Proposals left out: no usable source, no change, or values not valid for the entry. */
  dropped: { entryId: string; reason: 'no-source' | 'no-change' | 'invalid' }[];
  aiCallId: string;
}

interface Target {
  entry: Entry;
  title: string;
}

/** What a cited source tells about the company. */
interface Evidence {
  /** Company information (true), or the playbook itself (false). */
  company: boolean;
  basis: Basis;
}

interface Prepared {
  repositoryId: string;
  versionId: string;
  requestedBy: string;
  instructions?: string;
  registry: TypeRegistry;
  state: Map<string, Entry>;
  targets: Target[];
  /** A parameter's existing setting, by parameter id. */
  settings: Map<string, Entry>;
  sources: SourceRef[];
  evidence: Map<string, Evidence>;
  /** Company Brain facts left out of the prompt because of the source limit. */
  leftOut: number;
}

/** A stable key for a source, to find what it tells. */
export function sourceKey(source: SourceRef): string {
  switch (source.kind) {
    case 'entry':
      return `entry:${source.repositoryId}:${source.entryId}`;
    case 'dataset':
      return `dataset:${source.datasetId}:${source.version}:${source.column ?? ''}`;
    default:
      return JSON.stringify(source);
  }
}

const byTitle = (a: Target, b: Target) =>
  a.entry.typeId.localeCompare(b.entry.typeId) ||
  a.title.localeCompare(b.title) ||
  a.entry.id.localeCompare(b.entry.id);

const prepareProposal = defineService<ProposeCustomisationsInput, ForkResource, Prepared>({
  action: 'adaptation.run',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: {
      repositoryId: { type: 'string', format: 'uuid' },
      scope: { enum: Object.keys(PROPOSAL_SCOPES) },
      instructions: { type: 'string', maxLength: 2000 },
    },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    assertActive(resource.row);
    const fork = await readForkState(tx, resource);
    const { registry, state } = fork;
    const scopeTypes: readonly string[] = PROPOSAL_SCOPES[input.scope ?? 'all'];
    const all = [...state.values()].map((entry) => ({ entry, title: entryTitle(registry, entry) }));
    const targets = all.filter((t) => scopeTypes.includes(t.entry.typeId)).sort(byTitle);
    if (targets.length === 0)
      throw validationError([
        {
          field: '/scope',
          code: 'invalid',
          message: 'This playbook has nothing to customise of that kind.',
        },
      ]);
    const settings = new Map<string, Entry>();
    for (const { entry } of [...all].sort(byTitle))
      if (entry.typeId === ADAPTATION_TYPES.setting) {
        const parameter = referenceId(entry.data.parameter);
        if (parameter && !settings.has(parameter)) settings.set(parameter, entry);
      }

    // The playbook: every entry of the fork, knowledge first. The company's own entries in it
    // (data links, settings, notes) are its information, with the basis they were saved with.
    const evidence = new Map<string, Evidence>();
    const sources: SourceRef[] = [];
    const add = (source: SourceRef, what: Evidence) => {
      const key = sourceKey(source);
      if (evidence.has(key)) return;
      evidence.set(key, what);
      sources.push(source);
    };
    const records = entryProvenanceOf(
      await loadHistoryIndex(tx, resource.id, fork.versionId),
      resource.row.kind,
    );
    const ordered = [...all].sort(
      (a, b) =>
        Number(isCompanyPrivateEntry(registry, a.entry)) -
          Number(isCompanyPrivateEntry(registry, b.entry)) || byTitle(a, b),
    );
    for (const { entry } of ordered) {
      const company = isCompanyPrivateEntry(registry, entry);
      add(
        { kind: 'entry', repositoryId: resource.id, entryId: entry.id, commitId: fork.versionId },
        company
          ? { company, basis: records[entry.id]?.basis ?? 'assumption' }
          : { company, basis: 'expert-knowledge' },
      );
    }
    if (sources.length > MAX_PROPOSAL_SOURCES)
      throw validationError([
        {
          field: '/repositoryId',
          code: 'too-long',
          message: 'This playbook is too large to propose customisations for at once.',
        },
      ]);

    // The company's information: datasets its data links use, then its Company Brain facts.
    const company: { source: SourceRef; evidence: Evidence }[] = [];
    for (const { entry } of ordered) {
      const source = entry.typeId === ADAPTATION_TYPES.link ? linkSource(entry) : undefined;
      const dataset = (records[entry.id]?.sources ?? []).find(
        (s): s is Extract<SourceRef, { kind: 'dataset' }> =>
          s.kind === 'dataset' &&
          source?.kind === 'dataset-column' &&
          s.datasetId === source.datasetId,
      );
      if (dataset)
        company.push({ source: dataset, evidence: { company: true, basis: 'verified-fact' } });
    }
    const brain = await brainReader(tx, actor)();
    if (brain)
      for (const entry of [...brain.entries.values()].sort((a, b) => a.id.localeCompare(b.id)))
        company.push({
          source: {
            kind: 'entry',
            repositoryId: brain.repositoryId,
            entryId: entry.id,
            commitId: brain.commitId,
          },
          evidence: { company: true, basis: brain.basisOf(entry.id) ?? 'assumption' },
        });
    let leftOut = 0;
    for (const item of company) {
      if (sources.length >= MAX_PROPOSAL_SOURCES) leftOut += 1;
      else add(item.source, item.evidence);
    }

    return {
      repositoryId: resource.id,
      versionId: fork.versionId,
      requestedBy: personOf(actor),
      ...(input.instructions ? { instructions: input.instructions } : {}),
      registry,
      state,
      targets,
      settings,
      sources,
      evidence,
      leftOut,
    };
  },
  auditDetails: (out) => ({
    versionId: out.versionId,
    targets: out.targets.length,
    sources: out.sources.length,
    leftOut: out.leftOut,
  }),
});

// ------------------------------------------------------------ the output format

const CITATIONS = {
  type: 'array',
  minItems: 1,
  maxItems: 10,
  items: { type: 'string', pattern: '^source-[0-9]+$' },
} as const;
const REASON = { type: 'string', minLength: 1, maxLength: 1000 } as const;

/** What the model may give as a company's value for a parameter (a C2 setting's value fields). */
const SETTING_VALUE = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    number: { type: 'number' },
    text: { type: 'string', minLength: 1, maxLength: 500 },
    flag: { type: 'boolean' },
    quantity: {
      type: 'object',
      additionalProperties: false,
      required: ['value', 'unit'],
      properties: { value: { type: 'number' }, unit: { type: 'string', minLength: 1 } },
    },
  },
} as const;

/** The fields of a type the model may change, none required: only what it changes. */
function changesSchema(type: EntryTypeDefinition): Record<string, unknown> {
  const { required: _required, ...rest } = proposedDataSchema(type);
  return { ...rest, minProperties: 1 };
}

/** The output format: customisations of the targets, each with its reason and citations. */
export function proposalOutputSchema(
  registry: TypeRegistry,
  targets: readonly { entry: Entry }[],
): Record<string, unknown> {
  const byType = new Map<string, string[]>();
  for (const { entry } of targets)
    byType.set(entry.typeId, [...(byType.get(entry.typeId) ?? []), entry.id]);
  const branches = [...byType].map(([typeId, ids]) => {
    const type = registry.latestType(typeId);
    const data =
      typeId === ADAPTATION_TYPES.parameter || !type ? SETTING_VALUE : changesSchema(type);
    return {
      type: 'object',
      additionalProperties: false,
      required: ['entryId', 'data', 'reason', 'citations'],
      properties: { entryId: { enum: ids }, data, reason: REASON, citations: CITATIONS },
    };
  });
  return {
    type: 'object',
    additionalProperties: false,
    required: ['customisations'],
    properties: {
      customisations: {
        type: 'array',
        maxItems: MAX_CUSTOMISATIONS,
        items: { anyOf: branches },
      },
    },
  };
}

interface ProposalOutput {
  customisations: {
    entryId: string;
    data: Record<string, unknown>;
    reason: string;
    citations: string[];
  }[];
}

const INSTRUCTIONS = `You help a company fit an expert's playbook to its own business.

The sources are the playbook's entries, and the company's own information: facts from its Company Brain, the links between the playbook's data requirements and its data, its settings and the datasets it uses.

Rules:
- Propose a customisation only where the company's own information gives a reason for it. Never invent facts, figures or names about the company.
- For a parameter, give the company's value for it. For any other entry, give only the fields you change, written in full; keep the author's meaning unless the company's information calls for a change.
- Every customisation cites at least one source by its id (for example source-3), including the company information it rests on.
- The reason says in one or two sentences why the change fits this company, naming the information used.
- Write plainly, in British English.`;

/**
 * The task: the entries to customise, by id and entry type only. Their titles are the publisher's
 * words and reach the model only inside the source blocks, as data, never among its instructions
 * (security review S-06).
 */
function taskFor(prepared: Prepared): string {
  const instructions = prepared.instructions;
  const lines = prepared.targets.map(({ entry }) => {
    const label = prepared.registry.latestType(entry.typeId)?.label ?? entry.typeId;
    const set = prepared.settings.has(entry.id)
      ? ' (the company has a setting for it already)'
      : '';
    return `- ${entry.id}: ${label}${set}`;
  });
  return [
    'Propose customisations of these entries of the playbook, by entryId. Each is in the sources with its title and content:',
    ...lines,
    '',
    'Leave out any entry the company’s information gives no reason to change.',
    ...(instructions ? ['', `The person asking adds: ${instructions}`] : []),
  ].join('\n');
}

// ------------------------------------------------------------ from the answer to entries

interface Built {
  customisations: (ProposedCustomisation & {
    entry: { typeId: string; typeVersion: number; data: Record<string, unknown> };
  })[];
  dropped: ProposeCustomisationsOutput['dropped'];
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A setting's data without its rationale, so the same value with new words is no change. */
function withoutRationale(data: Record<string, unknown>): Record<string, unknown> {
  const { rationale: _rationale, ...rest } = data;
  return Object.fromEntries(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * The customisations an answer holds that can be proposed: each cites at least one source the
 * model was given, changes something, and is valid for its entry type. Its basis comes from the
 * company information it cites: the weakest of it, or an assumption when it cites none.
 */
async function buildCustomisations(
  prepared: Prepared,
  output: ProposalOutput,
  given: readonly { id: string; source: SourceRef }[],
): Promise<Built> {
  const { registry, state } = prepared;
  const targets = new Map(prepared.targets.map((t) => [t.entry.id, t]));
  const settingType = registry.latestType(ADAPTATION_TYPES.setting);
  const out: Built = { customisations: [], dropped: [] };
  const seen = new Set<string>();
  for (const item of output.customisations) {
    const target = targets.get(item.entryId);
    if (!target || seen.has(item.entryId)) continue;
    seen.add(item.entryId);

    const sources: SourceRef[] = [];
    for (const id of new Set(item.citations)) {
      const block = given.find((g) => g.id === id);
      if (block && prepared.evidence.has(sourceKey(block.source))) sources.push(block.source);
    }
    if (sources.length === 0) {
      out.dropped.push({ entryId: item.entryId, reason: 'no-source' });
      continue;
    }
    const companyBases = sources
      .map((s) => prepared.evidence.get(sourceKey(s))!)
      .filter((e) => e.company)
      .map((e) => e.basis);
    const basis = weakestBasis(companyBases) ?? 'assumption';

    let entryId: string;
    let entry: { typeId: string; typeVersion: number; data: Record<string, unknown> };
    let change: 'added' | 'changed';
    if (target.entry.typeId === ADAPTATION_TYPES.parameter) {
      if (!settingType) continue;
      const existing = prepared.settings.get(target.entry.id);
      entryId = existing?.id ?? randomUUID();
      change = existing ? 'changed' : 'added';
      entry = {
        typeId: settingType.id,
        typeVersion: settingType.version,
        data: {
          name: target.title.slice(0, 200) || 'Setting',
          parameter: { entryId: target.entry.id },
          ...item.data,
          rationale: item.reason,
        },
      };
      if (existing && sameJson(withoutRationale(existing.data), withoutRationale(entry.data))) {
        out.dropped.push({ entryId: item.entryId, reason: 'no-change' });
        continue;
      }
    } else {
      entryId = target.entry.id;
      change = 'changed';
      const data = { ...target.entry.data, ...item.data };
      if (sameJson(data, target.entry.data)) {
        out.dropped.push({ entryId: item.entryId, reason: 'no-change' });
        continue;
      }
      entry = { typeId: target.entry.typeId, typeVersion: target.entry.typeVersion, data };
    }
    const issues = await validateEntry(
      registry,
      { id: entry.typeId, version: entry.typeVersion },
      entry.data,
      { resolveEntry: (id) => state.get(id) },
    );
    if (issues.length > 0) {
      out.dropped.push({ entryId: item.entryId, reason: 'invalid' });
      continue;
    }
    out.customisations.push({
      entryId,
      targetEntryId: target.entry.id,
      typeId: entry.typeId,
      title: target.title,
      change,
      basis,
      sources,
      reason: item.reason,
      entry,
    });
  }
  return out;
}

function descriptionOf(customisations: readonly ProposedCustomisation[], leftOut: number): string {
  const lines = customisations.map(
    (c) =>
      `- ${c.title} (${STATUS_LABELS.basis[c.basis]}): ${c.reason.replace(/\s+/g, ' ').trim()}`,
  );
  return [
    'Suggested by AI from the playbook and your company’s own information. Each change shows what it rests on and where it comes from. Nothing changes until a person accepts this change request.',
    '',
    ...lines,
    ...(leftOut > 0
      ? [
          '',
          `${leftOut} Company Brain facts were left out because there was too much to read at once.`,
        ]
      : []),
  ]
    .join('\n')
    .slice(0, 20000);
}

/**
 * Asks AI to propose customisations of a fork as a change request (C9 proposeCustomisations):
 * settings for its parameters and edits to its steps, processes and decision rules, from the
 * playbook and the organisation's own information only. Each proposal carries its basis and its
 * sources, is marked as suggested by AI, and waits for a person to review and accept it. Without
 * an AI model this is AI_NOT_CONNECTED and nothing is written.
 */
export async function proposeCustomisations(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<ProposeCustomisationsOutput> {
  const scopes = options.tokenScopes ? { tokenScopes: options.tokenScopes } : {};
  const prepared = await prepareProposal(db, actor, input, scopes);
  const result = await aiGateway().generateStructured<ProposalOutput>(
    db,
    actor,
    {
      purpose: ADAPTATION_PURPOSE,
      modelTier: 'standard',
      system: INSTRUCTIONS,
      task: taskFor(prepared),
      sources: prepared.sources,
      outputSchema: proposalOutputSchema(prepared.registry, prepared.targets),
    },
    scopes,
  );
  const built = await buildCustomisations(prepared, result.output, result.sources);
  if (built.customisations.length === 0)
    throw new HubError('AI_OUTPUT_INVALID', {
      message:
        'The AI proposed nothing that could be used: every customisation needs a source and valid values. Nothing was changed.',
    });

  const repositoryId = prepared.repositoryId;
  const draft = await createDraft(
    db,
    actor,
    { repositoryId, title: CUSTOMISATIONS_TITLE, fromVersionId: prepared.versionId },
    scopes,
  );
  let changeRequest: ChangeRequestDetails;
  try {
    for (const c of built.customisations)
      await putDraftEntry(
        db,
        actor,
        {
          repositoryId,
          draftId: draft.id,
          entryId: c.entryId,
          entry: c.entry,
          provenance: {
            basis: c.basis,
            sources: c.sources,
            ai: 'ai-proposed',
            aiCallId: result.aiCallId,
            // The person who asked; the change request still needs another person's review.
            acceptedBy: prepared.requestedBy,
          },
        },
        scopes,
      );
    await saveVersion(
      db,
      actor,
      { repositoryId, draftId: draft.id, message: CUSTOMISATIONS_TITLE },
      scopes,
    );
    changeRequest = await createChangeRequest(
      db,
      actor,
      {
        repositoryId,
        draftId: draft.id,
        title: CUSTOMISATIONS_TITLE,
        description: descriptionOf(built.customisations, prepared.leftOut),
        aiProposed: true,
      },
      scopes,
    );
  } catch (error) {
    await deleteDraft(db, actor, { repositoryId, draftId: draft.id }, scopes).catch(
      () => undefined,
    );
    throw error;
  }
  await recordAdaptation(db, actor, { repositoryId, changeRequestId: changeRequest.id }, scopes);
  return {
    changeRequest,
    customisations: built.customisations.map(({ entry: _entry, ...c }) => c),
    dropped: built.dropped,
    aiCallId: result.aiCallId,
  };
}
