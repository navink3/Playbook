'use server';

/**
 * Server actions for the portfolio screens and the member's sharing choices. Each resolves the
 * actor through the identity feature and calls one @playbook/core service, which authorises,
 * validates and audits.
 */
import { revalidatePath } from 'next/cache';
import { appDatabase, recommendUpdate, revokeSharedMetric, shareMetric } from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';

const SETTINGS_PATH = '/settings/portfolios';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

/** Recommends the chosen release of a library repository to every member of the portfolio. */
export async function recommendUpdateAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const groupId = text(form, 'groupId');
  try {
    const { actor } = await requireOrganisation(`/portfolio/${groupId}`);
    const message = text(form, 'message').trim();
    await recommendUpdate(appDatabase(), actor, {
      groupId,
      repositoryId: text(form, 'repositoryId'),
      releaseId: text(form, 'releaseId'),
      ...(message ? { message } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(`/portfolio/${groupId}`);
  return {
    done: 'Recommended. Every member organisation has been told.',
    version: (previous.version ?? 0) + 1,
  };
}

/** Shares a metric value from the organisation's Company Brain with a portfolio's owner. */
export async function shareMetricAction(previous: FormState, form: FormData): Promise<FormState> {
  const groupId = text(form, 'groupId');
  try {
    const { actor } = await requireOrganisation(SETTINGS_PATH);
    await shareMetric(appDatabase(), actor, {
      groupId,
      brainEntryId: text(form, 'brainEntryId'),
      label: text(form, 'label'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(SETTINGS_PATH);
  revalidatePath(`/portfolio/${groupId}`);
  return { done: 'Shared with the portfolio owner.', version: (previous.version ?? 0) + 1 };
}

/** Stops sharing a metric: the portfolio owner can no longer see it or its values. */
export async function revokeMetricAction(_previous: FormState, form: FormData): Promise<FormState> {
  const groupId = text(form, 'groupId');
  try {
    const { actor } = await requireOrganisation(SETTINGS_PATH);
    await revokeSharedMetric(appDatabase(), actor, {
      groupId,
      sharedMetricId: text(form, 'sharedMetricId'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(SETTINGS_PATH);
  revalidatePath(`/portfolio/${groupId}`);
  return { done: 'No longer shared.' };
}
