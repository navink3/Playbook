/**
 * The automation runner (WP-29). advance() takes a run as far as it can go: to its end, to an
 * approval it must wait for, or to a retry it must wait for. Everything is recorded through core
 * services (core/runs) as the run's actor, step by step, so a run that stops halfway (a worker
 * crash) is picked up again from its records and repeats no settled step.
 *
 * Control flow (C5): steps run in order; `next`, a choose-a-path step's case and an error path's
 * `goto` jump forward, and the steps jumped over are recorded as skipped; a for-each repeats its
 * steps for each item, up to its maximum; an approval pauses the run until it is decided, and a
 * rejection (or expiry) fails the step, which ends the run unless the step's error path says
 * otherwise. Failures are retried as the step's `onError.retry` says, with backoff. Limits per run
 * (time, AI calls, cost, app calls) end the run.
 *
 * Steps run through a registry of C5 StepExecutors by kind (WP-30 builds the real ones). Before
 * every step the run is checked again: the version must still be approved and active, nothing
 * paused, the run not cancelled, and its actor still allowed to run it.
 */
import {
  HubError,
  STEP_KIND_LABELS,
  type Actor,
  type AutomationSpec,
  type RunMode,
  type SourceRef,
  type Step,
  type StepContext,
  type StepExecutor,
  type RunRecord,
  type StepResult,
  type StepRunRecord,
  type StepServices,
  type Value,
} from '@hub/contracts';
import {
  checkApproval,
  finishRun,
  openRun,
  recordStep,
  requestApproval,
  runJobContext,
  startStep,
  stopRunForLostActor,
  type RecordStepInput,
  type RunForExecution,
  type RunJob,
  type RunView,
} from '@hub/core';
import type { Database } from '@hub/db';
import { analyseFormula } from '../formulas/analyse.js';
import { expressionsOf, isExpression } from '../validate/rules.js';
import { indexSteps, type StepInfo } from '../validate/steps.js';
import {
  createStepRegistry,
  isStepRegistry,
  type AnyStepExecutor,
  type StepExecutorRegistry,
} from './registry.js';
import {
  formulaOnlyServices,
  isRunLimit,
  limitedServices,
  limitsOf,
  RunLimitReached,
  type RunLimits,
  type RunUsage,
} from './services.js';

/** The run a step services factory is made for. */
export interface RunContext {
  id: string;
  orgId: string;
  automationId: string;
  mode: RunMode;
  spec: AutomationSpec;
  /** The playbook versions the automation was built from, for reading entries and settings. */
  basedOn?: RunRecord['basedOn'];
  trigger?: RunRecord['trigger'];
}

/** Makes the C5 StepServices for a run, as its actor (WP-30 createStepServices). */
export type CreateStepServices = (
  db: Database,
  actor: Actor,
  run: RunContext,
) => StepServices | Promise<StepServices>;

export interface RunnerOptions {
  /** The step executors, by kind. */
  executors?: StepExecutorRegistry | readonly AnyStepExecutor[];
  /** Step services for a run. Defaults to formulas only. */
  createServices?: CreateStepServices;
  /** Longest wait before a retry, in seconds. Default one hour. */
  maxBackoffSeconds?: number;
  /**
   * A retry due within this many seconds waits in the worker; a later one is left to its timer
   * job, freeing the worker. Default 5.
   */
  inlineRetrySeconds?: number;
}

/** Where advance() left a run. */
export type AdvanceOutcome =
  'succeeded' | 'failed' | 'cancelled' | 'waiting-for-approval' | 'waiting-to-retry' | 'not-found';

export interface AdvanceResult {
  outcome: AdvanceOutcome;
  runId: string;
  run?: RunView;
}

export interface Runner {
  /** Takes a run as far as it can go now, recording every step. Safe to call again at any time. */
  advance(db: Database, job: RunJob): Promise<AdvanceResult>;
  readonly executors: StepExecutorRegistry;
}

/** Errors from transient trouble, worth trying again when the step allows retries. */
const TRANSIENT_CODES = new Set(['CONNECTION_FAILED', 'RATE_LIMITED']);
/** Refusals of a runner service that mean the run's actor may no longer run it. */
const LOST_ACTOR_CODES = new Set(['NOT_FOUND', 'FORBIDDEN', 'AGENT_NOT_ALLOWED']);
const DEFAULT_BACKOFF_SECONDS = 10;

class LostActor extends Error {
  constructor(readonly code: string) {
    super('The run can no longer act as its person.');
  }
}

/**
 * Step kinds that act outside the run's own records: they tell people or change a connected app.
 * Carrying one out twice could send the email, the notice or the app action twice.
 */
const OUTSIDE_STEP_KINDS: ReadonlySet<Step['kind']> = new Set([
  'email',
  'notify',
  'connector-tool',
]);

/** What the run record says for a step of that kind that was under way when its worker stopped. */
export const STEP_INTERRUPTED_MESSAGE =
  'This step was under way when the Hub’s worker stopped, so the Hub cannot tell whether it was carried out. It was not repeated, and the run stopped here. Check what happened, then run the automation again if it is still needed.';

/**
 * A live step that acts outside the Hub was found still "running" from an earlier worker (review
 * after Wave 9, finding 5). Nobody can tell whether it happened, so it is not repeated and the
 * run ends here whatever the step's error path says: that path is for a step known to have
 * failed. The people told of failed runs are told, with this reason.
 */
class StepInterrupted extends Error {
  constructor(readonly stepId: string) {
    super(STEP_INTERRUPTED_MESSAGE);
  }
}

function isInterruption(error: { message?: string } | undefined | null): boolean {
  return error?.message === STEP_INTERRUPTED_MESSAGE;
}

/** The run ended (cancelled) while the runner was working on it. */
class RunEnded extends Error {
  constructor() {
    super('The run has already ended.');
  }
}

type Outcome =
  | { kind: 'done' }
  | { kind: 'waiting' }
  | { kind: 'retrying' }
  | { kind: 'stopped'; run: RunView }
  | { kind: 'failed'; error: { code: string; message: string; stepId: string } };

type Flow = Outcome | { kind: 'next'; index: number };

interface Level {
  itemIndex?: number;
  item?: unknown;
  /** scope.steps: earlier steps' outputs (outer ones too, inside a for-each). */
  outputs: Record<string, { output: unknown }>;
  /** This level's own outputs, by step id: a for-each item's result. */
  own: Record<string, unknown>;
}

const seconds = (n: number) => `${n} ${n === 1 ? 'second' : 'seconds'}`;

const keyOf = (stepId: string, itemIndex?: number) => `${stepId}#${itemIndex ?? ''}`;

function errorOf(error: unknown): { code: string; message: string } {
  if (error instanceof HubError) return { code: error.code, message: error.message };
  return { code: 'INTERNAL', message: 'Something went wrong in this step.' };
}

/** Where a jump lands in a list of steps: its index, or the end. */
function targetIndex(steps: readonly Step[], target: string | undefined, from: number): number {
  if (target === undefined) return from + 1;
  if (target === 'end') return steps.length;
  const index = steps.findIndex((s) => s.id === target);
  return index > from ? index : steps.length;
}

class Execution {
  private readonly records = new Map<string, StepRunRecord>();
  private readonly inputValues = new Map<string, unknown>();
  private readonly index: Map<string, StepInfo>;
  private readonly numbers: Map<string, string>;
  private readonly limits: RunLimits;
  private readonly usage: RunUsage;
  private usedMs = 0;
  private readonly services: StepServices;
  private current: string | undefined;

  constructor(
    private readonly db: Database,
    private readonly actor: Actor,
    private run: RunForExecution,
    private readonly registry: StepExecutorRegistry,
    base: StepServices,
    private readonly maxBackoffSeconds: number,
    private readonly inlineRetrySeconds: number,
  ) {
    const infos = indexSteps(run.spec.steps);
    this.index = new Map(infos.map((info) => [info.step.id, info]));
    this.numbers = new Map(infos.map((info) => [info.step.id, info.number]));
    this.limits = limitsOf(run.spec);
    this.usage = { aiCalls: 0, connectorCalls: 0, costUsd: run.costUsd };
    this.load(run.steps);
    this.services = limitedServices(base, this.limits, this.usage);
  }

  private get mode(): RunMode {
    return this.run.mode;
  }

  /** Takes in step records: the latest attempt of each step (at each item), and what was used. */
  private load(records: readonly StepRunRecord[]): void {
    this.records.clear();
    this.usage.aiCalls = 0;
    this.usage.connectorCalls = 0;
    this.usedMs = 0;
    for (const record of records) {
      const key = keyOf(record.stepId, record.itemIndex);
      const latest = this.records.get(key);
      if (!latest || latest.attempt <= record.attempt) this.records.set(key, record);
      const step = this.index.get(record.stepId)?.step;
      if (record.aiCallId) this.usage.aiCalls += 1;
      const ran = !['pending', 'skipped', 'waiting-for-approval'].includes(record.status);
      if (
        ran &&
        step &&
        (step.kind === 'connector-tool' ||
          (step.kind === 'read-data' && step.config.source.kind === 'connector-tool'))
      )
        this.usage.connectorCalls += 1;
      if (ran && step?.kind !== 'approval' && record.startedAt && record.endedAt)
        this.usedMs += Math.max(0, Date.parse(record.endedAt) - Date.parse(record.startedAt));
      if (step && step.kind !== 'for-each' && record.inputs)
        for (const [key, value] of Object.entries(record.inputs))
          if (!this.inputValues.has(key)) this.inputValues.set(key, value);
    }
  }

  private latest(stepId: string, itemIndex?: number): StepRunRecord | undefined {
    return this.records.get(keyOf(stepId, itemIndex));
  }

  private remember(record: StepRunRecord): void {
    this.records.set(keyOf(record.stepId, record.itemIndex), record);
  }

  /** Calls a runner service; a refusal of the run's actor becomes LostActor. */
  private async core<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof HubError && LOST_ACTOR_CODES.has(error.code))
        throw new LostActor(error.code);
      if (error instanceof HubError && error.code === 'CONFLICT_STALE') throw new RunEnded();
      throw error;
    }
  }

  private name(step: Step): string {
    return `step ${this.numbers.get(step.id) ?? '?'} ("${step.label}")`;
  }

  // ---------------------------------------------------------------- the run

  async go(): Promise<AdvanceResult> {
    let outcome: Outcome;
    try {
      outcome = await this.runLevel(this.run.spec.steps, { outputs: {}, own: {} });
    } catch (error) {
      if (error instanceof RunEnded) {
        const stopped = await this.reload();
        outcome = stopped ?? { kind: 'retrying' };
      } else if (isRunLimit(error)) {
        outcome = {
          kind: 'failed',
          error: { code: 'LIMIT_REACHED', message: error.message, stepId: this.current ?? '' },
        };
      } else if (error instanceof StepInterrupted) {
        outcome = {
          kind: 'failed',
          error: { code: 'INTERNAL', message: error.message, stepId: error.stepId },
        };
      } else throw error;
    }
    const runId = this.run.id;
    switch (outcome.kind) {
      case 'done': {
        const run = await this.core(() =>
          finishRun(this.db, this.actor, this.mode, { runId, status: 'succeeded' }),
        );
        return { outcome: 'succeeded', runId, run };
      }
      case 'failed': {
        const run = await this.core(() =>
          finishRun(this.db, this.actor, this.mode, {
            runId,
            status: 'failed',
            error: outcome.error,
          }),
        );
        return { outcome: 'failed', runId, run };
      }
      case 'waiting':
        return { outcome: 'waiting-for-approval', runId };
      case 'retrying':
        return { outcome: 'waiting-to-retry', runId };
      case 'stopped':
        return {
          outcome: outcome.run.status === 'cancelled' ? 'cancelled' : 'failed',
          runId,
          run: outcome.run,
        };
    }
  }

  private async runLevel(steps: readonly Step[], level: Level): Promise<Outcome> {
    let i = 0;
    while (i < steps.length) {
      const step = steps[i]!;
      const record = this.latest(step.id, level.itemIndex);
      let flow: Flow;
      if (record?.status === 'skipped') {
        flow = { kind: 'next', index: i + 1 };
      } else if (record?.status === 'waiting-for-approval') {
        const state = await this.core(() =>
          checkApproval(this.db, this.actor, this.mode, {
            runId: this.run.id,
            stepId: step.id,
            ...(level.itemIndex !== undefined ? { itemIndex: level.itemIndex } : {}),
          }),
        );
        if (state.status === 'pending') return { kind: 'waiting' };
        const stopped = await this.reload();
        if (stopped) return stopped;
        continue;
      } else if (record?.status === 'succeeded' || record?.status === 'simulated') {
        this.keep(level, step, record.output);
        flow = await this.routeAfterSettled(steps, i, level, record, step.next);
      } else if (record?.status === 'failed') {
        flow = await this.afterFailure(steps, i, level, record);
      } else if (
        record?.status === 'pending' &&
        record.startedAt &&
        Date.parse(record.startedAt) > Date.now()
      ) {
        return { kind: 'retrying' };
      } else {
        flow = await this.runStep(steps, i, level, record?.attempt ?? 1, record);
      }
      if (flow.kind !== 'next') return flow;
      i = flow.index;
    }
    return { kind: 'done' };
  }

  /** Reads the run again after something outside the runner changed it (an approval decided). */
  private async reload(): Promise<Outcome | null> {
    const opened = await this.core(() =>
      openRun(this.db, this.actor, this.mode, { runId: this.run.id }),
    );
    if (opened.stopped) return { kind: 'stopped', run: opened.stopped };
    this.run = opened.run;
    const used = { ...this.usage };
    this.load(opened.run.steps);
    this.usage.costUsd = Math.max(used.costUsd, opened.run.costUsd);
    return null;
  }

  private keep(level: Level, step: Step, output: unknown): void {
    level.outputs[step.id] = { output };
    level.own[step.id] = output;
  }

  /**
   * The next step after a settled one. Jumps the runner took are already recorded as skipped
   * steps. A step settled outside the runner (an approval decided, or expired) follows its own
   * `next` or error path, and the steps it jumps over are recorded as skipped now.
   */
  private async routeAfterSettled(
    steps: readonly Step[],
    i: number,
    level: Level,
    record: StepRunRecord,
    staticNext: string | undefined,
  ): Promise<Flow> {
    let j = i + 1;
    while (j < steps.length && this.latest(steps[j]!.id, level.itemIndex)?.status === 'skipped')
      j++;
    if (j === i + 1 && staticNext !== undefined) {
      const target = targetIndex(steps, staticNext, i);
      const between = steps.slice(j, target);
      if (
        between.length > 0 &&
        between.every((s) => this.latest(s.id, level.itemIndex) === undefined)
      ) {
        const status =
          record.status === 'simulated'
            ? 'simulated'
            : record.status === 'failed'
              ? 'failed'
              : 'succeeded';
        const skipped = this.skippedBetween(
          steps,
          i,
          target,
          this.jumpExplanation(steps, i, target),
        );
        await this.core(() =>
          recordStep(this.db, this.actor, this.mode, {
            ...this.stepKey(steps[i]!, level, record.attempt),
            status,
            skipped,
          }),
        );
        for (const s of skipped)
          this.remember({
            stepId: s.stepId,
            ...(level.itemIndex !== undefined ? { itemIndex: level.itemIndex } : {}),
            attempt: 1,
            status: 'skipped',
          });
        j = target;
      }
    }
    return { kind: 'next', index: j };
  }

  /** What follows a failure that will not be retried: the step's error path, or the end of the run. */
  private async afterFailure(
    steps: readonly Step[],
    i: number,
    level: Level,
    record: StepRunRecord,
  ): Promise<Flow> {
    const step = steps[i]!;
    // An interruption recorded by an earlier worker that stopped before it could end the run.
    if (isInterruption(record.error)) throw new StepInterrupted(step.id);
    const error = record.error ?? errorOf(null);
    const then = step.onError?.then ?? 'fail';
    if (then === 'fail') return { kind: 'failed', error: { ...error, stepId: step.id } };
    const next = then === 'continue' ? step.next : then.goto;
    return this.routeAfterSettled(steps, i, level, record, next);
  }

  private skippedBetween(
    steps: readonly Step[],
    from: number,
    to: number,
    why: string,
  ): { stepId: string; explanation: string }[] {
    return steps.slice(from + 1, to).map((s) => ({ stepId: s.id, explanation: why }));
  }

  private jumpExplanation(steps: readonly Step[], from: number, to: number): string {
    const step = steps[from]!;
    if (to >= steps.length) return `Not needed: the run ended after ${this.name(step)}.`;
    return `Not needed: after ${this.name(step)} the run went on to ${this.name(steps[to]!)}.`;
  }

  // ---------------------------------------------------------------- one step

  private async runStep(
    steps: readonly Step[],
    i: number,
    level: Level,
    attempt: number,
    record: StepRunRecord | undefined,
  ): Promise<Flow> {
    const step = steps[i]!;
    this.current = step.id;
    if (
      step.kind === 'for-each' &&
      record?.status === 'running' &&
      Array.isArray(record.inputs?.items)
    )
      return this.runItems(steps, i, level, attempt, record.inputs.items as unknown[]);

    // Still "running" from an earlier worker: it stopped part-way through this step. A step that
    // only reads or works something out is simply done again; one that acts outside the Hub is
    // not (review after Wave 9, finding 5). Test runs only simulate those, so they repeat too.
    if (record?.status === 'running' && this.mode === 'live' && OUTSIDE_STEP_KINDS.has(step.kind)) {
      const key = this.stepKey(step, level, attempt);
      const error = { code: 'INTERNAL', message: STEP_INTERRUPTED_MESSAGE };
      await this.core(() =>
        recordStep(this.db, this.actor, this.mode, { ...key, status: 'failed', error }),
      );
      this.remember(this.recordOf({ ...key, status: 'failed', error }));
      throw new StepInterrupted(step.id);
    }

    const started = await this.core(() =>
      startStep(this.db, this.actor, this.mode, {
        runId: this.run.id,
        stepId: step.id,
        ...(level.itemIndex !== undefined ? { itemIndex: level.itemIndex } : {}),
        attempt,
      }),
    );
    if (!started.ok) return { kind: 'stopped', run: started.stopped };

    let inputs: Record<string, unknown>;
    try {
      inputs = await this.inputsFor(step);
    } catch (error) {
      if (isRunLimit(error)) {
        await this.settle(
          steps,
          i,
          level,
          attempt,
          { status: 'failed', error: errorOf(error), retryable: false },
          {},
        );
        throw error;
      }
      return this.settle(
        steps,
        i,
        level,
        attempt,
        {
          status: 'failed',
          error: errorOf(error),
          retryable: TRANSIENT_CODES.has(errorOf(error).code),
        },
        {},
      );
    }
    const scope = {
      inputs,
      steps: { ...level.outputs },
      ...(level.itemIndex !== undefined ? { item: level.item } : {}),
    };

    if (step.kind === 'approval') return this.runApproval(steps, i, level, attempt, scope, inputs);

    let result: StepResult;
    try {
      result = await this.execute(step, attempt, scope);
    } catch (error) {
      if (!isRunLimit(error)) throw error;
      await this.settle(
        steps,
        i,
        level,
        attempt,
        { status: 'failed', error: errorOf(error), retryable: false },
        inputs,
      );
      throw error;
    }
    if (step.kind === 'for-each' && result.status === 'succeeded') {
      const items = result.output;
      if (!Array.isArray(items))
        return this.settle(
          steps,
          i,
          level,
          attempt,
          {
            status: 'failed',
            error: {
              code: 'VALIDATION_FAILED',
              message: 'The items to go through are not a list.',
            },
            retryable: false,
          },
          inputs,
        );
      const kept = items.slice(0, step.config.maxItems);
      const leftOut = items.length - kept.length;
      await this.core(() =>
        recordStep(this.db, this.actor, this.mode, {
          ...this.stepKey(step, level, attempt),
          status: 'running',
          inputs: { ...inputs, items: kept },
          decision: {
            matched: `${kept.length} ${kept.length === 1 ? 'item' : 'items'}`,
            explanation:
              leftOut > 0
                ? `There were ${items.length} items. The most this step goes through is ${step.config.maxItems}, so the last ${leftOut} were left out.`
                : `It goes through ${kept.length} ${kept.length === 1 ? 'item' : 'items'}.`,
          },
        }),
      );
      return this.runItems(steps, i, level, attempt, kept);
    }
    return this.settle(steps, i, level, attempt, result, inputs);
  }

  private stepKey(step: Step, level: Level, attempt: number) {
    return {
      runId: this.run.id,
      stepId: step.id,
      ...(level.itemIndex !== undefined ? { itemIndex: level.itemIndex } : {}),
      attempt,
    };
  }

  /** The values of the spec inputs a step refers to, resolved once per run. */
  private async inputsFor(step: Step): Promise<Record<string, unknown>> {
    const info = this.index.get(step.id);
    const declared = this.run.spec.inputs;
    const keys = new Set<string>();
    let all = false;
    for (const at of info ? expressionsOf(info) : []) {
      const analysis = analyseFormula(at.expression);
      if (!analysis.ok) continue;
      for (const reference of analysis.references) {
        if (reference.kind === 'input') keys.add(reference.key);
        if (reference.kind === 'all-inputs') all = true;
      }
    }
    const out: Record<string, unknown> = {};
    for (const input of declared) {
      if (!all && !keys.has(input.key)) continue;
      if (!this.inputValues.has(input.key)) {
        const binding = input.binding;
        const value =
          binding.kind === 'constant'
            ? binding.value
            : binding.kind === 'run-input'
              ? this.run.trigger.runInputs?.[input.key]
              : (await this.services.readBinding(binding)).value;
        this.inputValues.set(input.key, value);
      }
      out[input.key] = this.inputValues.get(input.key);
    }
    return out;
  }

  private async value(value: Value | undefined, scope: Record<string, unknown>): Promise<unknown> {
    return isExpression(value) ? this.services.evaluate(value.expr, scope) : value;
  }

  /** Runs one step through its executor, within its timeout and the run's time. */
  private async execute(
    step: Step,
    attempt: number,
    scope: StepContext['scope'],
  ): Promise<StepResult> {
    const executor = this.registry.get(step.kind);
    if (!executor)
      return {
        status: 'failed',
        error: {
          code: 'INTERNAL',
          message: `Steps of the kind "${STEP_KIND_LABELS[step.kind]}" cannot run yet.`,
        },
        retryable: false,
      };
    const remainingMs = this.limits.maxDurationSeconds * 1000 - this.usedMs;
    if (remainingMs <= 0)
      throw new RunLimitReached(
        'maxDurationSeconds',
        `This run has used the ${seconds(this.limits.maxDurationSeconds)} it may take, so it stopped.`,
      );
    const stepMs =
      step.timeoutSeconds !== undefined
        ? Math.min(step.timeoutSeconds * 1000, remainingMs)
        : remainingMs;
    const runOut = stepMs === remainingMs;
    const controller = new AbortController();
    const context: StepContext = {
      orgId: this.run.orgId,
      runId: this.run.id,
      automationId: this.run.automationId,
      stepId: step.id,
      attempt,
      mode: this.mode,
      actor: this.actor,
      scope,
      services: this.services,
      signal: controller.signal,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = Symbol('timed out');
    const timeout = new Promise<typeof timedOut>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(timedOut);
      }, stepMs);
    });
    const began = Date.now();
    try {
      const result = await Promise.race([
        (executor as StepExecutor).execute(step as never, context),
        timeout,
      ]);
      if (result === timedOut) {
        if (runOut)
          throw new RunLimitReached(
            'maxDurationSeconds',
            `This run has used the ${seconds(this.limits.maxDurationSeconds)} it may take, so it stopped.`,
          );
        return {
          status: 'failed',
          error: {
            code: 'LIMIT_REACHED',
            message: `This step took longer than its time limit (${seconds(step.timeoutSeconds ?? 0)}), so it was stopped.`,
          },
          retryable: true,
        };
      }
      return result;
    } catch (error) {
      if (isRunLimit(error)) throw error;
      const found = errorOf(error);
      return { status: 'failed', error: found, retryable: TRANSIENT_CODES.has(found.code) };
    } finally {
      clearTimeout(timer);
      this.usedMs += Date.now() - began;
    }
  }

  /** Records a step's result and works out what comes next. */
  private async settle(
    steps: readonly Step[],
    i: number,
    level: Level,
    attempt: number,
    result: StepResult,
    inputs: Record<string, unknown>,
  ): Promise<Flow> {
    const step = steps[i]!;
    const key = this.stepKey(step, level, attempt);
    const recordInputs = Object.keys(inputs).length > 0 ? { inputs } : {};
    if (result.status === 'waiting-for-approval')
      result = {
        status: 'failed',
        error: { code: 'INTERNAL', message: 'Only approval steps can wait for an approval.' },
        retryable: false,
      };

    if (result.status === 'succeeded' || result.status === 'simulated') {
      const next = result.status === 'succeeded' ? (result.next ?? step.next) : step.next;
      const target = targetIndex(steps, next, i);
      const skipped = this.skippedBetween(steps, i, target, this.jumpExplanation(steps, i, target));
      const fields: RecordStepInput = {
        ...key,
        status: result.status,
        output: result.output,
        ...recordInputs,
        ...(result.status === 'succeeded'
          ? {
              ...(result.decision ? { decision: result.decision } : {}),
              ...(result.sources ? { sources: result.sources as SourceRef[] } : {}),
              ...(result.aiCallId ? { aiCallId: result.aiCallId } : {}),
            }
          : { simulated: { description: result.description } }),
        ...(skipped.length > 0 ? { skipped } : {}),
      };
      const { costUsd } = await this.core(() => recordStep(this.db, this.actor, this.mode, fields));
      this.usage.costUsd = costUsd;
      this.remember(this.recordOf(fields));
      for (const s of skipped)
        this.remember({
          stepId: s.stepId,
          ...(level.itemIndex !== undefined ? { itemIndex: level.itemIndex } : {}),
          attempt: 1,
          status: 'skipped',
        });
      this.keep(level, step, result.output);
      return { kind: 'next', index: target };
    }

    // Failed.
    const maxAttempts = step.onError?.retry?.maxAttempts ?? 1;
    if (result.retryable && attempt < maxAttempts) {
      const base = step.onError?.retry?.backoffSeconds ?? DEFAULT_BACKOFF_SECONDS;
      const wait = Math.min(base * 2 ** (attempt - 1), this.maxBackoffSeconds);
      const at = new Date(Date.now() + wait * 1000).toISOString();
      await this.core(() =>
        recordStep(this.db, this.actor, this.mode, {
          ...key,
          status: 'failed',
          error: result.error,
          ...recordInputs,
          retry: { attempt: attempt + 1, at },
        }),
      );
      this.remember({ ...this.recordOf({ ...key, status: 'failed', error: result.error }) });
      this.remember({
        stepId: step.id,
        ...(level.itemIndex !== undefined ? { itemIndex: level.itemIndex } : {}),
        attempt: attempt + 1,
        status: 'pending',
        startedAt: at,
      });
      // A short wait is spent here; after a longer one the timer job wakes the run.
      if (wait > this.inlineRetrySeconds) return { kind: 'retrying' };
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      return this.runStep(steps, i, level, attempt + 1, undefined);
    }

    const then = step.onError?.then ?? 'fail';
    const target =
      then === 'fail' ? i + 1 : targetIndex(steps, then === 'continue' ? step.next : then.goto, i);
    const skipped =
      then === 'fail'
        ? []
        : this.skippedBetween(
            steps,
            i,
            target,
            `Not needed: ${this.name(step)} failed, and its error path went on from there.`,
          );
    await this.core(() =>
      recordStep(this.db, this.actor, this.mode, {
        ...key,
        status: 'failed',
        error: result.error,
        ...recordInputs,
        ...(skipped.length > 0 ? { skipped } : {}),
      }),
    );
    this.remember(this.recordOf({ ...key, status: 'failed', error: result.error }));
    for (const s of skipped)
      this.remember({
        stepId: s.stepId,
        ...(level.itemIndex !== undefined ? { itemIndex: level.itemIndex } : {}),
        attempt: 1,
        status: 'skipped',
      });
    if (then === 'fail') return { kind: 'failed', error: { ...result.error, stepId: step.id } };
    return { kind: 'next', index: target };
  }

  private recordOf(fields: RecordStepInput): StepRunRecord {
    return {
      stepId: fields.stepId,
      ...(fields.itemIndex !== undefined ? { itemIndex: fields.itemIndex } : {}),
      attempt: fields.attempt,
      status: fields.status,
      ...(fields.output !== undefined ? { output: fields.output } : {}),
      ...(fields.error ? { error: fields.error } : {}),
      ...(fields.inputs ? { inputs: fields.inputs } : {}),
    };
  }

  // ---------------------------------------------------------------- approvals

  private async runApproval(
    steps: readonly Step[],
    i: number,
    level: Level,
    attempt: number,
    scope: StepContext['scope'],
    inputs: Record<string, unknown>,
  ): Promise<Flow> {
    const step = steps[i]!;
    if (step.kind !== 'approval') throw new Error('Not an approval step.');
    if (this.mode === 'test')
      return this.settle(
        steps,
        i,
        level,
        attempt,
        {
          status: 'simulated',
          output: { decision: 'approved', simulated: true },
          description:
            'In a test run nobody is asked to approve: the run carried on as if this step had been approved.',
        },
        inputs,
      );
    const shown: Record<string, unknown> = {};
    try {
      for (const [key, value] of Object.entries(step.config.show ?? {}))
        shown[key] = await this.value(value, scope);
    } catch (error) {
      if (isRunLimit(error)) throw error;
      return this.settle(
        steps,
        i,
        level,
        attempt,
        { status: 'failed', error: errorOf(error), retryable: false },
        inputs,
      );
    }
    await this.core(() =>
      requestApproval(this.db, this.actor, this.mode, {
        ...this.stepKey(step, level, attempt),
        approvers: step.config.approvers,
        shown,
        ...(step.config.timeoutHours ? { timeoutHours: step.config.timeoutHours } : {}),
      }),
    );
    return { kind: 'waiting' };
  }

  // ---------------------------------------------------------------- for each

  private async runItems(
    steps: readonly Step[],
    i: number,
    level: Level,
    attempt: number,
    items: unknown[],
  ): Promise<Flow> {
    const step = steps[i]!;
    if (step.kind !== 'for-each') throw new Error('Not a for-each step.');
    const results: Record<string, unknown>[] = [];
    for (let index = 0; index < items.length; index++) {
      const inner: Level = {
        itemIndex: index,
        item: items[index],
        outputs: { ...level.outputs },
        own: {},
      };
      const outcome = await this.runLevel(step.config.steps, inner);
      this.current = step.id;
      if (outcome.kind === 'failed')
        return this.settle(
          steps,
          i,
          level,
          attempt,
          {
            status: 'failed',
            error: {
              code: outcome.error.code,
              message: `Item ${index + 1}: ${outcome.error.message}`,
            },
            retryable: false,
          },
          {},
        );
      if (outcome.kind !== 'done') return outcome;
      results.push(inner.own);
    }
    const record = this.latest(step.id, level.itemIndex);
    return this.settle(
      steps,
      i,
      level,
      attempt,
      {
        status: 'succeeded',
        output: results,
        ...(record?.decision ? { decision: record.decision } : {}),
      },
      {},
    );
  }
}

/** Creates a runner that runs steps with the given executors and step services. */
export function createRunner(options: RunnerOptions = {}): Runner {
  const registry = isStepRegistry(options.executors)
    ? options.executors
    : createStepRegistry(options.executors ?? []);
  const createServices: CreateStepServices =
    options.createServices ?? (() => formulaOnlyServices());
  const maxBackoffSeconds = options.maxBackoffSeconds ?? 3600;
  const inlineRetrySeconds = options.inlineRetrySeconds ?? 5;

  return {
    executors: registry,
    async advance(db, job) {
      const context = await runJobContext(db, job);
      if (!context) return { outcome: 'not-found', runId: job.runId };
      if (
        context.status === 'succeeded' ||
        context.status === 'failed' ||
        context.status === 'cancelled'
      )
        return { outcome: context.status, runId: job.runId };
      const { actor, mode } = context;
      try {
        const opened = await openRun(db, actor, mode, { runId: job.runId }).catch((error) => {
          if (error instanceof HubError && LOST_ACTOR_CODES.has(error.code))
            throw new LostActor(error.code);
          throw error;
        });
        if (opened.stopped)
          return {
            outcome: opened.stopped.status === 'cancelled' ? 'cancelled' : 'failed',
            runId: job.runId,
            run: opened.stopped,
          };
        const run = opened.run;
        const services = await createServices(db, actor, {
          id: run.id,
          orgId: run.orgId,
          automationId: run.automationId,
          mode: run.mode,
          spec: run.spec,
          basedOn: run.basedOn,
          trigger: run.trigger,
        });
        return await new Execution(
          db,
          actor,
          run,
          registry,
          services,
          maxBackoffSeconds,
          inlineRetrySeconds,
        ).go();
      } catch (error) {
        if (!(error instanceof LostActor)) throw error;
        await stopRunForLostActor(db, job, error.code);
        return { outcome: 'failed', runId: job.runId };
      }
    },
  };
}
