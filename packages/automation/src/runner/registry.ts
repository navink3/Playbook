/**
 * The step executors a runner runs steps with, by kind (C5 StepExecutor). The built-in ones come
 * from WP-30 (packages/automation/src/steps) and are registered by the worker; tests register
 * their own. Approval steps are not run by an executor: the runner pauses the run itself.
 */
import { STEP_KINDS, type StepExecutor, type StepKind } from '@hub/contracts';

/** A step executor of any one kind (C5 StepExecutor<K> for some K). */
export type AnyStepExecutor = { [K in StepKind]: StepExecutor<K> }[StepKind];

export interface StepExecutorRegistry {
  /** The executor for a kind, if one is registered. */
  get<K extends StepKind>(kind: K): StepExecutor<K> | undefined;
  /** The kinds that have an executor. */
  kinds(): StepKind[];
}

/** A registry of one executor per kind. Two for the same kind, or an unknown kind, is an error. */
export function createStepRegistry(executors: readonly AnyStepExecutor[]): StepExecutorRegistry {
  const byKind = new Map<StepKind, AnyStepExecutor>();
  for (const executor of executors) {
    if (!STEP_KINDS.includes(executor.kind))
      throw new Error(`There is no step kind "${String(executor.kind)}".`);
    if (byKind.has(executor.kind))
      throw new Error(`Two step executors are registered for "${executor.kind}".`);
    byKind.set(executor.kind, executor);
  }
  return {
    get: <K extends StepKind>(kind: K) => byKind.get(kind) as StepExecutor<K> | undefined,
    kinds: () => [...byKind.keys()],
  };
}

/** Whether a value is a registry rather than a list of executors. */
export function isStepRegistry(value: unknown): value is StepExecutorRegistry {
  return (
    !!value &&
    typeof (value as StepExecutorRegistry).get === 'function' &&
    typeof (value as StepExecutorRegistry).kinds === 'function'
  );
}
