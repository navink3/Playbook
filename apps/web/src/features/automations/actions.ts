'use server';

/**
 * Server actions for the automation screens. Each resolves the actor through the identity
 * feature and calls one @hub/core service, which authorises, validates, acts and audits. Runs are
 * queued here and taken to the end by the worker.
 */
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { HubError, type AutomationSpec } from '@hub/contracts';
import {
  activateAutomation,
  appDatabase,
  approveAutomation,
  cancelRun,
  createAutomation,
  decideApproval,
  ensureBrain,
  pauseAutomation,
  pauseOrganisationAutomations,
  resumeOrganisationAutomations,
  retireAutomation,
  startRun,
  testRunAutomation,
  updateAutomationSpec,
} from '@hub/core';
import { toHubErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { APPROVALS_PATH, AUTOMATIONS_PATH, automationHref, runHref } from './links';
import { runInputsFromForm } from './run-inputs';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): FormState {
  const shape = toHubErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

function refresh(automationId?: string) {
  revalidatePath(AUTOMATIONS_PATH);
  if (automationId) revalidatePath(automationHref(automationId));
}

/** The workflow the step editor sent. */
function specFrom(form: FormData): AutomationSpec {
  try {
    const parsed: unknown = JSON.parse(text(form, 'spec'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed as AutomationSpec;
  } catch {
    // Reported below.
  }
  throw new HubError('VALIDATION_FAILED', {
    message: 'The workflow could not be read. Reload the page and try again.',
  });
}

/**
 * Saves the workflow from the step editor: a new draft automation, or a new version of an
 * existing one (which sends it back to draft if it had been tested or approved).
 */
export async function saveAutomationAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const automationId = text(form, 'automationId');
  let target: string;
  try {
    const { actor } = await requireOrganisation(
      automationId ? automationHref(automationId) : AUTOMATIONS_PATH,
    );
    const db = appDatabase();
    const spec = specFrom(form);
    if (automationId) {
      await updateAutomationSpec(db, actor, { automationId, spec });
      target = automationHref(automationId, '?saved=1');
    } else {
      const home = text(form, 'home');
      const repositoryId = home === 'brain' ? (await ensureBrain(db, actor)).id : home;
      const description = text(form, 'description').trim();
      const created = await createAutomation(db, actor, {
        repositoryId,
        name: text(form, 'name').trim(),
        ...(description ? { description } : {}),
        spec: { ...spec, ...(description ? { description } : {}) },
      });
      target = automationHref(created.id, '?created=1');
    }
  } catch (error) {
    return failed(error);
  }
  refresh(automationId || undefined);
  redirect(target);
}

/** Starts a test run of the workflow as it stands; every side effect is simulated. */
export async function testRunAction(_previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  let runId: string;
  try {
    const { actor } = await requireOrganisation(automationHref(automationId));
    const inputs = runInputsFromForm(form);
    const run = await testRunAutomation(appDatabase(), actor, {
      automationId,
      ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
    });
    runId = run.id;
  } catch (error) {
    return failed(error);
  }
  refresh(automationId);
  redirect(`${runHref(automationId, runId)}?started=1`);
}

/** Starts a live run of the approved version, by hand. */
export async function runNowAction(_previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  let runId: string;
  try {
    const { actor } = await requireOrganisation(automationHref(automationId));
    const inputs = runInputsFromForm(form);
    const run = await startRun(appDatabase(), actor, {
      automationId,
      mode: 'live',
      ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
    });
    runId = run.id;
  } catch (error) {
    return failed(error);
  }
  refresh(automationId);
  redirect(`${runHref(automationId, runId)}?started=1`);
}

type LifecycleStep = 'approve' | 'activate' | 'pause' | 'retire';

const LIFECYCLE = {
  approve: { service: approveAutomation, done: 'Approved. It can be switched on now.' },
  activate: { service: activateAutomation, done: 'Switched on. It now runs as approved.' },
  pause: { service: pauseAutomation, done: 'Paused. It does not run until it is switched on.' },
  retire: { service: retireAutomation, done: 'Retired. It never runs again.' },
} as const;

/** Approves, switches on, pauses or retires an automation, as the form's `step` says. */
export async function lifecycleAction(previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  const step = text(form, 'step') as LifecycleStep;
  const chosen = LIFECYCLE[step];
  if (!chosen) return failed(new HubError('VALIDATION_FAILED'));
  try {
    const { actor } = await requireOrganisation(automationHref(automationId));
    await chosen.service(appDatabase(), actor, { automationId });
  } catch (error) {
    return failed(error);
  }
  refresh(automationId);
  return { done: chosen.done, version: (previous.version ?? 0) + 1 };
}

/** Cancels a run that has not ended. */
export async function cancelRunAction(previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  const runId = text(form, 'runId');
  try {
    const { actor } = await requireOrganisation(runHref(automationId, runId));
    await cancelRun(appDatabase(), actor, { runId });
  } catch (error) {
    return failed(error);
  }
  refresh(automationId);
  revalidatePath(runHref(automationId, runId));
  return {
    done: 'Cancelled. It stops before its next step.',
    version: (previous.version ?? 0) + 1,
  };
}

/** Approves or rejects a run waiting at an approval step; the run carries on either way. */
export async function decideApprovalAction(
  previous: FormState,
  form: FormData,
): Promise<FormState> {
  const decision = text(form, 'decision');
  const comment = text(form, 'comment').trim();
  try {
    const { actor } = await requireOrganisation(APPROVALS_PATH);
    if (decision !== 'approved' && decision !== 'rejected')
      throw new HubError('VALIDATION_FAILED', {
        field: '/decision',
        details: {
          issues: [{ field: '/decision', code: 'required', message: 'Choose approve or reject.' }],
        },
      });
    await decideApproval(appDatabase(), actor, {
      approvalId: text(form, 'approvalId'),
      decision,
      ...(comment ? { comment } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(APPROVALS_PATH);
  refresh(text(form, 'automationId') || undefined);
  return {
    done:
      decision === 'approved'
        ? 'Approved. The run carries on.'
        : 'Rejected. The run does not take the steps this approval covers.',
    version: (previous.version ?? 0) + 1,
  };
}

/** Turns the organisation's pause switch on or off (owners and admins). */
export async function pauseSwitchAction(previous: FormState, form: FormData): Promise<FormState> {
  const on = text(form, 'paused') === 'on';
  try {
    const { actor } = await requireOrganisation(AUTOMATIONS_PATH);
    if (on) await pauseOrganisationAutomations(appDatabase(), actor, {});
    else await resumeOrganisationAutomations(appDatabase(), actor, {});
  } catch (error) {
    return failed(error);
  }
  refresh();
  return {
    done: on
      ? 'Every automation is paused. Runs under way stop before their next step.'
      : 'Automations run again. Paused ones stay paused.',
    version: (previous.version ?? 0) + 1,
  };
}
