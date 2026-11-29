/**
 * Starting a run (lifecycle rule 4, runAutomation and testRunAutomation). A live run executes the
 * approved version of an active automation; a test run executes the spec it is given. The run and
 * its job are committed together.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
  DEFAULT_LIMITS,
  PlaybookError,
  validationError,
  type Actor,
  type AutomationSpec,
  type RunMode,
  type RunTrigger,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Database, type Transaction } from '@playbook/db';
import { defineService, type Service, type ServiceOptions } from '../service/index.js';
import {
  checkDailyLimit,
  loadAutomationResource,
  organisationPaused,
  runAction,
  type AutomationResource,
} from './checks.js';
import { wakeRun } from './queue.js';
import { readStepRows, runViewOf, type RunView } from './rows.js';
import { isSpecShaped, readApprovedSpec, specHash } from './spec.js';

export interface StartRunInput {
  automationId: string;
  mode: RunMode;
  /** Values for the inputs bound to run-input (RunRequest.inputs). */
  inputs?: Record<string, unknown>;
  /**
   * How the run was started. Defaults to manual (live) or test. Schedule and event triggers are
   * given by the runner's own trigger handling.
   */
  trigger?: Omit<RunTrigger, 'runInputs'>;
  /** Test runs only: the spec to test and the version that holds it (a draft or saved version). */
  spec?: AutomationSpec;
  specCommitId?: string;
}

const UUID = { type: 'string', format: 'uuid' } as const;

const START_SCHEMA = {
  type: 'object',
  required: ['automationId', 'mode'],
  additionalProperties: false,
  properties: {
    automationId: UUID,
    mode: { enum: ['live', 'test'] },
    inputs: { type: 'object' },
    trigger: {
      type: 'object',
      required: ['kind'],
      additionalProperties: false,
      properties: {
        kind: { enum: ['manual', 'schedule', 'event', 'test'] },
        event: { type: 'string' },
        parentRunId: UUID,
        chainDepth: { type: 'integer', minimum: 1 },
        scheduledFor: { type: 'string', format: 'date-time' },
      },
    },
    spec: { type: 'object' },
    specCommitId: { type: 'string', minLength: 1, maxLength: 200 },
  },
} as const;

/** Holds the automation's run lock for the rest of the transaction. */
async function lockAutomation(tx: Transaction, automationId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hub.run:${automationId}`}))`);
}

function runTriggerOf(input: StartRunInput): RunTrigger {
  const trigger: RunTrigger = {
    ...(input.trigger ?? { kind: input.mode === 'test' ? 'test' : 'manual' }),
  };
  if (input.inputs && Object.keys(input.inputs).length > 0) trigger.runInputs = input.inputs;
  const issues: ValidationIssue[] = [];
  if (input.mode === 'test' && trigger.kind !== 'test')
    issues.push({
      field: '/trigger/kind',
      code: 'not-an-option',
      message: 'A test run is started as a test.',
    });
  if (input.mode === 'live' && trigger.kind === 'test')
    issues.push({
      field: '/trigger/kind',
      code: 'not-an-option',
      message: 'A live run cannot be started as a test.',
    });
  if (trigger.kind === 'schedule' && !trigger.scheduledFor)
    issues.push({
      field: '/trigger/scheduledFor',
      code: 'required',
      message: 'A scheduled run says which time it is for.',
    });
  if (trigger.kind === 'event' && !trigger.event)
    issues.push({
      field: '/trigger/event',
      code: 'required',
      message: 'An event run says which event started it.',
    });
  if (issues.length > 0) throw validationError(issues);
  return trigger;
}

/** VALIDATION_FAILED listing every required run-time input that has no value. */
function checkRunInputs(spec: AutomationSpec, given: Record<string, unknown> | undefined): void {
  const issues: ValidationIssue[] = spec.inputs
    .filter((i) => i.binding.kind === 'run-input' && i.required !== false)
    .filter((i) => given?.[i.key] === undefined || given[i.key] === null || given[i.key] === '')
    .map((i) => ({
      field: `/inputs/${i.key}`,
      code: 'required' as const,
      message: `"${i.label}" is needed to start this automation.`,
    }));
  if (issues.length > 0) throw validationError(issues);
}

async function insertRun(
  tx: Transaction,
  values: typeof schema.automationRuns.$inferInsert,
): Promise<typeof schema.automationRuns.$inferSelect> {
  const [row] = await tx.insert(schema.automationRuns).values(values).returning();
  return row!;
}

function defineStart(mode: RunMode, db: Database): Service<StartRunInput, RunView> {
  return defineService<StartRunInput, AutomationResource, RunView>({
    action: runAction(mode),
    resourceKind: 'automation',
    input: START_SCHEMA,
    load: (tx, input) => loadAutomationResource(tx, input.automationId),
    act: async ({ tx, actor, input, resource }) => {
      const automation = resource.row;
      const trigger = runTriggerOf(input);
      let spec: AutomationSpec;
      let commitId: string;
      let hash: string;
      if (mode === 'live') {
        if (automation.state === 'paused') throw new PlaybookError('AUTOMATION_PAUSED');
        if (automation.state !== 'active') throw new PlaybookError('AUTOMATION_NOT_APPROVED');
        if (await organisationPaused(tx, automation.orgId))
          throw new PlaybookError('AUTOMATION_PAUSED', {
            message: 'Automations are paused for your organisation.',
          });
        ({ spec, commitId, hash } = await readApprovedSpec(tx, automation));
      } else {
        if (automation.state === 'retired')
          throw new PlaybookError('AUTOMATION_NOT_APPROVED', {
            message: 'This automation has been retired.',
          });
        const issues: ValidationIssue[] = [];
        if (!isSpecShaped(input.spec))
          issues.push({
            field: '/spec',
            code: 'required',
            message: 'A test run needs the workflow to test.',
          });
        if (!input.specCommitId)
          issues.push({
            field: '/specCommitId',
            code: 'required',
            message: 'A test run says which version it tests.',
          });
        if (issues.length > 0) throw validationError(issues);
        spec = input.spec!;
        commitId = input.specCommitId!;
        hash = specHash(spec);
      }

      await lockAutomation(tx, automation.id);
      const r = schema.automationRuns;
      if (trigger.kind === 'schedule') {
        // A schedule fires once per period, however many times its job is delivered.
        const [existing] = await tx
          .select()
          .from(r)
          .where(
            and(
              eq(r.automationId, automation.id),
              sql`${r.trigger}->>'kind' = 'schedule'`,
              sql`${r.trigger}->>'scheduledFor' = ${trigger.scheduledFor!}`,
            ),
          )
          .limit(1);
        if (existing)
          return runViewOf(existing, automation.name, await readStepRows(tx, existing.id));
      }

      const base = {
        orgId: automation.orgId,
        automationId: automation.id,
        mode,
        specCommitId: commitId,
        specHash: hash,
        spec,
        basedOn: spec.basedOn ?? [],
        trigger,
        startedByKind: actor.kind,
        startedById: actor.id,
        onBehalfOf: actor.onBehalfOf ?? null,
      } satisfies typeof schema.automationRuns.$inferInsert;

      const depth = trigger.chainDepth ?? 1;
      if (depth > DEFAULT_LIMITS.maxTriggerChainDepth) {
        // Safety rule 6: the chain stops here, and this record says where.
        const stopped = await insertRun(tx, {
          ...base,
          status: 'cancelled',
          endedAt: new Date().toISOString(),
          error: {
            code: 'LIMIT_REACHED',
            message: `Not started: this would be automation number ${depth} in a chain of automations starting each other, and a chain stops after ${DEFAULT_LIMITS.maxTriggerChainDepth}.`,
          },
        });
        return runViewOf(stopped, automation.name, []);
      }

      checkRunInputs(spec, trigger.runInputs);
      await checkDailyLimit(tx, automation.orgId);
      const row = await insertRun(tx, { ...base, status: 'queued' });
      await wakeRun(db, tx, { orgId: row.orgId, runId: row.id });
      return runViewOf(row, automation.name, []);
    },
    auditDetails: (run) => ({
      runId: run.id,
      mode: run.mode,
      trigger: run.trigger.kind,
      status: run.status,
    }),
  });
}

const starters = new WeakMap<Database, Record<RunMode, Service<StartRunInput, RunView>>>();

/**
 * Starts a run. Live: the approved version of an active automation, as `automation.run-manual`
 * (AUTOMATION_PAUSED or AUTOMATION_NOT_APPROVED otherwise). Test: the spec given, as
 * `automation.test-run`. The run is queued for the worker.
 */
export function startRun(
  db: Database,
  actor: Actor,
  input: StartRunInput,
  options?: ServiceOptions,
): Promise<RunView> {
  let pair = starters.get(db);
  if (!pair) {
    pair = { live: defineStart('live', db), test: defineStart('test', db) };
    starters.set(db, pair);
  }
  const mode: RunMode = input?.mode === 'test' ? 'test' : 'live';
  return pair[mode](db, actor, input, options);
}
