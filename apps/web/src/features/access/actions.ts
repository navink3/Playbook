'use server';

/**
 * Server actions for the AI tools and access screen. Each resolves the person and organisation
 * through @playbook/core, calls one core/tokens service and returns what the form shows.
 */
import { revalidatePath } from 'next/cache';
import { TOKEN_SCOPES, type TokenScope } from '@playbook/contracts';
import { appDatabase, createAgent, createToken, disableAgent, revokeToken } from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';

const PATH = '/settings/access';

/** A form's result; after creating a token, its secret, shown this once. */
export interface TokenFormState extends FormState {
  secret?: string;
  tokenName?: string;
}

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

/** The expiry date for a choice of days, or none. */
function expiresAt(choice: string): string | undefined {
  const days = Number(choice);
  if (!Number.isInteger(days) || days <= 0) return undefined;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export async function createTokenAction(
  previous: TokenFormState,
  form: FormData,
): Promise<TokenFormState> {
  const { actor } = await requireOrganisation(PATH);
  const holder = text(form, 'holder');
  const scopes = form
    .getAll('scopes')
    .filter(
      (s): s is TokenScope => typeof s === 'string' && TOKEN_SCOPES.includes(s as TokenScope),
    );
  const expiry = expiresAt(text(form, 'expires'));
  try {
    const created = await createToken(appDatabase(), actor, {
      organizationId: actor.orgId,
      name: text(form, 'name'),
      scopes,
      ...(holder && holder !== 'person' ? { agentId: holder } : {}),
      ...(expiry ? { expiresAt: expiry } : {}),
    });
    revalidatePath(PATH);
    return {
      ...succeeded(previous, 'Access token created.'),
      secret: created.secret,
      tokenName: created.token.name,
    };
  } catch (error) {
    return failed(error);
  }
}

export async function revokeTokenAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(PATH);
  try {
    await revokeToken(appDatabase(), actor, {
      organizationId: actor.orgId,
      tokenId: text(form, 'tokenId'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(PATH);
  return succeeded(previous, 'Revoked.');
}

export async function createAgentAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(PATH);
  const description = text(form, 'description').trim();
  try {
    await createAgent(appDatabase(), actor, {
      organizationId: actor.orgId,
      name: text(form, 'name'),
      roleCeiling: text(form, 'roleCeiling') || 'editor',
      ...(description ? { description } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(PATH);
  return succeeded(previous, 'AI agent added.');
}

export async function disableAgentAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(PATH);
  try {
    await disableAgent(appDatabase(), actor, {
      organizationId: actor.orgId,
      agentId: text(form, 'agentId'),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(PATH);
  return succeeded(previous, 'Turned off.');
}
