'use server';

/**
 * Server actions for the connected-app screens. Each one calls one @playbook/connectors service with
 * the person's actor: connecting an app, checking or renewing its sign-in, disconnecting it,
 * renaming it and choosing what automations may do in it. Every check (only owners and admins,
 * only available apps) is made by the services.
 */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  connectConnection,
  createConnection,
  disconnectConnection,
  grantTools,
  testConnection,
  updateConnection,
} from '@playbook/connectors';
import { appDatabase } from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { accountFrom, credentialsFrom } from './labels';

const HOME = '/connections';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

function succeeded(previous: FormState, done: string): FormState {
  return { done, version: (previous.version ?? 0) + 1 };
}

function connectionPath(connectionId: string, rest = ''): string {
  return `${HOME}/${encodeURIComponent(connectionId)}${rest}`;
}

function refresh(connectionId?: string): void {
  revalidatePath(HOME);
  if (connectionId) revalidatePath(connectionPath(connectionId));
}

/**
 * Connects an app from the catalogue. With an access key it is checked with the app and
 * connected at once; an app you sign in to sends the person there and back.
 */
export async function connectAppAction(_previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(HOME);
  let target: string;
  try {
    const credentials = credentialsFrom(form);
    const account = accountFrom(form);
    const created = await createConnection(appDatabase(), actor, {
      connectorId: text(form, 'connectorId'),
      name: text(form, 'name').trim(),
      ...(credentials ? { credentials } : {}),
      ...(account ? { account } : {}),
      redirectTo: HOME,
    });
    target = created.authorizeUrl ?? connectionPath(created.connection.id, '?connected=1');
  } catch (error) {
    return failed(error);
  }
  refresh();
  redirect(target);
}

/** Connects an existing connection again, with a new access key or by signing in again. */
export async function reconnectAction(previous: FormState, form: FormData): Promise<FormState> {
  const connectionId = text(form, 'connectionId');
  const { actor } = await requireOrganisation(connectionPath(connectionId));
  let authorizeUrl: string | undefined;
  try {
    const credentials = credentialsFrom(form);
    const account = accountFrom(form);
    const out = await connectConnection(appDatabase(), actor, {
      connectionId,
      ...(credentials ? { credentials } : {}),
      ...(account ? { account } : {}),
      redirectTo: connectionPath(connectionId),
    });
    authorizeUrl = out.authorizeUrl;
  } catch (error) {
    return failed(error);
  }
  if (authorizeUrl) redirect(authorizeUrl);
  refresh(connectionId);
  return succeeded(previous, 'Connected.');
}

/** Checks the stored sign-in still works; the result is recorded on the connection. */
export async function testConnectionAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const connectionId = text(form, 'connectionId');
  const { actor } = await requireOrganisation(connectionPath(connectionId));
  try {
    const result = await testConnection(appDatabase(), actor, { connectionId });
    refresh(connectionId);
    if (!result.ok && result.error) return { error: result.error };
  } catch (error) {
    return failed(error);
  }
  return succeeded(previous, 'The connection works.');
}

/** Disconnects: the stored sign-in and every permission are removed. */
export async function disconnectAction(previous: FormState, form: FormData): Promise<FormState> {
  const connectionId = text(form, 'connectionId');
  const { actor } = await requireOrganisation(connectionPath(connectionId));
  try {
    await disconnectConnection(appDatabase(), actor, { connectionId });
  } catch (error) {
    return failed(error);
  }
  refresh(connectionId);
  return succeeded(previous, 'Disconnected. Its sign-in and permissions were removed.');
}

/** Renames a connection. */
export async function renameConnectionAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const connectionId = text(form, 'connectionId');
  const { actor } = await requireOrganisation(connectionPath(connectionId));
  try {
    await updateConnection(appDatabase(), actor, {
      connectionId,
      name: text(form, 'name').trim(),
    });
  } catch (error) {
    return failed(error);
  }
  refresh(connectionId);
  return succeeded(previous, 'Name saved.');
}

/** Replaces what automations may do through a connection: the tools ticked, and no others. */
export async function grantToolsAction(previous: FormState, form: FormData): Promise<FormState> {
  const connectionId = text(form, 'connectionId');
  const { actor } = await requireOrganisation(connectionPath(connectionId));
  try {
    const toolIds = form.getAll('toolIds').filter((v): v is string => typeof v === 'string');
    await grantTools(appDatabase(), actor, { connectionId, toolIds });
  } catch (error) {
    return failed(error);
  }
  refresh(connectionId);
  return succeeded(previous, 'Permissions saved.');
}
