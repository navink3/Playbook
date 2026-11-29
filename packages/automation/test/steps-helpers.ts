/**
 * Helpers for the step tests: a StepContext for a step, simple StepServices that record what they
 * are asked to do (for the executor tests that need no database), and a small sequential runner
 * that follows each step's next and onError the way the automation spec describes, so tests can
 * show where a run goes after a step. The real runner is in packages/automation/src/runner.
 */
import {
  PlaybookError,
  type Binding,
  type Recipients,
  type RunMode,
  type Step,
  type StepContext,
  type StepResult,
  type StepServices,
} from '@playbook/contracts';
import { builtInStepExecutor, createFormulaEvaluator } from '../src/index.js';

export interface Recorded {
  reads: Binding[];
  tools: { connectionId: string; toolId: string; input: Record<string, unknown> }[];
  ai: Parameters<StepServices['generateStructured']>[0][];
  reports: Parameters<StepServices['saveReport']>[0][];
  notifications: { recipients: unknown; message: string }[];
  emails: { to: Recipients & { addresses: string[] }; subject: string; body: string }[];
}

/**
 * StepServices that do nothing but record each call; reads return a constant's value, with no
 * sources.
 */
export function recordingServices(overrides: Partial<StepServices> = {}): StepServices & {
  recorded: Recorded;
  sideEffects(): number;
} {
  const recorded: Recorded = {
    reads: [],
    tools: [],
    ai: [],
    reports: [],
    notifications: [],
    emails: [],
  };
  const evaluate = createFormulaEvaluator();
  const services: StepServices = {
    evaluate: (expression, scope) => evaluate(expression, scope),
    async readBinding(binding) {
      recorded.reads.push(binding);
      if (binding.kind === 'constant') return { value: binding.value, sources: [] };
      throw new PlaybookError('NOT_FOUND');
    },
    async callTool(connectionId, toolId, input) {
      recorded.tools.push({ connectionId, toolId, input });
      return { output: { id: 'record-1' }, sources: [] };
    },
    async generateStructured(request) {
      recorded.ai.push(request);
      return { output: { summary: 'Margins are healthy.' }, aiCallId: 'ai-call-1', sources: [] };
    },
    async saveReport(report) {
      recorded.reports.push(report);
      return { reportId: 'report-1' };
    },
    async notify(recipients, message) {
      recorded.notifications.push({ recipients, message });
    },
    async sendEmail(to, subject, body) {
      recorded.emails.push({ to, subject, body });
    },
    entrySource: () => null,
    ...overrides,
  };
  return Object.assign(services, {
    recorded,
    sideEffects: () =>
      recorded.reports.length + recorded.notifications.length + recorded.emails.length,
  });
}

export interface ContextOptions {
  mode?: RunMode;
  inputs?: Record<string, unknown>;
  steps?: Record<string, { output: unknown }>;
  item?: unknown;
  runId?: string;
  signal?: AbortSignal;
}

/** The StepContext the runner would give a step. */
export function contextFor(
  step: Step,
  services: StepServices,
  o: ContextOptions = {},
): StepContext {
  return {
    orgId: '00000000-0000-4000-8000-000000000001',
    runId: o.runId ?? '00000000-0000-4000-8000-000000000002',
    automationId: '00000000-0000-4000-8000-000000000003',
    stepId: step.id,
    attempt: 1,
    mode: o.mode ?? 'live',
    actor: {
      kind: 'user',
      id: '00000000-0000-4000-8000-000000000004',
      orgId: '00000000-0000-4000-8000-000000000001',
    },
    scope: {
      inputs: o.inputs ?? {},
      steps: o.steps ?? {},
      ...(o.item !== undefined ? { item: o.item } : {}),
    },
    services,
    signal: o.signal ?? new AbortController().signal,
  };
}

/** Runs one step with its built-in executor. */
export async function runStep(
  step: Step,
  services: StepServices,
  o: ContextOptions = {},
): Promise<StepResult> {
  const executor = builtInStepExecutor(step.kind);
  if (!executor) throw new Error(`No built-in executor for ${step.kind}`);
  return executor.execute(step as never, contextFor(step, services, o));
}

export interface SequenceStep {
  stepId: string;
  result: StepResult;
}

/**
 * Runs top-level steps in order, as the automation spec describes: a succeeded step's `next` (or
 * the step's own `next`) jumps forward; a failed step follows onError.then (`fail` by default,
 * `continue`, or `{ goto }`). Approvals and for-each are not run here.
 */
export async function runSequence(
  steps: Step[],
  services: StepServices,
  o: Omit<ContextOptions, 'steps'> = {},
): Promise<{ ran: SequenceStep[]; status: 'succeeded' | 'failed' }> {
  const outputs: Record<string, { output: unknown }> = {};
  const ran: SequenceStep[] = [];
  let index = 0;
  const goTo = (target: string | undefined) => {
    if (target === undefined) return index + 1;
    if (target === 'end') return steps.length;
    const found = steps.findIndex((s) => s.id === target);
    if (found <= index) throw new Error(`Jump to ${target} does not go forward`);
    return found;
  };
  while (index < steps.length) {
    const step = steps[index]!;
    const result = await runStep(step, services, { ...o, steps: outputs });
    ran.push({ stepId: step.id, result });
    if (result.status === 'failed') {
      const then = step.onError?.then ?? 'fail';
      if (then === 'fail') return { ran, status: 'failed' };
      index = then === 'continue' ? index + 1 : goTo(then.goto);
      continue;
    }
    if (result.status === 'succeeded' || result.status === 'simulated')
      outputs[step.id] = { output: result.output };
    index = goTo(result.status === 'succeeded' ? (result.next ?? step.next) : step.next);
  }
  return { ran, status: 'succeeded' };
}

/** A step of a kind, with its config, typed loosely for tests. */
export function step(
  id: string,
  kind: Step['kind'],
  config: Record<string, unknown>,
  extra: Partial<Pick<Step, 'next' | 'onError' | 'label'>> = {},
): Step {
  return { id, kind, label: extra.label ?? `Step ${id}`, config, ...extra } as Step;
}
