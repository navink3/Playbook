'use server';

/**
 * Server actions for the operator console. Each calls one core service with the person's actor;
 * the services decide who may (operators only, never AI agents) and record every change in the
 * audit log. Definitions written as structured text are read by core's parseDefinitionText.
 */
import { revalidatePath } from 'next/cache';
import {
  addUnit,
  appDatabase,
  parseDefinitionText,
  parseToolsText,
  publishConnectorDefinition,
  publishEntryType,
  setEntryTypeStatus,
  setLimits,
  setPublisherStatus,
  upsertIndustry,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { numberFrom } from './labels';
import { CONSOLE_PATH } from './server';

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
  revalidatePath(CONSOLE_PATH);
  return { done, version: (previous.version ?? 0) + 1 };
}

/** Verifies, features or suspends a publisher, or clears its status, with a reason. */
export async function setPublisherStatusAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation(CONSOLE_PATH);
  try {
    const reason = optional(form, 'reason');
    const publisher = await setPublisherStatus(appDatabase(), actor, {
      orgId: text(form, 'orgId'),
      status: text(form, 'status'),
      ...(reason ? { reason } : {}),
    });
    return succeeded(
      previous,
      publisher.status === 'suspended'
        ? `${publisher.organisation.name} is suspended. Its repositories are hidden outside it.`
        : `${publisher.organisation.name} saved.`,
    );
  } catch (error) {
    return failed(error);
  }
}

/** Publishes an entry type, or a new version of one, from its definition. */
export async function publishEntryTypeAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation(CONSOLE_PATH);
  try {
    const definition = parseDefinitionText(text(form, 'definition'));
    const type = await publishEntryType(appDatabase(), actor, definition);
    return succeeded(
      previous,
      `${type.label} version ${type.version} is published and can be used now.`,
    );
  } catch (error) {
    return failed(error);
  }
}

/** Retires or restores an entry type version. */
export async function setEntryTypeStatusAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation(CONSOLE_PATH);
  try {
    const type = await setEntryTypeStatus(appDatabase(), actor, {
      typeId: text(form, 'typeId'),
      version: Number(text(form, 'version')),
      status: text(form, 'status'),
    });
    return succeeded(
      previous,
      type.status === 'deprecated'
        ? `${type.label} version ${type.version} is retired.`
        : `${type.label} version ${type.version} is restored.`,
    );
  } catch (error) {
    return failed(error);
  }
}

/** Adds a unit to the units registry. */
export async function addUnitAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(CONSOLE_PATH);
  try {
    const symbol = optional(form, 'symbol');
    const unit = await addUnit(appDatabase(), actor, {
      code: text(form, 'code').trim(),
      dimension: text(form, 'dimension'),
      label: text(form, 'label').trim(),
      ...(symbol ? { symbol } : {}),
    });
    return succeeded(previous, `${unit.label} (${unit.code}) added.`);
  } catch (error) {
    return failed(error);
  }
}

/** Adds an industry to the list, or changes one. */
export async function saveIndustryAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(CONSOLE_PATH);
  try {
    const parent = optional(form, 'parent');
    const description = optional(form, 'description');
    const industry = await upsertIndustry(appDatabase(), actor, {
      code: text(form, 'code').trim(),
      label: text(form, 'label').trim(),
      ...(parent ? { parent } : {}),
      ...(description ? { description } : {}),
      status: text(form, 'status') || 'active',
    });
    return succeeded(previous, `${industry.label} saved.`);
  } catch (error) {
    return failed(error);
  }
}

/** Publishes an app's connector definition, or a new version of it. */
export async function publishConnectorAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation(CONSOLE_PATH);
  try {
    const definition = parseDefinitionText(text(form, 'definition'));
    // The app form sends its tools as structured text of their own, beside the rest.
    if (form.has('tools')) definition.tools = parseToolsText(text(form, 'tools'));
    const app = await publishConnectorDefinition(appDatabase(), actor, definition);
    return succeeded(previous, `${app.name} version ${app.version} is published.`);
  } catch (error) {
    return failed(error);
  }
}

/** Replaces an organisation's limits; a blank limit goes back to the platform default. */
export async function setLimitsAction(previous: FormState, form: FormData): Promise<FormState> {
  const { actor } = await requireOrganisation(CONSOLE_PATH);
  try {
    const ai = numberFrom(form.get('aiMonthlyLimitUsd'));
    const runs = numberFrom(form.get('automationRunsPerDay'));
    await setLimits(appDatabase(), actor, {
      orgId: text(form, 'orgId'),
      ...(ai !== undefined ? { aiMonthlyLimitUsd: ai } : {}),
      ...(runs !== undefined ? { automationRunsPerDay: runs } : {}),
    });
    return succeeded(previous, 'Limits saved. They apply from the next AI call or run.');
  } catch (error) {
    return failed(error);
  }
}
