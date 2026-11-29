/**
 * The adaptation screen's writes beyond linking data: choosing a setting for a parameter by hand,
 * clearing it, declining one AI-proposed customisation, and starting a draft to adapt a fork that
 * changes only through review. Each is one call to @playbook/core with the person's actor
 * (core/adaptation setParameterValue, clearParameterValue and declineCustomisation), so the screen,
 * the API and MCP follow one set of rules; the services make every check. What is left here is the
 * form's side: where a problem is shown.
 */
import {
  PlaybookError,
  validationError,
  type Actor,
  type ValidationIssue,
} from '@playbook/contracts';
import {
  appDatabase,
  clearParameterValue,
  createDraft,
  declineCustomisation as declineProposedCustomisation,
  setParameterValue,
  type SettingValue,
} from '@playbook/core';
import { ADAPTATION_DRAFT_TITLE } from './labels';

/** Validation problems of a setting, at the setting form's own fields. */
function atFormFields(error: unknown): unknown {
  if (!(error instanceof PlaybookError) || error.code !== 'VALIDATION_FAILED') return error;
  const issues = (error.details as { issues?: ValidationIssue[] } | undefined)?.issues;
  if (!issues) return error;
  // The service reports the value at /value/<field>; the form has one value box and a unit.
  const field = (path: string) => {
    if (path === '/value/quantity/unit') return '/unit';
    if (path.startsWith('/value')) return '/value';
    return path;
  };
  return validationError(issues.map((i) => ({ ...i, field: field(i.field) })));
}

export interface SaveSettingInput {
  repositoryId: string;
  draftId?: string;
  /** The playbook's parameter (hub.parameter). */
  parameterId: string;
  /** The value fields of the setting: number, quantity, text or flag. */
  value: SettingValue;
  /** Why this value, in the person's words. */
  rationale?: string;
}

/**
 * Chooses the company's value for one of the playbook's parameters (core setParameterValue): to
 * the main version, or to the named draft.
 */
export async function saveSetting(
  actor: Actor,
  input: SaveSettingInput,
): Promise<{ entryId: string; change: 'added' | 'changed' | 'unchanged' }> {
  try {
    const out = await setParameterValue(appDatabase(), actor, input);
    return { entryId: out.setting.id, change: out.change };
  } catch (error) {
    throw atFormFields(error);
  }
}

/** Removes the company's setting for a parameter, so the playbook's suggestion applies again. */
export async function clearSetting(
  actor: Actor,
  input: { repositoryId: string; draftId?: string; parameterId: string },
): Promise<void> {
  await clearParameterValue(appDatabase(), actor, input);
}

/**
 * Declines one customisation of an AI proposal (core declineCustomisation): the change request
 * no longer holds it.
 */
export async function declineCustomisation(
  actor: Actor,
  input: { repositoryId: string; number: number; entryId: string },
): Promise<{ title: string }> {
  const out = await declineProposedCustomisation(appDatabase(), actor, input);
  return { title: out.title };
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
