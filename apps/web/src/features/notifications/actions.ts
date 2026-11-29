'use server';

/**
 * Server actions for the inbox, notification settings and the Watch button. Each resolves the
 * actor through the identity feature and calls one @playbook/core service.
 */
import { revalidatePath } from 'next/cache';
import {
  NOTIFIABLE_EVENTS,
  appDatabase,
  markAllNotificationsRead,
  markNotificationRead,
  unwatchRepository,
  updateNotificationPreferences,
  watchRepository,
  type NotificationChannel,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';

const CHANNELS: readonly NotificationChannel[] = ['in-app', 'email'];

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

export async function markReadAction(_previous: FormState, form: FormData): Promise<FormState> {
  try {
    const { actor } = await requireOrganisation('/inbox');
    await markNotificationRead(appDatabase(), actor, { notificationId: text(form, 'id') });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/inbox');
  return { done: 'Marked as read.' };
}

export async function markAllReadAction(previous: FormState, _form: FormData): Promise<FormState> {
  try {
    const { actor } = await requireOrganisation('/inbox');
    await markAllNotificationsRead(appDatabase(), actor, {});
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/inbox');
  return { done: 'Everything is marked as read.', version: (previous.version ?? 0) + 1 };
}

/** Saves every setting on the form: a ticked box is on, an unticked one off. */
export async function savePreferencesAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  try {
    const { actor } = await requireOrganisation('/inbox');
    await updateNotificationPreferences(appDatabase(), actor, {
      preferences: NOTIFIABLE_EVENTS.flatMap((event) =>
        CHANNELS.map((channel) => ({
          event,
          channel,
          enabled: form.get(`${channel}:${event}`) === 'on',
        })),
      ),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/inbox');
  return { done: 'Your notification settings are saved.', version: (previous.version ?? 0) + 1 };
}

/** Watches or stops watching the repository named on the form. */
export async function watchAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const watching = text(form, 'watching') === 'true';
  try {
    const { actor } = await requireOrganisation(`/repositories/${repositoryId}`);
    if (watching) await unwatchRepository(appDatabase(), actor, { repositoryId });
    else await watchRepository(appDatabase(), actor, { repositoryId });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(`/repositories/${repositoryId}`, 'layout');
  return {
    done: watching
      ? 'You no longer watch this repository.'
      : 'You will hear about new releases of this repository.',
  };
}
