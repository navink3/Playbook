/**
 * The built-in steps the worker runs automations with. WP-30 builds them
 * (packages/automation/src/steps: one StepExecutor per kind and createStepServices); they are
 * registered here at integration. Until then the runner has no executors, and a live run fails
 * at its first step saying that kind of step cannot run yet. Approval steps need no executor.
 */
import type { CreateStepServices } from '@hub/automation';
import type { StepExecutor } from '@hub/contracts';

/** The step executors, one per kind. */
export function stepExecutors(): StepExecutor[] {
  return [];
}

/** The step services factory, or undefined for formulas only. */
export function stepServices(): CreateStepServices | undefined {
  return undefined;
}
