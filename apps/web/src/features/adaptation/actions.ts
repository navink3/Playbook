'use server';

/**
 * Server actions for the adaptation screen. Each resolves the actor through @playbook/core, calls
 * core/adaptation (or the writes in writes.ts, which call core services), and returns a FormState
 * so the screen stays put and shows what happened. Every check of what the person may do is made
 * by the services; the screen only decides what to offer.
 */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { validationError, type DataSourceValue } from '@playbook/contracts';
import {
  appDatabase,
  linkRequirement,
  proposeCustomisations,
  unlinkRequirement,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import {
  PROPOSAL_SCOPE_CHOICES,
  adaptationPaths,
  dataSourceFrom,
  settingValueFrom,
  valueKindOf,
} from './labels';
import { clearSetting, declineCustomisation, saveSetting, startAdaptationDraft } from './writes';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function optional(form: FormData, name: string): string | undefined {
  const value = text(form, name).trim();
  return value ? value : undefined;
}

function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

function succeeded(previous: FormState, done: string): FormState {
  return { done, version: (previous.version ?? 0) + 1 };
}

/** Where the form was sent from: the fork and, when adapting in a draft, the draft. */
function target(form: FormData): { repositoryId: string; draftId?: string } {
  const draftId = optional(form, 'draftId');
  return { repositoryId: text(form, 'repositoryId'), ...(draftId ? { draftId } : {}) };
}

/** Refreshes the repository frame and every screen inside it. */
function refresh(repositoryId: string): void {
  revalidatePath(`/repositories/${encodeURIComponent(repositoryId)}`, 'layout');
}

async function actorFor(form: FormData) {
  const where = target(form);
  const { actor } = await requireOrganisation(
    adaptationPaths.adapt(where.repositoryId, where.draftId ? { draft: where.draftId } : {}),
  );
  return { actor, where };
}

/** Links a requirement to the company data chosen, replacing the link it had. */
export async function linkRequirementAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  try {
    const source = dataSourceFrom(text(form, 'source'));
    if (!source)
      throw validationError([
        { field: '/source', code: 'required', message: 'Choose the company data to link.' },
      ]);
    const note = optional(form, 'note');
    const out = await linkRequirement(appDatabase(), actor, {
      ...where,
      requirementId: text(form, 'requirementId'),
      source,
      ...(note ? { note } : {}),
    });
    refresh(where.repositoryId);
    return succeeded(
      previous,
      out.change === 'unchanged' ? 'Already linked to this data.' : 'Linked to your data.',
    );
  } catch (error) {
    return failed(error);
  }
}

/** Removes a requirement's link, so it shows as missing again. */
export async function unlinkRequirementAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  try {
    await unlinkRequirement(appDatabase(), actor, {
      ...where,
      requirementId: text(form, 'requirementId'),
    });
    refresh(where.repositoryId);
    return succeeded(previous, 'Link removed.');
  } catch (error) {
    return failed(error);
  }
}

/** Chooses the company's value for a parameter. */
export async function saveSettingAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  try {
    const kind = valueKindOf({ valueKind: text(form, 'valueKind') });
    const choices = form.getAll('choice').filter((c): c is string => typeof c === 'string');
    const unit = optional(form, 'defaultUnit');
    const read = settingValueFrom(form, kind, { ...(unit ? { unit } : {}), choices });
    if (!read.value) throw validationError(read.issues);
    const rationale = optional(form, 'rationale');
    const out = await saveSetting(actor, {
      ...where,
      parameterId: text(form, 'parameterId'),
      value: read.value,
      ...(rationale ? { rationale } : {}),
    });
    refresh(where.repositoryId);
    return succeeded(previous, out.change === 'unchanged' ? 'No change.' : 'Setting saved.');
  } catch (error) {
    return failed(error);
  }
}

/** Removes the company's setting for a parameter. */
export async function clearSettingAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  try {
    await clearSetting(actor, { ...where, parameterId: text(form, 'parameterId') });
    refresh(where.repositoryId);
    return succeeded(previous, 'Setting cleared.');
  } catch (error) {
    return failed(error);
  }
}

/**
 * Asks AI to propose customisations as a change request, then opens it for review. Without a
 * model this is AI_NOT_CONNECTED, shown beside the button, and nothing is written.
 */
export async function proposeCustomisationsAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  let number: number;
  try {
    const scope = PROPOSAL_SCOPE_CHOICES.find((c) => c.value === text(form, 'scope'))?.value;
    const instructions = optional(form, 'instructions');
    const out = await proposeCustomisations(appDatabase(), actor, {
      repositoryId: where.repositoryId,
      ...(scope ? { scope } : {}),
      ...(instructions ? { instructions } : {}),
    });
    number = out.changeRequest.number;
  } catch (error) {
    return failed(error);
  }
  refresh(where.repositoryId);
  redirect(
    `${adaptationPaths.adapt(where.repositoryId, where.draftId ? { draft: where.draftId } : {})}#proposed-${number}`,
  );
}

/** Declines one AI-proposed customisation: the change request no longer holds it. */
export async function declineCustomisationAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  try {
    const out = await declineCustomisation(actor, {
      repositoryId: where.repositoryId,
      number: Number.parseInt(text(form, 'number'), 10) || 0,
      entryId: text(form, 'entryId'),
    });
    refresh(where.repositoryId);
    return succeeded(previous, `Declined the change to “${out.title}”.`);
  } catch (error) {
    return failed(error);
  }
}

/** Starts a draft to adapt a fork that changes only through review, and adapts in it. */
export async function startAdaptationDraftAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  let draftId: string;
  try {
    draftId = (await startAdaptationDraft(actor, where.repositoryId)).draftId;
  } catch (error) {
    return failed(error);
  }
  refresh(where.repositoryId);
  redirect(adaptationPaths.adapt(where.repositoryId, { draft: draftId }));
}

/** A data source as the suggestion form sends it (JSON), checked before use. */
function suggestedSource(raw: string): DataSourceValue | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const str = (key: string) => (typeof v[key] === 'string' ? (v[key] as string) : undefined);
  if (v.kind === 'brain-entry' && str('entryId'))
    return {
      kind: 'brain-entry',
      entryId: str('entryId')!,
      ...(str('field') ? { field: str('field')! } : {}),
    };
  if (v.kind === 'dataset-column' && str('datasetId') && str('column'))
    return { kind: 'dataset-column', datasetId: str('datasetId')!, column: str('column')! };
  if (v.kind === 'connector-tool' && str('connectionId') && str('toolId'))
    return {
      kind: 'connector-tool',
      connectionId: str('connectionId')!,
      toolId: str('toolId')!,
      ...(str('outputPath') ? { outputPath: str('outputPath')! } : {}),
    };
  return null;
}

/** Links a requirement to the company data the opportunity scan suggested. */
export async function acceptSuggestedLinkAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor, where } = await actorFor(form);
  try {
    const source = suggestedSource(text(form, 'source'));
    if (!source)
      throw validationError([
        {
          field: '/source',
          code: 'invalid',
          message: 'This suggestion could not be read. Reload the page.',
        },
      ]);
    await linkRequirement(appDatabase(), actor, {
      ...where,
      requirementId: text(form, 'requirementId'),
      source,
      note: 'Suggested by the opportunity scan.',
    });
  } catch (error) {
    return failed(error);
  }
  // The suggestion goes once linked, so the confirmation is shown above the list instead.
  refresh(where.repositoryId);
  const path = adaptationPaths.adapt(
    where.repositoryId,
    where.draftId ? { draft: where.draftId } : {},
  );
  redirect(`${path}${path.includes('?') ? '&' : '?'}suggestion=linked`);
}
