'use server';

/**
 * Server actions for the automation screens. Each resolves the actor through the identity
 * feature and calls one @playbook/core service, which authorises, validates, acts and audits. Runs are
 * queued here and taken to the end by the worker.
 */
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { PlaybookError, type AutomationSpec } from '@playbook/contracts';
import {
  activateAutomation,
  appDatabase,
  approveAutomation,
  cancelRun,
  clearAutomationGoal,
  createAutomation,
  decideApproval,
  ensureBrain,
  generateAutomation,
  pauseAutomation,
  pauseOrganisationAutomations,
  resumeOrganisationAutomations,
  retireAutomation,
  setAutomationGoal,
  startRun,
  testRunAutomation,
  updateAutomation,
  updateAutomationSpec,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { APPROVALS_PATH, AUTOMATIONS_PATH, PROGRESS_PATH, automationHref, runHref } from './links';
import type { LifecycleStep } from './labels';
import { runInputsFromForm } from './run-inputs';
import type { GenerationState } from './generation-state';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): FormState {
  const shape = toPlaybookErrorShape(error);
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
  throw new PlaybookError('VALIDATION_FAILED', {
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

/**
 * Saves an automation's name and description. The workflow is not changed, so its test run and
 * approval stand.
 */
export async function saveDetailsAction(_previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  try {
    const { actor } = await requireOrganisation(automationHref(automationId));
    const name = text(form, 'name').trim();
    if (!name)
      return {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some details need attention.',
          details: {
            issues: [{ field: '/name', code: 'required', message: 'Give the automation a name.' }],
          },
        },
      };
    await updateAutomation(appDatabase(), actor, {
      automationId,
      name,
      description: text(form, 'description'),
    });
  } catch (error) {
    return failed(error);
  }
  refresh(automationId);
  redirect(automationHref(automationId, '?renamed=1'));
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

const LIFECYCLE = {
  approve: approveAutomation,
  activate: activateAutomation,
  pause: pauseAutomation,
  retire: retireAutomation,
} as const;

/**
 * Approves, switches on, pauses or retires an automation, as the form's `step` says. The screen
 * then offers the next steps, so it comes back with a confirmation of what was done.
 */
export async function lifecycleAction(_previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  const step = text(form, 'step') as LifecycleStep;
  const service = LIFECYCLE[step];
  if (!service) return failed(new PlaybookError('VALIDATION_FAILED'));
  try {
    const { actor } = await requireOrganisation(automationHref(automationId));
    await service(appDatabase(), actor, { automationId });
  } catch (error) {
    return failed(error);
  }
  refresh(automationId);
  redirect(automationHref(automationId, `?done=${step}`));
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
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const decision = text(form, 'decision');
  const comment = text(form, 'comment').trim();
  try {
    const { actor } = await requireOrganisation(APPROVALS_PATH);
    if (decision !== 'approved' && decision !== 'rejected')
      throw new PlaybookError('VALIDATION_FAILED', {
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
  // The decided approval leaves the inbox, so the confirmation is shown on the inbox itself.
  redirect(`${APPROVALS_PATH}?decided=${decision}`);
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

/**
 * Proposes a draft automation (generateAutomation): from a recipe of an adapted playbook, built
 * from the company's data links, or from what the person describes, proposed by AI. The proposal
 * comes back with what it does and what it assumes, to be shown before the person opens the draft;
 * a draft is never run until it has been tested and approved by someone else.
 */
export async function generateAutomationAction(
  previous: GenerationState,
  form: FormData,
): Promise<GenerationState> {
  const from = text(form, 'from');
  const repositoryId = text(form, 'repositoryId');
  const recipeEntryId = text(form, 'recipeEntryId');
  const description = text(form, 'description').trim();
  try {
    const { actor } = await requireOrganisation(AUTOMATIONS_PATH);
    if (from === 'description' && !description)
      throw new PlaybookError('VALIDATION_FAILED', {
        field: '/description',
        details: {
          issues: [
            {
              field: '/description',
              code: 'required',
              message: 'Say what the automation should do.',
            },
          ],
        },
      });
    const proposal = await generateAutomation(appDatabase(), actor, {
      from: from === 'recipe' ? 'recipe' : 'description',
      ...(repositoryId ? { forkRepositoryId: repositoryId } : {}),
      ...(from === 'recipe' && recipeEntryId ? { recipeEntryId } : {}),
      ...(description ? { description } : {}),
    });
    refresh(proposal.automation.id);
    return {
      version: (previous.version ?? 0) + 1,
      proposal: {
        automationId: proposal.automation.id,
        name: proposal.automation.name,
        explanation: proposal.explanation,
        assumptions: proposal.assumptions,
        aiUsed: proposal.aiUsed,
      },
    };
  } catch (error) {
    return failed(error);
  }
}

/**
 * Sets the goal for one number an automation works out. The workflow is not changed, so its state,
 * test run and approval stand.
 */
export async function setGoalAction(_previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  try {
    const { actor } = await requireOrganisation(automationHref(automationId));
    const raw = text(form, 'target').trim().replace(/,/g, '');
    const target = raw === '' ? Number.NaN : Number(raw);
    if (!Number.isFinite(target))
      return {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some details need attention.',
          details: {
            issues: [
              { field: '/target', code: 'invalid', message: 'Give the target as a number.' },
            ],
          },
        },
      };
    const dueOn = text(form, 'dueOn');
    await setAutomationGoal(appDatabase(), actor, {
      automationId,
      stepId: text(form, 'stepId'),
      direction: text(form, 'direction') === 'lower' ? 'lower' : 'higher',
      target,
      ...(dueOn ? { dueOn } : {}),
    });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(PROGRESS_PATH);
  refresh(automationId);
  redirect(automationHref(automationId, '?goal=saved#progress'));
}

/** Removes an automation's goal. */
export async function clearGoalAction(_previous: FormState, form: FormData): Promise<FormState> {
  const automationId = text(form, 'automationId');
  try {
    const { actor } = await requireOrganisation(automationHref(automationId));
    await clearAutomationGoal(appDatabase(), actor, { automationId });
  } catch (error) {
    return failed(error);
  }
  revalidatePath(PROGRESS_PATH);
  refresh(automationId);
  redirect(automationHref(automationId, '?goal=removed#progress'));
}
