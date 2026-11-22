/**
 * AI task: asks the AI for a typed result (C5 risk "read"). The request goes through the run's
 * StepServices, which reach AI only through the AI gateway (CLAUDE.md rule 6). The answer has
 * passed its schema before it comes back, and it is marked as written by AI: it carries
 * AI_GENERATED_KEY, and the step result names the AI call and the sources the AI relied on.
 *
 * With no AI connected the step fails with AI_NOT_CONNECTED, which cannot be helped by trying
 * again, so the run takes the step's error path (onError) at once.
 */
import type { StepExecutor } from '@hub/contracts';
import { guarded } from './results.js';
import { AI_GENERATED_KEY, resolveValues, type AiGeneratedMark } from './values.js';

export const aiTaskStep: StepExecutor<'ai-task'> = {
  kind: 'ai-task',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const inputs = await resolveValues(step.config.inputs, ctx);
      const result = await ctx.services.generateStructured({
        purpose: step.config.purpose,
        instructions: step.config.instructions,
        inputs,
        output: step.config.output,
        requireCitations: step.config.requireCitations ?? false,
        modelTier: step.config.modelTier ?? 'standard',
      });
      const mark: AiGeneratedMark = {
        aiCallId: result.aiCallId,
        purpose: step.config.purpose,
        stepId: step.id,
      };
      return {
        status: 'succeeded',
        output: { ...result.output, [AI_GENERATED_KEY]: mark },
        aiCallId: result.aiCallId,
        sources: result.sources,
      };
    }),
};
