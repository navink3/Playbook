'use server';

/**
 * Server actions for the repository screens. Each one resolves the actor through @playbook/core,
 * calls core/repositories services, and returns a FormState or redirects. Every check of what
 * the person may do is made by the services; the screens only decide what to offer.
 */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  LICENCES,
  VISIBILITIES,
  validationError,
  type PlaybookErrorShape,
  type Licence,
  type Resolution,
  type Visibility,
} from '@playbook/contracts';
import {
  addShare,
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  deleteDraft,
  discardDraftChange,
  getDraft,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  removeShare,
  saveVersion,
  setVisibility,
  updateRepository,
  type PutDraftEntryOutput,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { listFromText } from './labels';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** Text with surrounding space removed; undefined when nothing was typed. */
function optional(form: FormData, name: string): string | undefined {
  const value = text(form, name).trim();
  return value ? value : undefined;
}

function checked(form: FormData, name: string): boolean {
  return form.get(name) === 'on' || form.get(name) === 'true';
}

function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

function succeeded(previous: FormState, done: string): FormState {
  return { done, version: (previous.version ?? 0) + 1 };
}

function repositoryPath(repositoryId: string, rest = ''): string {
  return `/repositories/${encodeURIComponent(repositoryId)}${rest}`;
}

/** Refreshes the repository frame and every screen inside it. */
function refreshRepository(repositoryId: string): void {
  revalidatePath(repositoryPath(repositoryId), 'layout');
  revalidatePath('/repositories');
}

function licenceOf(value: string): Licence | undefined {
  return (LICENCES as readonly string[]).includes(value) ? (value as Licence) : undefined;
}

function visibilityOf(value: string): Visibility | undefined {
  return (VISIBILITIES as readonly string[]).includes(value) ? (value as Visibility) : undefined;
}

// ------------------------------------------------------------ repositories

export async function createRepositoryAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation('/repositories/new');
  let repositoryId: string;
  try {
    const visibility = visibilityOf(text(form, 'visibility'));
    const licence = licenceOf(text(form, 'licence'));
    const summary = optional(form, 'summary');
    const objective = optional(form, 'objective');
    const repository = await createRepository(appDatabase(), actor, {
      name: text(form, 'name').trim(),
      ...(summary ? { summary } : {}),
      ...(objective ? { objective } : {}),
      ...(visibility ? { visibility } : {}),
      ...(licence ? { licence } : {}),
    });
    repositoryId = repository.id;
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/repositories');
  redirect(repositoryPath(repositoryId));
}

export async function updateSettingsAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, '/settings'));
  try {
    const licence = licenceOf(text(form, 'licence'));
    const approvals = Number.parseInt(text(form, 'requiredApprovals'), 10);
    await updateRepository(appDatabase(), actor, {
      repositoryId,
      name: text(form, 'name').trim(),
      summary: text(form, 'summary').trim(),
      objective: text(form, 'objective').trim(),
      industryCodes: form.getAll('industryCodes').filter((v): v is string => !!v && v !== ''),
      functions: listFromText(text(form, 'functions')),
      useCases: listFromText(text(form, 'useCases')),
      ...(licence ? { licence } : {}),
      reviewRequired: checked(form, 'reviewRequired'),
      ...(Number.isFinite(approvals) ? { requiredApprovals: approvals } : {}),
      acceptsContributions: checked(form, 'acceptsContributions'),
      allowExportAndAgents: checked(form, 'allowExportAndAgents'),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(previous, 'Settings saved.');
}

export async function setVisibilityAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, '/settings'));
  try {
    const visibility = visibilityOf(text(form, 'visibility'));
    if (!visibility)
      throw validationError([
        { field: '/visibility', code: 'required', message: 'This is required.' },
      ]);
    await setVisibility(appDatabase(), actor, { repositoryId, visibility });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(previous, 'Visibility changed.');
}

export async function addShareAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, '/settings'));
  try {
    await addShare(appDatabase(), actor, {
      repositoryId,
      granteeKind: 'group',
      granteeId: text(form, 'granteeId'),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(previous, 'Shared.');
}

export async function removeShareAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, '/settings'));
  try {
    await removeShare(appDatabase(), actor, {
      repositoryId,
      granteeKind: text(form, 'granteeKind') === 'organisation' ? 'organisation' : 'group',
      granteeId: text(form, 'granteeId'),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(previous, 'No longer shared.');
}

// ------------------------------------------------------------ drafts

/** Starts a draft and opens it; with an entry id, opens that entry's editor in the new draft. */
export async function startDraftAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId));
  const entryId = optional(form, 'entryId');
  let draftId: string;
  try {
    const title = optional(form, 'title');
    const draft = await createDraft(appDatabase(), actor, {
      repositoryId,
      ...(title ? { title } : {}),
    });
    draftId = draft.id;
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(
    repositoryPath(
      repositoryId,
      `/drafts/${draftId}${entryId ? `?entry=${encodeURIComponent(entryId)}` : ''}`,
    ),
  );
}

export interface PutEntryInput {
  repositoryId: string;
  draftId: string;
  /** Left out for a new entry. */
  entryId?: string;
  typeId: string;
  data: Record<string, unknown>;
}

export interface PutEntryResult {
  error?: PlaybookErrorShape;
  entryId?: string;
  change?: PutDraftEntryOutput['change'];
}

/** Adds or changes an entry in a draft. Problems come back with the fields they belong to. */
export async function putEntryAction(input: PutEntryInput): Promise<PutEntryResult> {
  const { actor } = await requireOrganisation(
    repositoryPath(input.repositoryId, `/drafts/${input.draftId}`),
  );
  try {
    const out = await putDraftEntry(appDatabase(), actor, {
      repositoryId: input.repositoryId,
      draftId: input.draftId,
      ...(input.entryId ? { entryId: input.entryId } : {}),
      entry: { typeId: input.typeId, data: input.data },
    });
    revalidatePath(repositoryPath(input.repositoryId, `/drafts/${input.draftId}`));
    return { entryId: out.entryId, change: out.change };
  } catch (error) {
    return { error: toPlaybookErrorShape(error) };
  }
}

async function draftChange(
  form: FormData,
  run: (input: { repositoryId: string; draftId: string; entryId: string }) => Promise<unknown>,
  done: string,
  previous: FormState,
): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const draftId = text(form, 'draftId');
  try {
    await run({ repositoryId, draftId, entryId: text(form, 'entryId') });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(repositoryPath(repositoryId, `/drafts/${draftId}`));
  return succeeded(previous, done);
}

export async function removeEntryAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(repositoryPath(text(form, 'repositoryId')));
  return draftChange(
    form,
    (input) => removeDraftEntry(appDatabase(), actor, input),
    'Entry removed from your draft.',
    previous,
  );
}

export async function discardChangeAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(repositoryPath(text(form, 'repositoryId')));
  return draftChange(
    form,
    (input) => discardDraftChange(appDatabase(), actor, input),
    'Change undone.',
    previous,
  );
}

export async function saveVersionAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const draftId = text(form, 'draftId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, `/drafts/${draftId}`));
  try {
    await saveVersion(appDatabase(), actor, {
      repositoryId,
      draftId,
      message: text(form, 'message').trim(),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(previous, 'Version saved in your draft.');
}

/** The choices made for each overlapping change, from fields named resolution:<conflict id>. */
function resolutionsFrom(form: FormData): Resolution[] {
  const out: Resolution[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('resolution:') || typeof value !== 'string') continue;
    if (value !== 'ours' && value !== 'theirs') continue;
    out.push({ conflictId: name.slice('resolution:'.length), choice: value });
  }
  return out;
}

/**
 * Publishes a saved draft to the repository. A draft the person started is then closed, since
 * its work is in the repository; someone else's draft is left for its owner.
 */
export async function publishDraftAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const draftId = text(form, 'draftId');
  const { actor, person } = await requireOrganisation(
    repositoryPath(repositoryId, `/drafts/${draftId}`),
  );
  const db = appDatabase();
  try {
    const expected = optional(form, 'expectedMainVersionId');
    const resolutions = resolutionsFrom(form);
    const draft = await getDraft(db, actor, { repositoryId, draftId });
    await publishDraft(db, actor, {
      repositoryId,
      draftId,
      ...(expected ? { expectedMainVersionId: expected } : {}),
      ...(resolutions.length > 0 ? { resolutions } : {}),
    });
    if (draft.ownerUserId === person.userId)
      await deleteDraft(db, actor, { repositoryId, draftId });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(repositoryPath(repositoryId, '?published=1'));
}

export async function deleteDraftAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const draftId = text(form, 'draftId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, `/drafts/${draftId}`));
  try {
    await deleteDraft(appDatabase(), actor, { repositoryId, draftId });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(repositoryPath(repositoryId));
}

// ------------------------------------------------------------ releases

export async function createReleaseAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, '/releases/new'));
  const version = text(form, 'version').trim();
  try {
    const versionId = optional(form, 'versionId');
    await createRelease(appDatabase(), actor, {
      repositoryId,
      version,
      notes: text(form, 'notes').trim(),
      ...(versionId ? { versionId } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(repositoryPath(repositoryId, `?released=${encodeURIComponent(version)}`));
}
