'use server';

/**
 * Server actions for the collaboration screens. Each one resolves the actor through @playbook/core,
 * calls one core/forks or core/change-requests service, and returns a FormState or moves on to
 * the next screen. Every check of what the person may do is made by the services; the screens
 * only decide what to offer.
 */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { REVIEW_DECISIONS, type ReviewDecision } from '@playbook/contracts';
import {
  acceptChangeRequest,
  appDatabase,
  applyUpdate,
  closeChangeRequest,
  createChangeRequest,
  createComment,
  createContribution,
  createReview,
  forkRepository,
  resolveComment,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { decisionsFrom, resolutionsFrom } from './form-data';
import { collaborationPaths } from './labels';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** Text with surrounding space removed; undefined when nothing was typed. */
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

function repositoryPath(repositoryId: string, rest = ''): string {
  return `/repositories/${encodeURIComponent(repositoryId)}${rest}`;
}

/** Refreshes the repository frame and every screen inside it. */
function refreshRepository(repositoryId: string): void {
  revalidatePath(repositoryPath(repositoryId), 'layout');
  revalidatePath('/repositories');
}

function requestNumber(form: FormData): number {
  const n = Number.parseInt(text(form, 'number'), 10);
  return Number.isFinite(n) ? n : 0;
}

// ------------------------------------------------------------ fork

/** Forks the chosen release into the person's organisation, with the licence accepted. */
export async function forkAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(collaborationPaths.fork(repositoryId));
  let forkId: string;
  try {
    const name = optional(form, 'name');
    const fork = await forkRepository(appDatabase(), actor, {
      repositoryId,
      releaseId: text(form, 'releaseId'),
      ...(name ? { name } : {}),
      acceptLicence: form.get('acceptLicence') === 'on',
    });
    forkId = fork.id;
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/repositories');
  redirect(repositoryPath(forkId));
}

// ------------------------------------------------------------ update from source

/**
 * Applies an update with the person's decision for each incoming change and their choice for each
 * overlap on a change they take. Anything unanswered comes back from the service as a problem and
 * nothing in the fork changes.
 */
export async function applyUpdateAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(collaborationPaths.updates(repositoryId));
  let query: string;
  try {
    const decisions = decisionsFrom(form);
    const declined = new Set(
      decisions.filter((d) => d.decision === 'decline').map((d) => d.entryId),
    );
    const resolutions = resolutionsFrom(form, declined);
    const expected = optional(form, 'expectedVersionId');
    const applied = await applyUpdate(appDatabase(), actor, {
      repositoryId,
      updateId: text(form, 'updateId'),
      decisions,
      ...(resolutions.length > 0 ? { resolutions } : {}),
      ...(expected ? { expectedVersionId: expected } : {}),
    });
    query = `?applied=${encodeURIComponent(applied.toRelease.version)}&taken=${applied.accepted.length}&kept=${applied.declined.length}`;
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(collaborationPaths.updates(repositoryId, query));
}

// ------------------------------------------------------------ change requests

/** Proposes a saved draft for review and opens the new change request. */
export async function askForReviewAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const draftId = text(form, 'draftId');
  const { actor } = await requireOrganisation(repositoryPath(repositoryId, `/drafts/${draftId}`));
  let number: number;
  try {
    const description = optional(form, 'description');
    const request = await createChangeRequest(appDatabase(), actor, {
      repositoryId,
      draftId,
      title: text(form, 'title').trim(),
      ...(description ? { description } : {}),
    });
    number = request.number;
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(collaborationPaths.changeRequest(repositoryId, number, '?opened=1'));
}

/** Approves, asks for changes or comments, on the version the reviewer read. */
export async function reviewAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const number = requestNumber(form);
  const { actor } = await requireOrganisation(
    collaborationPaths.changeRequest(repositoryId, number),
  );
  const decision = text(form, 'decision');
  try {
    const body = optional(form, 'body');
    const expected = optional(form, 'expectedVersionId');
    await createReview(appDatabase(), actor, {
      repositoryId,
      number,
      decision: ((REVIEW_DECISIONS as readonly string[]).includes(decision)
        ? decision
        : '') as ReviewDecision,
      ...(body ? { body } : {}),
      ...(expected ? { expectedVersionId: expected } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(
    previous,
    decision === 'approve'
      ? 'You approved these changes.'
      : decision === 'request-changes'
        ? 'You asked for changes.'
        : 'Your review is recorded.',
  );
}

/** Comments on the change request, or on one change in it. */
export async function commentAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const number = requestNumber(form);
  const { actor } = await requireOrganisation(
    collaborationPaths.changeRequest(repositoryId, number),
  );
  try {
    const entryId = optional(form, 'entryId');
    await createComment(appDatabase(), actor, {
      repositoryId,
      number,
      body: text(form, 'body').trim(),
      ...(entryId ? { entryId } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(previous, 'Comment added.');
}

/** Marks a comment as dealt with. */
export async function resolveCommentAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const number = requestNumber(form);
  const { actor } = await requireOrganisation(
    collaborationPaths.changeRequest(repositoryId, number),
  );
  try {
    await resolveComment(appDatabase(), actor, {
      repositoryId,
      number,
      commentId: text(form, 'commentId'),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  return succeeded(previous, 'Marked as dealt with.');
}

/** Accepts the change request, with a choice for each overlap with the repository's version. */
export async function acceptAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const number = requestNumber(form);
  const { actor } = await requireOrganisation(
    collaborationPaths.changeRequest(repositoryId, number),
  );
  try {
    const resolutions = resolutionsFrom(form);
    const expectedVersionId = optional(form, 'expectedVersionId');
    const expectedMainVersionId = optional(form, 'expectedMainVersionId');
    await acceptChangeRequest(appDatabase(), actor, {
      repositoryId,
      number,
      ...(resolutions.length > 0 ? { resolutions } : {}),
      ...(expectedVersionId ? { expectedVersionId } : {}),
      ...(expectedMainVersionId ? { expectedMainVersionId } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(collaborationPaths.changeRequest(repositoryId, number, '?accepted=1'));
}

/** Closes the change request without accepting it. */
export async function closeAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const number = requestNumber(form);
  const { actor } = await requireOrganisation(
    collaborationPaths.changeRequest(repositoryId, number),
  );
  try {
    await closeChangeRequest(appDatabase(), actor, { repositoryId, number });
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(collaborationPaths.changeRequest(repositoryId, number, '?closed=1'));
}

// ------------------------------------------------------------ contributions

/** Sends exactly the contribution the person previewed to the source's author. */
export async function sendContributionAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(collaborationPaths.contribute(repositoryId));
  let number: number;
  try {
    const entryIds = form.getAll('entry').filter((v): v is string => typeof v === 'string' && !!v);
    const title = optional(form, 'title');
    const description = optional(form, 'description');
    const expectedContentId = optional(form, 'expectedContentId');
    const request = await createContribution(appDatabase(), actor, {
      repositoryId,
      entryIds,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(expectedContentId ? { expectedContentId } : {}),
    });
    number = request.number;
  } catch (error) {
    return failed(error);
  }
  refreshRepository(repositoryId);
  redirect(collaborationPaths.contribute(repositoryId, `?sent=${number}`));
}
