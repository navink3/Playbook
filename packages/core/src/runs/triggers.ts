/**
 * Runs started by a schedule or an event (triggers). Both run as the automation's activated_by
 * person, recorded on the run (note). If that person is no longer a member, or no longer allowed to
 * run it, nothing runs: the automation is paused and the audit log says why.
 *
 * Trigger events reach the worker through the job queue: every committed API event with
 * automationTrigger is queued (withAutomationTriggers wraps the notification delivery), and the
 * worker matches it against the organisation's active automations.
 */
import {
  EVENTS,
  PlaybookError,
  type Actor,
  type PlaybookEvent,
  type Trigger,
} from '@playbook/contracts';
import { withActor, type Database } from '@playbook/db';
import { recordAudit } from '../audit/index.js';
import type { EventDelivery } from '../service/index.js';
import { runnerIn } from './checks.js';
import { pauseAutomationAsRunner } from './platform.js';
import { JOB_QUEUES, removeSchedule, sendJob, type ScheduleJob } from './queue.js';
import type { RunView } from './rows.js';
import { activeAutomations, syncScheduleFor } from './services.js';
import { readApprovedSpec, readAutomation, type AutomationRow } from './spec.js';
import { startRun, type StartRunInput } from './start.js';

/** Refusals that mean the person a run acts as may no longer run the automation. */
const LOST_ACTOR_CODES = new Set(['NOT_FOUND', 'FORBIDDEN', 'AGENT_NOT_ALLOWED']);

/** The person an unattended run acts as: whoever activated the automation. */
function activatorOf(automation: AutomationRow): Actor | null {
  return automation.activatedBy
    ? { kind: 'user', id: automation.activatedBy, orgId: automation.orgId }
    : null;
}

/** Starts an unattended live run as the activator; pauses the automation when they cannot run it. */
async function startAsActivator(
  db: Database,
  automation: AutomationRow,
  trigger: NonNullable<StartRunInput['trigger']>,
): Promise<RunView | null> {
  const actor = activatorOf(automation);
  if (!actor) {
    await withActor(db, runnerIn(automation.orgId), (tx) =>
      pauseAutomationAsRunner(tx, automation.orgId, automation.id, 'no-activator', {
        trigger: trigger.kind,
      }),
    );
    return null;
  }
  try {
    return await startRun(db, actor, { automationId: automation.id, mode: 'live', trigger });
  } catch (error) {
    const code = error instanceof PlaybookError ? error.code : 'INTERNAL';
    if (LOST_ACTOR_CODES.has(code)) {
      await withActor(db, runnerIn(automation.orgId), (tx) =>
        pauseAutomationAsRunner(tx, automation.orgId, automation.id, 'actor-not-allowed', {
          actorId: actor.id,
          code,
          trigger: trigger.kind,
        }),
      );
      return null;
    }
    // Paused, not approved, over a limit, missing inputs: the refusal is already audited.
    if (error instanceof PlaybookError) return null;
    throw error;
  }
}

/** The automation and its approved trigger, read as the platform; null when it cannot run. */
async function approvedTrigger(
  db: Database,
  orgId: string,
  automationId: string,
): Promise<{ automation: AutomationRow; trigger: Trigger } | null> {
  return withActor(db, runnerIn(orgId), async (tx) => {
    const automation = await readAutomation(tx, automationId);
    if (!automation || automation.orgId !== orgId || automation.state !== 'active') return null;
    try {
      const { spec } = await readApprovedSpec(tx, automation);
      return { automation, trigger: spec.trigger };
    } catch {
      return null;
    }
  });
}

/**
 * A schedule fired for a period (scheduledFor: the time it was due). Starts one live run for that
 * period, however often it fires: a second firing for the same period returns the same run. When
 * the automation is no longer active, or its approved schedule is different, the schedule in the
 * job queue is corrected and nothing runs.
 */
export async function startScheduledRun(
  db: Database,
  job: ScheduleJob & { scheduledFor: string },
): Promise<RunView | null> {
  const found = await approvedTrigger(db, job.orgId, job.automationId);
  if (!found) {
    await removeSchedule(db, job.automationId);
    return null;
  }
  const { automation, trigger } = found;
  if (
    trigger.kind !== 'schedule' ||
    trigger.cron !== job.cron ||
    trigger.timezone !== job.timezone
  ) {
    await withActor(db, runnerIn(job.orgId), (tx) => syncScheduleFor(db, tx, automation));
    return null;
  }
  return startAsActivator(db, automation, {
    kind: 'schedule',
    scheduledFor: new Date(job.scheduledFor).toISOString(),
  });
}

function payloadText(event: PlaybookEvent, field: string): string | undefined {
  const value = event.payload[field];
  return typeof value === 'string' && value ? value : undefined;
}

/** Whether an event trigger's filter matches the event (payload fields, or the event's subject). */
function filterMatches(
  trigger: Extract<Trigger, { kind: 'event' }>,
  event: PlaybookEvent,
): boolean {
  const filter = trigger.filter ?? {};
  const fieldOf = (key: 'datasetId' | 'repositoryId' | 'entryId' | 'automationId', kind: string) =>
    payloadText(event, key) ?? (event.subject.kind === kind ? event.subject.id : undefined);
  if (filter.datasetId && fieldOf('datasetId', 'dataset') !== filter.datasetId) return false;
  if (filter.repositoryId && fieldOf('repositoryId', 'repository') !== filter.repositoryId)
    return false;
  if (filter.entryId && fieldOf('entryId', 'entry') !== filter.entryId) return false;
  if (filter.automationId && fieldOf('automationId', 'automation') !== filter.automationId)
    return false;
  return true;
}

/**
 * Starts a live run of every active automation in the event's organisation whose approved trigger
 * is this event (and whose filter matches). An automation finishing starts the ones that follow it,
 * one level deeper in the chain; startRun stops a chain past DEFAULT_LIMITS.maxTriggerChainDepth
 * and records where.
 */
export async function startTriggeredRuns(db: Database, event: PlaybookEvent): Promise<RunView[]> {
  if (!(event.name in EVENTS) || !EVENTS[event.name].automationTrigger) return [];
  const started: RunView[] = [];
  for (const automation of await activeAutomations(db, event.orgId)) {
    const found = await approvedTrigger(db, event.orgId, automation.id);
    if (!found) continue;
    const trigger = found.trigger;
    if (trigger.kind !== 'event' || trigger.event !== event.name) continue;
    if (!filterMatches(trigger, event)) continue;
    const runTrigger: NonNullable<StartRunInput['trigger']> = { kind: 'event', event: event.name };
    if (event.name === 'automation.run-succeeded') {
      const parentAutomationId = payloadText(event, 'automationId');
      // Safety rule 6: never itself, and only the automation it names.
      if (!trigger.filter?.automationId || parentAutomationId === automation.id) continue;
      const parentRunId = payloadText(event, 'runId');
      const parentDepth = event.payload.chainDepth;
      runTrigger.chainDepth = (typeof parentDepth === 'number' ? parentDepth : 1) + 1;
      if (parentRunId) runTrigger.parentRunId = parentRunId;
    }
    const run = await startAsActivator(db, found.automation, runTrigger);
    if (run) started.push(run);
  }
  return started;
}

/**
 * Wraps an event delivery so that every committed event that can start automations is also queued
 * for the worker. A failure to queue is audited and never undoes the action that caused it.
 */
export function withAutomationTriggers(deliver: EventDelivery): EventDelivery {
  return async (db, actor, events) => {
    await deliver(db, actor, events);
    for (const event of events) {
      if (!EVENTS[event.name]?.automationTrigger) continue;
      try {
        await sendJob(db, null, JOB_QUEUES.event, event);
      } catch (error) {
        try {
          await withActor(db, actor, (tx) =>
            recordAudit(tx, {
              actor,
              action: 'automation.trigger',
              resourceKind: event.subject.kind,
              resourceId: event.subject.id,
              result: 'failed',
              details: {
                event: event.name,
                code: error instanceof PlaybookError ? error.code : 'INTERNAL',
              },
            }),
          );
        } catch {
          // Nothing more can be recorded; the action itself is already saved.
        }
      }
    }
  };
}
