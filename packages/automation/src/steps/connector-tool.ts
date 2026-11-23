/**
 * App action: calls a tool on a connected app, through the connector runtime (C6 rule 6). The
 * runtime checks that the connection is the organisation's and connected, that the actor may see
 * it, that the tool is allowed for automations (TOOL_NOT_PERMITTED otherwise), and validates the
 * input before anything reaches the app, so invalid input is refused with every problem listed.
 *
 * In a test run the runtime calls read tools as usual, and does not call write or consequential
 * ones: it returns what the call would have sent, which this step reports as simulated.
 */
import type { SourceRef, StepExecutor } from '@hub/contracts';
import { extended } from './extended.js';
import { guarded } from './results.js';
import { resolveValues } from './values.js';

/** A test-mode call the runtime did not make (C6 SimulatedToolCall). */
interface SimulatedCall {
  simulated: true;
  toolId: string;
  risk: string;
  input: Record<string, unknown>;
}

function isSimulated(value: unknown): value is SimulatedCall {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { simulated?: unknown }).simulated === true
  );
}

function fieldsInWords(input: Record<string, unknown>): string {
  const keys = Object.keys(input);
  if (keys.length === 0) return 'no details';
  return keys.length <= 6
    ? keys.join(', ')
    : `${keys.slice(0, 6).join(', ')} and ${keys.length - 6} more`;
}

export const connectorToolStep: StepExecutor<'connector-tool'> = {
  kind: 'connector-tool',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const { connectionId, toolId } = step.config;
      const input = await resolveValues(step.config.input, ctx);
      const services = extended(ctx.services);
      let output: unknown;
      let sources: SourceRef[] = [];
      if (services)
        ({ output, sources } = await services.callToolWithSources(connectionId, toolId, input));
      else output = await ctx.services.callTool(connectionId, toolId, input);

      if (isSimulated(output))
        return {
          status: 'simulated',
          output,
          description: `Test run: would use the app action "${step.label}" (${toolId}, which ${
            output.risk === 'consequential'
              ? 'has consequences outside the Hub'
              : 'changes data in the app'
          }) with ${fieldsInWords(output.input)}. The app was not called.`,
        };
      return {
        status: 'succeeded',
        output,
        ...(sources.length > 0 ? { sources } : {}),
      };
    }),
};
