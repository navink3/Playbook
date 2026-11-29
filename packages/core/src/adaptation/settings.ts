/**
 * The company's settings for a playbook's parameters, and declining one customisation proposed by
 * AI (setParameterValue, clearParameterValue, declineCustomisation).
 *
 * A setting is a hub.parameter-value entry (company-private) in the fork, one per parameter, with
 * the same rules as a data link (services.ts): a person may write the main version (a draft is
 * started, saved, applied and discarded for them) or a named draft; an AI agent only a draft it
 * owns; a fork that requires review only through drafts. A person's value is a verified fact (they
 * state it for the company, the provenance rules); an agent's an assumption until a person saves
 * it. The adaptations row is refreshed after every write. Screens, the API and MCP all call these,
 * so the same rules hold everywhere.
 */
import { randomUUID } from 'node:crypto';
import {
  PlaybookError,
  PATTERNS,
  validationError,
  type Actor,
  type Basis,
  type Entry,
  type EntryProvenance,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import type { Database } from '@playbook/db';
import { validateEntry } from '@playbook/ontology';
import { entryTitle } from '@playbook/vcs';
import { getChangeRequest, type ChangeRequestDetails } from '../change-requests/index.js';
import {
  entryProvenanceOf,
  listEntries,
  loadHistoryIndex,
  putDraftEntry,
  removeDraftEntry,
  saveVersion,
  type EntryView,
  type ProvenanceInput,
} from '../repositories/index.js';
import { entryView } from '../repositories/entries.js';
import { personOf } from '../repositories/load.js';
import { defineService, type ServiceOptions } from '../service/index.js';
import { loadAdaptationFork, readForkState, type ForkResource, type ForkState } from './load.js';
import { ADAPTATION_TYPES } from './model.js';
import { assertWritable, canonical, recordAdaptation, writeToMain } from './services.js';

const UUID = { type: 'string', format: 'uuid' } as const;

/** The title of drafts started to apply a person's settings to the main version. */
export const SETTINGS_DRAFT_TITLE = 'Settings';

/** The value fields of a setting (hub.parameter-value), by the parameter's kind of value. */
export const SETTING_VALUE_FIELDS = {
  number: 'number',
  quantity: 'quantity',
  choice: 'text',
  text: 'text',
  'yes-no': 'flag',
} as const;
export type SettingValueField = (typeof SETTING_VALUE_FIELDS)[keyof typeof SETTING_VALUE_FIELDS];

const VALUE_WORDS: Record<SettingValueField, string> = {
  number: 'a number',
  quantity: 'an amount with a unit',
  text: 'text',
  flag: 'yes or no',
};

/** A setting's value: exactly one of these, of the parameter's kind. */
export interface SettingValue {
  number?: number;
  quantity?: { value: number; unit: string };
  text?: string;
  flag?: boolean;
}

export interface SetParameterValueInput {
  repositoryId: string;
  /** The playbook's parameter (hub.parameter) in the fork. */
  parameterId: string;
  /** Write to this draft. Left out, a person's setting is applied to the main version. */
  draftId?: string;
  value: SettingValue;
  /** Why this value, in the person's words. */
  rationale?: string;
}

export interface SetParameterValueOutput {
  setting: EntryView;
  provenance: EntryProvenance;
  change: 'added' | 'changed' | 'unchanged';
  /** The draft written to, when one was named. */
  draftId?: string;
  /** The main version, when the setting was applied to it. */
  versionId?: string;
}

export interface ClearParameterValueInput {
  repositoryId: string;
  parameterId: string;
  draftId?: string;
}

/** The parameter of a version, or NOT_FOUND. */
function parameterIn(fork: ForkState, parameterId: string): Entry {
  const parameter = fork.state.get(parameterId);
  if (!parameter || parameter.typeId !== ADAPTATION_TYPES.parameter)
    throw new PlaybookError('NOT_FOUND', { message: 'This playbook has no such setting.' });
  return parameter;
}

/** The settings of a parameter in a version, by entry id (the first is the one shown). */
export function settingsOf(fork: ForkState, parameterId: string): Entry[] {
  return [...fork.state.values()]
    .filter(
      (e) =>
        e.typeId === ADAPTATION_TYPES.setting &&
        (e.data.parameter as { entryId?: unknown } | undefined)?.entryId === parameterId,
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The value field a parameter's setting uses, by its kind of value (text when it names none). */
export function valueFieldOf(parameter: Entry): SettingValueField {
  const kind = parameter.data.valueKind;
  return typeof kind === 'string' && kind in SETTING_VALUE_FIELDS
    ? SETTING_VALUE_FIELDS[kind as keyof typeof SETTING_VALUE_FIELDS]
    : 'text';
}

/** The choices of a choice parameter. */
function optionsOf(parameter: Entry): string[] {
  const options = parameter.data.options;
  return Array.isArray(options) ? options.filter((o): o is string => typeof o === 'string') : [];
}

/**
 * Problems with a value for this parameter, at /value/<field>: exactly one value, of the
 * parameter's kind, and one of its options for a choice. The value's own shape is then checked
 * against the setting type.
 */
function valueIssues(parameter: Entry, value: SettingValue): ValidationIssue[] {
  const field = valueFieldOf(parameter);
  const given = (Object.keys(value) as (keyof SettingValue)[]).filter(
    (k) => value[k] !== undefined,
  );
  const words = VALUE_WORDS[field];
  const issues: ValidationIssue[] = given
    .filter((k) => k !== field)
    .map((k) => ({
      field: `/value/${k}`,
      code: 'unknown-field',
      message: `This setting takes ${words}, not ${VALUE_WORDS[k as SettingValueField] ?? k}.`,
    }));
  if (!given.includes(field))
    issues.push({ field: `/value/${field}`, code: 'required', message: `Give ${words}.` });
  const options = optionsOf(parameter);
  if (
    parameter.data.valueKind === 'choice' &&
    typeof value.text === 'string' &&
    options.length > 0 &&
    !options.includes(value.text)
  )
    issues.push({
      field: '/value/text',
      code: 'not-an-option',
      message: `Choose one of the options: ${options.join(', ')}.`,
    });
  return issues;
}

/** A setting type's field paths as this service's input names them. */
function inputPath(path: string): string {
  const key = path.replace(/^\/entry\/data/, '');
  if (/^\/(number|quantity|text|flag)(\/|$)/.test(key)) return `/value${key}`;
  return key;
}

function atInputPaths(error: unknown): unknown {
  if (!(error instanceof PlaybookError) || error.code !== 'VALIDATION_FAILED') return error;
  const issues = (error.details as { issues?: ValidationIssue[] } | undefined)?.issues;
  if (!issues) return error;
  return validationError(issues.map((i) => ({ ...i, field: inputPath(i.field) })));
}

/** A person states the company's value (verified); an agent's is an assumption until saved. */
function settingProvenance(actor: Actor): ProvenanceInput {
  const basis: Basis = actor.kind === 'user' ? 'verified-fact' : 'assumption';
  const sources: SourceRef[] =
    actor.kind === 'user'
      ? [{ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() }]
      : [];
  return { basis, sources, ai: 'none' };
}

interface SettingPlan {
  repositoryId: string;
  draftId?: string;
  entryId: string;
  parameterTitle: string;
  entry: { typeId: string; typeVersion: number; data: Record<string, unknown> };
  provenance: ProvenanceInput;
  /** The parameter already has exactly this setting: nothing is written. */
  unchanged?: { setting: EntryView; provenance: EntryProvenance };
}

const settingValueSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    number: { type: 'number' },
    quantity: { type: 'object' },
    text: { type: 'string' },
    flag: { type: 'boolean' },
  },
} as const;

const planSetting = defineService<SetParameterValueInput, ForkResource, SettingPlan>({
  action: 'adaptation.run',
  input: {
    type: 'object',
    required: ['repositoryId', 'parameterId', 'value'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      parameterId: { type: 'string', pattern: PATTERNS.uuid },
      draftId: UUID,
      value: settingValueSchema,
      rationale: { type: 'string', minLength: 1, maxLength: 20000 },
    },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    assertWritable(actor, resource, input.draftId, 'settings');
    const fork = await readForkState(tx, resource, input.draftId);
    const parameter = parameterIn(fork, input.parameterId);
    const parameterTitle = entryTitle(fork.registry, parameter);
    const type = fork.registry.latestType(ADAPTATION_TYPES.setting);
    if (!type)
      throw new PlaybookError('INTERNAL', { message: 'The setting type is not installed.' });
    const existing = settingsOf(fork, parameter.id)[0];
    const field = valueFieldOf(parameter);
    const data: Record<string, unknown> = {
      name: parameterTitle.slice(0, 200) || 'Setting',
      parameter: { entryId: parameter.id },
      ...(input.value[field] !== undefined ? { [field]: input.value[field] } : {}),
      ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
    };
    // Checked here, at the input's own paths, before anything is written.
    const issues = valueIssues(parameter, input.value);
    if (issues.length === 0)
      issues.push(
        ...(
          await validateEntry(fork.registry, { id: type.id, version: type.version }, data, {
            resolveEntry: (id) => fork.state.get(id),
          })
        ).map((i) => ({ ...i, field: inputPath(i.field) })),
      );
    if (issues.length > 0) throw validationError(issues);
    const entryId = existing?.id ?? randomUUID();
    const plan: SettingPlan = {
      repositoryId: resource.id,
      ...(input.draftId !== undefined ? { draftId: input.draftId } : {}),
      entryId,
      parameterTitle,
      entry: { typeId: type.id, typeVersion: type.version, data },
      provenance: settingProvenance(actor),
    };
    // The same setting again changes nothing: it keeps the statement it was saved with.
    if (
      existing &&
      existing.typeVersion === type.version &&
      canonical(existing.data) === canonical(data)
    ) {
      const records = entryProvenanceOf(
        await loadHistoryIndex(tx, resource.id, fork.versionId),
        resource.row.kind,
      );
      plan.unchanged = {
        setting: entryView(fork.registry, existing),
        provenance: fork.pending?.get(existing.id) ??
          records[existing.id] ?? {
            entryId: existing.id,
            basis: plan.provenance.basis ?? 'assumption',
            sources: plan.provenance.sources ?? [],
            ai: 'none',
          },
      };
    }
    return plan;
  },
  auditDetails: (out) => ({
    parameterId: (out.entry.data.parameter as { entryId: string }).entryId,
    ...(out.draftId ? { draftId: out.draftId } : {}),
  }),
});

/**
 * Chooses the company's value for one of the playbook's parameters (setParameterValue): a setting
 * (hub.parameter-value, company-private) in the fork, replacing the parameter's setting if it has
 * one. The value must be of the parameter's kind. Returns the setting with its record.
 */
export async function setParameterValue(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<SetParameterValueOutput> {
  const plan = await planSetting(db, actor, input, options);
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
      throw atInputPaths(error);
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
        message: `Chose the setting for "${plan.parameterTitle}"`,
        draftTitle: SETTINGS_DRAFT_TITLE,
      },
      put,
      (result) => result.change !== 'unchanged',
      options,
    );
  await recordAdaptation(db, actor, { repositoryId: plan.repositoryId }, options);
  return {
    setting: written.result.entry,
    provenance: written.result.provenance,
    change: written.result.change,
    ...(written.draftId !== undefined ? { draftId: written.draftId } : {}),
    ...(written.versionId !== undefined ? { versionId: written.versionId } : {}),
  };
}

interface ClearPlan {
  repositoryId: string;
  draftId?: string;
  parameterTitle: string;
  settingIds: string[];
}

const planClear = defineService<ClearParameterValueInput, ForkResource, ClearPlan>({
  action: 'adaptation.run',
  input: {
    type: 'object',
    required: ['repositoryId', 'parameterId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      parameterId: { type: 'string', pattern: PATTERNS.uuid },
      draftId: UUID,
    },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    assertWritable(actor, resource, input.draftId, 'settings');
    const fork = await readForkState(tx, resource, input.draftId);
    const parameter = parameterIn(fork, input.parameterId);
    const settingIds = settingsOf(fork, parameter.id).map((e) => e.id);
    if (settingIds.length === 0)
      throw new PlaybookError('NOT_FOUND', { message: 'This setting has not been chosen yet.' });
    return {
      repositoryId: resource.id,
      ...(input.draftId !== undefined ? { draftId: input.draftId } : {}),
      parameterTitle: entryTitle(fork.registry, parameter),
      settingIds,
    };
  },
  auditDetails: (out) => ({ settings: out.settingIds.length }),
});

/**
 * Removes the company's setting for a parameter (clearParameterValue), so the playbook's suggestion
 * applies again: from the main version for a person, or from a named draft. NOT_FOUND when the
 * parameter has no setting.
 */
export async function clearParameterValue(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<{ removedSettingIds: string[]; draftId?: string; versionId?: string }> {
  const plan = await planClear(db, actor, input, options);
  const remove = async (draftId: string) => {
    for (const entryId of plan.settingIds)
      await removeDraftEntry(
        db,
        actor,
        { repositoryId: plan.repositoryId, draftId, entryId },
        options,
      );
    return plan.settingIds;
  };
  let written: { result: string[]; versionId?: string; draftId?: string };
  if (plan.draftId !== undefined)
    written = { result: await remove(plan.draftId), draftId: plan.draftId };
  else
    written = await writeToMain(
      db,
      actor,
      {
        repositoryId: plan.repositoryId,
        message: `Cleared the setting for "${plan.parameterTitle}"`,
        draftTitle: SETTINGS_DRAFT_TITLE,
      },
      remove,
      () => true,
      options,
    );
  await recordAdaptation(db, actor, { repositoryId: plan.repositoryId }, options);
  return {
    removedSettingIds: written.result,
    ...(written.draftId !== undefined ? { draftId: written.draftId } : {}),
    ...(written.versionId !== undefined ? { versionId: written.versionId } : {}),
  };
}

// ------------------------------------------------------------ declining a customisation

export interface DeclineCustomisationInput {
  repositoryId: string;
  /** The change request of the proposal. */
  number: number;
  /** The customisation's entry in the proposal. */
  entryId: string;
}

export interface DeclineCustomisationOutput {
  entryId: string;
  title: string;
  /** restored: the entry is back as it was; removed: a new setting was taken out. */
  change: 'restored' | 'removed';
  /** The proposal's version after declining. */
  versionId: string;
}

/** The draft a change request on the fork was opened from, when it is one. */
export function proposalDraftId(
  request: Pick<ChangeRequestDetails, 'kind' | 'sourceRef'>,
): string | null {
  const match = /^draft\/([0-9a-f-]{36})$/i.exec(request.sourceRef);
  return request.kind === 'internal' && match ? match[1]! : null;
}

/** The person who asked for a change request (or the person an agent acted for). */
function requesterOf(request: Pick<ChangeRequestDetails, 'createdBy'>): string | undefined {
  return request.createdBy.kind === 'agent' ? request.createdBy.onBehalfOf : request.createdBy.id;
}

const planDecline = defineService<
  DeclineCustomisationInput,
  ForkResource,
  { repositoryId: string }
>({
  action: 'adaptation.run',
  input: {
    type: 'object',
    required: ['repositoryId', 'number', 'entryId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      number: { type: 'integer', minimum: 1 },
      entryId: { type: 'string', pattern: PATTERNS.uuid },
    },
  },
  load: (tx, input, actor) => loadAdaptationFork(tx, actor, input.repositoryId),
  act: ({ resource }) => Promise.resolve({ repositoryId: resource.id }),
  auditDetails: (_out, { input }) => ({ number: input.number, entryId: input.entryId }),
});

/**
 * Declines one customisation of an AI proposal (declineCustomisation): its entry goes back to how
 * it was where the change request started, with the record kept there, or a new setting is taken
 * out; the proposal's draft is saved, so the change request no longer holds it. Only while the
 * request is open, and only for the person who asked for the proposal (it is their draft).
 */
export async function declineCustomisation(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<DeclineCustomisationOutput> {
  const { repositoryId } = await planDecline(db, actor, input, options);
  const { number, entryId } = input as DeclineCustomisationInput;
  const request = await getChangeRequest(db, actor, { repositoryId, number }, options);
  const noSuch = () =>
    new PlaybookError('NOT_FOUND', { message: 'This proposal has no such customisation.' });
  if (!request.aiProposed) throw noSuch();
  if (requesterOf(request) !== personOf(actor))
    throw new PlaybookError('FORBIDDEN', {
      message: 'Only the person who asked for these customisations can decline one.',
    });
  const draftId = proposalDraftId(request);
  if (request.status !== 'open' || !draftId)
    throw new PlaybookError('VALIDATION_FAILED', {
      message: 'This change request is no longer open, so its customisations cannot change.',
    });
  const [proposed, start] = await Promise.all([
    listEntries(db, actor, { repositoryId, at: `draft:${draftId}` }, options),
    listEntries(
      db,
      actor,
      { repositoryId, at: request.baseCommitId, withProvenance: true },
      options,
    ),
  ]);
  const entry = proposed.entries.find((e) => e.id === entryId);
  const original = start.entries.find((e) => e.id === entryId);
  if (!entry && !original) throw noSuch();
  // Declined already: the proposal no longer changes it.
  if (
    entry &&
    original &&
    entry.typeVersion === original.typeVersion &&
    canonical(entry.data) === canonical(original.data)
  )
    throw noSuch();
  const title = entry?.title || original?.title || 'the customisation';
  if (original) {
    const record = original.provenance;
    await putDraftEntry(
      db,
      actor,
      {
        repositoryId,
        draftId,
        entryId: original.id,
        entry: { typeId: original.typeId, typeVersion: original.typeVersion, data: original.data },
        ...(record
          ? {
              provenance: {
                basis: record.basis,
                sources: record.sources,
                ai: record.ai,
                ...(record.aiCallId ? { aiCallId: record.aiCallId } : {}),
                ...(record.acceptedBy ? { acceptedBy: record.acceptedBy } : {}),
              },
            }
          : {}),
      },
      options,
    );
  } else await removeDraftEntry(db, actor, { repositoryId, draftId, entryId }, options);
  const saved = await saveVersion(
    db,
    actor,
    { repositoryId, draftId, message: `Declined the proposed change to "${title}"` },
    options,
  );
  return {
    entryId,
    title,
    change: original ? 'restored' : 'removed',
    versionId: saved.version.id,
  };
}
