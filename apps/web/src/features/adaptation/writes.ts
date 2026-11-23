/**
 * The adaptation screen's writes that are more than one core call: choosing a setting for a
 * parameter by hand, clearing it, declining one AI-proposed customisation, and starting a draft
 * to adapt a fork that changes only through review. Each goes through @hub/core services with the
 * person's actor; the services make every check.
 *
 * A person's setting, like a person's data link (WP-25), goes straight to the main version: a
 * draft is started, the setting written, saved and applied, and the draft discarded, also when a
 * step fails. In a named draft it is simply written there, for the person to save and propose.
 */
import { randomUUID } from 'node:crypto';
import { HubError, validationError, type Actor, type ValidationIssue } from '@hub/contracts';
import {
  ADAPTATION_TYPES,
  appDatabase,
  createDraft,
  deleteDraft,
  getAdaptation,
  getChangeRequest,
  listEntries,
  publishDraft,
  putDraftEntry,
  recordAdaptation,
  removeDraftEntry,
  saveVersion,
  type AdaptationParameter,
} from '@hub/core';
import { ADAPTATION_DRAFT_TITLE } from './labels';
import { draftIdOfRequest } from './server';

/** The title of drafts started to apply a person's settings to the main version. */
export const SETTINGS_DRAFT_TITLE = 'Settings';

/**
 * Makes a change in a draft of its own and applies it to the main version, then discards the
 * draft. Nothing is applied if a step fails, and the draft is discarded then too.
 */
async function applyToMain(
  actor: Actor,
  repositoryId: string,
  message: string,
  write: (draftId: string) => Promise<boolean>,
): Promise<void> {
  const db = appDatabase();
  const draft = await createDraft(db, actor, { repositoryId, title: SETTINGS_DRAFT_TITLE });
  const discard = () =>
    deleteDraft(db, actor, { repositoryId, draftId: draft.id }).catch(() => undefined);
  try {
    if (await write(draft.id)) {
      await saveVersion(db, actor, { repositoryId, draftId: draft.id, message });
      await publishDraft(db, actor, { repositoryId, draftId: draft.id });
    }
  } catch (error) {
    await discard();
    throw error;
  }
  await discard();
}

/** Writes to the named draft, or to the main version through a draft of its own. */
async function writeTo(
  actor: Actor,
  target: { repositoryId: string; draftId?: string },
  message: string,
  write: (draftId: string) => Promise<boolean>,
): Promise<void> {
  if (target.draftId) await write(target.draftId);
  else await applyToMain(actor, target.repositoryId, message, write);
  await recordAdaptation(appDatabase(), actor, { repositoryId: target.repositoryId });
}

/** The parameter as the adaptation sees it, or NOT_FOUND. */
async function parameterOf(
  actor: Actor,
  target: { repositoryId: string; draftId?: string },
  parameterId: string,
): Promise<AdaptationParameter> {
  const adaptation = await getAdaptation(appDatabase(), actor, {
    repositoryId: target.repositoryId,
    ...(target.draftId ? { draftId: target.draftId } : {}),
  });
  const parameter = adaptation.parameters.find((p) => p.entryId === parameterId);
  if (!parameter)
    throw new HubError('NOT_FOUND', { message: 'This playbook has no such setting.' });
  return parameter;
}

/** Validation problems of a draft write, at the setting form's own fields. */
function atFormFields(error: unknown): unknown {
  if (!(error instanceof HubError) || error.code !== 'VALIDATION_FAILED') return error;
  const issues = (error.details as { issues?: ValidationIssue[] } | undefined)?.issues;
  if (!issues) return error;
  // The entry's fields, at /entry/data/<field> or /<field> depending on where they were checked.
  const field = (path: string) => {
    const key = path.replace(/^\/entry\/data/, '');
    if (/^\/(number|text|flag|quantity\/value)$/.test(key)) return '/value';
    if (key === '/quantity/unit' || key === '/quantity') return '/unit';
    if (key === '/rationale') return '/rationale';
    return path;
  };
  return validationError(issues.map((i) => ({ ...i, field: field(i.field) })));
}

/** Data with its keys in order, so the same setting compares equal however it was built. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export interface SaveSettingInput {
  repositoryId: string;
  draftId?: string;
  /** The playbook's parameter (hub.parameter). */
  parameterId: string;
  /** The value fields of the setting: number, quantity, text or flag. */
  value: Record<string, unknown>;
  /** Why this value, in the person's words. */
  rationale?: string;
}

/**
 * Chooses the company's value for one of the playbook's parameters: a setting
 * (hub.parameter-value, company-private) in the fork, replacing the one it has. A person states
 * the value for the company, so it rests on their statement (verified, C4).
 */
export async function saveSetting(
  actor: Actor,
  input: SaveSettingInput,
): Promise<{ entryId: string; change: 'added' | 'changed' | 'unchanged' }> {
  const parameter = await parameterOf(actor, input, input.parameterId);
  const entryId = parameter.value?.id ?? randomUUID();
  const data: Record<string, unknown> = {
    name: parameter.title.slice(0, 200) || 'Setting',
    parameter: { entryId: parameter.entryId },
    ...input.value,
    ...(input.rationale ? { rationale: input.rationale } : {}),
  };
  // The same setting again changes nothing: it keeps the statement it was saved with.
  if (parameter.value && canonical(parameter.value.data) === canonical(data))
    return { entryId, change: 'unchanged' };
  let change: 'added' | 'changed' | 'unchanged' = 'unchanged';
  try {
    await writeTo(actor, input, `Chose the setting for "${parameter.title}"`, async (draftId) => {
      const put = await putDraftEntry(appDatabase(), actor, {
        repositoryId: input.repositoryId,
        draftId,
        entryId,
        entry: { typeId: ADAPTATION_TYPES.setting, data },
        provenance: {
          basis: 'verified-fact',
          sources: [{ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() }],
          ai: 'none',
        },
      });
      change = put.change;
      return put.change !== 'unchanged';
    });
  } catch (error) {
    throw atFormFields(error);
  }
  return { entryId, change };
}

/** Removes the company's setting for a parameter, so the playbook's suggestion applies again. */
export async function clearSetting(
  actor: Actor,
  input: { repositoryId: string; draftId?: string; parameterId: string },
): Promise<void> {
  const parameter = await parameterOf(actor, input, input.parameterId);
  const settingId = parameter.value?.id;
  if (!settingId)
    throw new HubError('NOT_FOUND', { message: 'This setting has not been chosen yet.' });
  await writeTo(actor, input, `Cleared the setting for "${parameter.title}"`, async (draftId) => {
    await removeDraftEntry(appDatabase(), actor, {
      repositoryId: input.repositoryId,
      draftId,
      entryId: settingId,
    });
    return true;
  });
}

/**
 * Declines one customisation of an AI proposal: its entry goes back to how it was where the
 * proposal started (or is taken out, for a new setting), and the proposal's draft is saved, so
 * the change request no longer holds it. Only while the request is open; the draft's owner only
 * (draft.edit, checked by the service).
 */
export async function declineCustomisation(
  actor: Actor,
  input: { repositoryId: string; number: number; entryId: string },
): Promise<{ title: string }> {
  const db = appDatabase();
  const request = await getChangeRequest(db, actor, {
    repositoryId: input.repositoryId,
    number: input.number,
  });
  const draftId = draftIdOfRequest(request);
  if (request.status !== 'open' || !draftId)
    throw new HubError('VALIDATION_FAILED', {
      message: 'This change request is no longer open, so its customisations cannot change.',
    });
  const [proposed, start] = await Promise.all([
    listEntries(db, actor, { repositoryId: input.repositoryId, at: `draft:${draftId}` }),
    listEntries(db, actor, {
      repositoryId: input.repositoryId,
      at: request.baseCommitId,
      withProvenance: true,
    }),
  ]);
  const entry = proposed.entries.find((e) => e.id === input.entryId);
  const original = start.entries.find((e) => e.id === input.entryId);
  if (!entry && !original)
    throw new HubError('NOT_FOUND', { message: 'This proposal has no such customisation.' });
  const title = entry?.title || original?.title || 'the customisation';
  if (original) {
    const record = original.provenance;
    await putDraftEntry(db, actor, {
      repositoryId: input.repositoryId,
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
    });
  } else
    await removeDraftEntry(db, actor, {
      repositoryId: input.repositoryId,
      draftId,
      entryId: input.entryId,
    });
  await saveVersion(db, actor, {
    repositoryId: input.repositoryId,
    draftId,
    message: `Declined the proposed change to "${title}"`,
  });
  return { title };
}

/**
 * Starts a draft to adapt a fork that changes only through review: data links and settings are
 * written there, then saved and proposed as a change request from the draft screen.
 */
export async function startAdaptationDraft(
  actor: Actor,
  repositoryId: string,
): Promise<{ draftId: string }> {
  const draft = await createDraft(appDatabase(), actor, {
    repositoryId,
    title: ADAPTATION_DRAFT_TITLE,
  });
  return { draftId: draft.id };
}
