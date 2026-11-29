/**
 * The services the runner hands each step (StepServices). The real ones come from the steps module
 * (createStepServices, over core services, as the run's actor); the runner wraps whichever it is
 * given with the run's limits: AI calls, cost and app calls (Limits).
 */
import {
  DEFAULT_LIMITS,
  PlaybookError,
  type AutomationSpec,
  type StepServices,
} from '@playbook/contracts';
import { createFormulaEvaluator } from '../formulas/evaluate.js';

/** A run's limits, with the defaults where the spec sets none. */
export interface RunLimits {
  maxDurationSeconds: number;
  maxAiCalls: number;
  maxCostUsd: number;
  maxConnectorCalls: number;
}

export function limitsOf(spec: AutomationSpec): RunLimits {
  // A spec may lower a limit, never raise it past the default (Limits).
  const pick = (value: number | undefined, fallback: number) =>
    typeof value === 'number' && value > 0 ? Math.min(value, fallback) : fallback;
  return {
    maxDurationSeconds: pick(spec.limits?.maxDurationSeconds, DEFAULT_LIMITS.maxDurationSeconds),
    maxAiCalls: pick(spec.limits?.maxAiCalls, DEFAULT_LIMITS.maxAiCalls),
    maxCostUsd: pick(spec.limits?.maxCostUsd, DEFAULT_LIMITS.maxCostUsd),
    maxConnectorCalls: pick(spec.limits?.maxConnectorCalls, DEFAULT_LIMITS.maxConnectorCalls),
  };
}

/** What a run has used so far. Updated as steps call services. */
export interface RunUsage {
  aiCalls: number;
  connectorCalls: number;
  costUsd: number;
}

/** A limit of the run as a whole was reached: the run ends, whatever the step's error path says. */
export class RunLimitReached extends PlaybookError {
  readonly limit: keyof RunLimits;
  constructor(limit: keyof RunLimits, message: string) {
    super('LIMIT_REACHED', { message, details: { reason: 'run-limit', limit } });
    this.limit = limit;
  }
}

/** Whether an error is a run limit (the run ends) rather than a step's own failure. */
export function isRunLimit(error: unknown): error is RunLimitReached {
  return (
    error instanceof RunLimitReached ||
    (error instanceof PlaybookError &&
      error.code === 'LIMIT_REACHED' &&
      (error.details as { reason?: string } | undefined)?.reason === 'run-limit')
  );
}

/** Wraps step services so AI calls, cost and app calls stay within the run's limits. */
export function limitedServices(
  base: StepServices,
  limits: RunLimits,
  usage: RunUsage,
): StepServices {
  const beforeAiCall = () => {
    if (usage.aiCalls >= limits.maxAiCalls)
      throw new RunLimitReached(
        'maxAiCalls',
        `This run has made the ${limits.maxAiCalls} AI requests it may make, so it stopped.`,
      );
    if (usage.costUsd >= limits.maxCostUsd)
      throw new RunLimitReached(
        'maxCostUsd',
        `This run has spent the $${limits.maxCostUsd} it may spend, so it stopped.`,
      );
    usage.aiCalls += 1;
  };
  const beforeAppCall = () => {
    if (usage.connectorCalls >= limits.maxConnectorCalls)
      throw new RunLimitReached(
        'maxConnectorCalls',
        `This run has made the ${limits.maxConnectorCalls} app calls it may make, so it stopped.`,
      );
    usage.connectorCalls += 1;
  };
  return {
    evaluate: (expression, scope) => base.evaluate(expression, scope),
    readBinding: async (binding) => {
      if (binding.kind === 'connector-tool') beforeAppCall();
      return base.readBinding(binding);
    },
    callTool: async (connectionId, toolId, input) => {
      beforeAppCall();
      return base.callTool(connectionId, toolId, input);
    },
    generateStructured: async (request) => {
      beforeAiCall();
      return base.generateStructured(request);
    },
    saveReport: (report) => base.saveReport(report),
    notify: (recipients, message) => base.notify(recipients, message),
    sendEmail: (to, subject, body) => base.sendEmail(to, subject, body),
    entrySource: (entryId) => base.entrySource(entryId),
  };
}

function notInstalled(what: string): never {
  throw new PlaybookError('INTERNAL', {
    message: `${what} is not available to automations yet.`,
  });
}

/**
 * Step services with formulas only, for a runner given no others: everything else says it is not
 * available. The worker passes createStepServices.
 */
export function formulaOnlyServices(): StepServices {
  const evaluate = createFormulaEvaluator();
  return {
    evaluate,
    readBinding: async (binding) =>
      binding.kind === 'constant'
        ? { value: binding.value, sources: [] }
        : notInstalled('Reading data'),
    callTool: async () => notInstalled('Using a connected app'),
    generateStructured: async () => notInstalled('Asking the AI'),
    saveReport: async () => notInstalled('Saving a report'),
    notify: async () => notInstalled('Sending a message'),
    sendEmail: async () => notInstalled('Sending an email'),
    entrySource: () => null,
  };
}
