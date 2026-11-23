/**
 * The built-in steps the worker runs automations with (WP-30, packages/automation/src/steps):
 * one StepExecutor per kind, and createStepServices over core services. Approval steps need no
 * executor: the runner pauses the run itself.
 */
import {
  builtInStepExecutors,
  createStepServices,
  type AnyStepExecutor,
  type CreateStepServices,
} from '@hub/automation';

/** The step executors, one per kind. */
export function stepExecutors(): AnyStepExecutor[] {
  return [...builtInStepExecutors()] as AnyStepExecutor[];
}

/** The step services for a run, as its actor. */
export function stepServices(): CreateStepServices {
  return (db, actor, run) => createStepServices(db, actor, run);
}
