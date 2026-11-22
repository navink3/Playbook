/**
 * The built-in step executors, by kind (C5 StepExecutor). The runner (WP-29) registers these and
 * looks a step's executor up by its kind. Approval steps are not here: pausing a run until people
 * decide is control flow, which the runner does itself with core/runs.
 */
import type { StepExecutor, StepKind } from '@hub/contracts';
import { aiTaskStep } from './ai-task.js';
import { connectorToolStep } from './connector-tool.js';
import { branchStep, calculateStep, forEachStep, readDataStep, ruleStep } from './data-steps.js';
import { emailStep, notifyStep, reportStep } from './output-steps.js';

/** Step kinds the runner carries out itself rather than through an executor. */
export const RUNNER_STEP_KINDS = ['approval'] as const satisfies readonly StepKind[];

type ExecutorKind = Exclude<StepKind, (typeof RUNNER_STEP_KINDS)[number]>;

/** Every built-in executor, by the step kind it runs. */
export const BUILT_IN_STEP_EXECUTORS: { readonly [K in ExecutorKind]: StepExecutor<K> } =
  Object.freeze({
    'read-data': readDataStep,
    calculate: calculateStep,
    rule: ruleStep,
    branch: branchStep,
    'ai-task': aiTaskStep,
    report: reportStep,
    notify: notifyStep,
    email: emailStep,
    'connector-tool': connectorToolStep,
    'for-each': forEachStep,
  });

/** The built-in executors as a list, for registering with the runner. */
export function builtInStepExecutors(): StepExecutor[] {
  return Object.values(BUILT_IN_STEP_EXECUTORS) as StepExecutor[];
}

/** The built-in executor for a step kind; undefined for kinds the runner carries out itself. */
export function builtInStepExecutor<K extends StepKind>(kind: K): StepExecutor<K> | undefined {
  return (BUILT_IN_STEP_EXECUTORS as Partial<Record<StepKind, StepExecutor>>)[kind] as
    StepExecutor<K> | undefined;
}
