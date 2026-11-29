'use server';

/**
 * Server actions for the Reviews screen. Each resolves the actor through the identity feature and
 * calls one @playbook/core service, which authorises, validates and audits.
 */
import { revalidatePath } from 'next/cache';
import { validationError } from '@playbook/contracts';
import {
  appDatabase,
  deleteMyReview,
  deleteReviewReply,
  hideReview,
  replyToReview,
  saveMyReview,
  showReview,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { reviewsPath } from './labels';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

async function act(
  previous: FormState,
  form: FormData,
  done: string,
  work: (actor: Awaited<ReturnType<typeof requireOrganisation>>['actor']) => Promise<unknown>,
): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  try {
    const { actor } = await requireOrganisation(reviewsPath(repositoryId));
    await work(actor);
  } catch (error) {
    return failed(error);
  }
  revalidatePath(reviewsPath(repositoryId));
  return { done, version: (previous.version ?? 0) + 1 };
}

/** Writes or changes the company's review. */
export async function saveReviewAction(previous: FormState, form: FormData): Promise<FormState> {
  const rating = Number(text(form, 'rating'));
  if (!Number.isInteger(rating) || rating < 1 || rating > 5)
    return failed(
      validationError([{ field: '/rating', code: 'required', message: 'Choose how many stars.' }]),
    );
  return act(previous, form, 'Your company’s review is saved.', (actor) =>
    saveMyReview(appDatabase(), actor, {
      repositoryId: text(form, 'repositoryId'),
      rating,
      text: text(form, 'text'),
      showNames: form.get('showNames') === 'on',
    }),
  );
}

/** Removes the company's review. */
export async function deleteReviewAction(previous: FormState, form: FormData): Promise<FormState> {
  return act(previous, form, 'Your company’s review is removed.', (actor) =>
    deleteMyReview(appDatabase(), actor, { repositoryId: text(form, 'repositoryId') }),
  );
}

/** The publisher's reply under a review. */
export async function replyAction(previous: FormState, form: FormData): Promise<FormState> {
  return act(previous, form, 'Your reply is saved.', (actor) =>
    replyToReview(appDatabase(), actor, {
      repositoryId: text(form, 'repositoryId'),
      reviewId: text(form, 'reviewId'),
      text: text(form, 'text'),
    }),
  );
}

/** Removes the publisher's reply. */
export async function deleteReplyAction(previous: FormState, form: FormData): Promise<FormState> {
  return act(previous, form, 'Your reply is removed.', (actor) =>
    deleteReviewReply(appDatabase(), actor, {
      repositoryId: text(form, 'repositoryId'),
      reviewId: text(form, 'reviewId'),
    }),
  );
}

/** Operators: hides a review, with the reason. */
export async function hideReviewAction(previous: FormState, form: FormData): Promise<FormState> {
  return act(previous, form, 'The review is hidden.', (actor) =>
    hideReview(appDatabase(), actor, {
      repositoryId: text(form, 'repositoryId'),
      reviewId: text(form, 'reviewId'),
      reason: text(form, 'reason'),
    }),
  );
}

/** Operators: shows a hidden review again. */
export async function showReviewAction(previous: FormState, form: FormData): Promise<FormState> {
  return act(previous, form, 'The review is shown again.', (actor) =>
    showReview(appDatabase(), actor, {
      repositoryId: text(form, 'repositoryId'),
      reviewId: text(form, 'reviewId'),
    }),
  );
}
