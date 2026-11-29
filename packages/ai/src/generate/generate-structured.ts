/**
 * generateStructured: the one safe way to call a model.
 *
 * 1. Prepare, as a core service (action ai.use, audited): validate the input, authorise, build the
 *    context from the sources as the actor (one unreadable source: NOT_FOUND, nothing sent),
 *    refuse with AI_NOT_CONNECTED when there is no key, and with AI_LIMIT_REACHED when the
 *    organisation has spent its monthly limit. No model is called in any of these cases.
 *    Otherwise the call is logged as in-progress at its worst-case cost, under the organisation's
 *    spending lock, so calls started together cannot all pass the limit.
 * 2. Ask the provider, outside any database transaction. Validate the answer against the output
 *    schema; on failure ask once more with the problems; then AI_OUTPUT_INVALID. An answer that
 *    failed is never returned.
 * 3. Record the outcome on that ai_calls row (and, on failure, a failed audit row) in its own
 *    transaction.
 *
 * The result is a proposal for a person to review; nothing here writes content.
 */
import {
  PlaybookError,
  type Actor,
  type ErrorCode,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import {
  defineService,
  recordAudit,
  type AccessResource,
  type ServiceOptions,
} from '@playbook/core';
import { withActor, type Database } from '@playbook/db';
import {
  completeAiCall,
  recordAiCall,
  statusForError,
  type AiCallStatus,
} from '../call-log/call-log.js';
import { buildContext, type Context } from '../context/build-context.js';
import { renderCorrection, renderSystem, renderTask } from '../context/prompt.js';
import type { SourceReaders } from '../context/readers.js';
import type { TokenUsage } from '../models.js';
import { checkOutput, compileOutputSchema } from '../output/validate.js';
import { createProvider } from '../provider/create.js';
import type { AiProvider, Correction, ProviderRequest } from '../provider/types.js';
import { reserveSpending, worstCaseCostUsd } from '../spending/spending.js';
import { parseGenerateStructuredInput, type GenerateStructuredInput } from './input.js';

export interface GenerateStructuredOptions extends ServiceOptions {
  /** Defaults to createProvider(): Anthropic when ANTHROPIC_API_KEY is set, else not connected. */
  provider?: AiProvider;
  /** Defaults to the shared registry (sourceReaders). */
  readers?: SourceReaders;
  /** The moment used for the month-to-date spending check. */
  now?: Date;
  /** Limit for organisations without their own. Defaults to AI_DEFAULT_MONTHLY_LIMIT_USD. */
  defaultMonthlyLimitUsd?: number;
}

/** A source as the model saw it, so citations (source-1, ...) can be mapped back. */
export interface CitedSource {
  id: string;
  source: SourceRef;
  label: string;
}

export interface GenerateStructuredResult<T> {
  /** The answer, valid against the output schema. A proposal: a person reviews it. */
  output: T;
  /** The ai_calls row; record it as EntryProvenance.aiCallId when the proposal is accepted. */
  aiCallId: string;
  provider: string;
  model: string;
  usage: TokenUsage & { costUsd: number };
  /** 1, or 2 when the first answer failed its schema. */
  attempts: number;
  sources: CitedSource[];
}

interface Prepared {
  input: GenerateStructuredInput;
  context: Context;
  /** The in-progress ai_calls row holding this call's reservation. */
  aiCallId?: string;
}

const ATTEMPTS = 2;

/** Asks a model for an answer matching outputSchema, from sources the actor may read. */
export async function generateStructured<T = unknown>(
  db: Database,
  actor: Actor,
  rawInput: unknown,
  options: GenerateStructuredOptions = {},
): Promise<GenerateStructuredResult<T>> {
  const provider = options.provider ?? createProvider();
  // What the prepare step reached, so a refusal after the context was built is logged.
  let built: { input: GenerateStructuredInput; context: Context } | undefined;

  const prepare = defineService<GenerateStructuredInput, AccessResource, Prepared>({
    action: 'ai.use',
    input: parseGenerateStructuredInput,
    resourceKind: 'organization',
    load: async (_tx, _input, a) => ({ kind: 'organization', id: a.orgId, orgId: a.orgId }),
    act: async ({ tx, actor: acting, input }) => {
      const context = await buildContext(tx, acting, input.sources, {
        ...(options.readers ? { readers: options.readers } : {}),
      });
      built = { input, context };
      if (!provider.connected) throw new PlaybookError('AI_NOT_CONNECTED');
      await reserveSpending(tx, acting.orgId, {
        ...(options.now ? { now: options.now } : {}),
        ...(options.defaultMonthlyLimitUsd !== undefined
          ? { defaultLimitUsd: options.defaultMonthlyLimitUsd }
          : {}),
      });
      const promptCharacters =
        context.text.length + input.system.length + (input.task?.length ?? 0);
      const aiCallId = await recordAiCall(tx, acting, {
        purpose: input.purpose,
        provider: provider.name,
        model: null,
        sources: context.sources,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: worstCaseCostUsd(input.modelTier, promptCharacters, ATTEMPTS),
        status: 'in-progress',
      });
      return { input, context, aiCallId };
    },
    auditDetails: (out) => ({
      purpose: out.input.purpose,
      modelTier: out.input.modelTier,
      provider: provider.name,
      sourceCount: out.context.sources.length,
    }),
  });

  const tokenScopes = options.tokenScopes ? { tokenScopes: options.tokenScopes } : {};
  let prepared: Prepared;
  try {
    prepared = await prepare(db, actor, rawInput, tokenScopes);
  } catch (error) {
    // Refused before any model was called. Calls refused at authorisation or at the context
    // builder are in the audit log only; they never reached a prompt.
    if (built && error instanceof PlaybookError) {
      await logCall(db, actor, provider, built, { status: statusForError(error.code), error });
    }
    throw error;
  }

  const { input, context } = prepared;
  const validate = compileOutputSchema(input.outputSchema);
  const base: Omit<ProviderRequest, 'correction'> = {
    purpose: input.purpose,
    modelTier: input.modelTier,
    system: renderSystem(input.system),
    context: context.text,
    task: renderTask(input.task),
    outputSchema: input.outputSchema,
  };
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let model: string | null = null;
  let attempts = 0;
  let output: T;

  try {
    let correction: Correction | undefined;
    for (;;) {
      attempts += 1;
      const answer = await provider.generateStructured(
        correction ? { ...base, correction } : { ...base },
      );
      model = answer.model;
      usage.inputTokens +=
        answer.usage.inputTokens +
        (answer.usage.cacheReadInputTokens ?? 0) +
        (answer.usage.cacheCreationInputTokens ?? 0);
      usage.outputTokens += answer.usage.outputTokens;
      usage.costUsd += answer.costUsd;
      if (answer.refused)
        throw new PlaybookError('AI_OUTPUT_INVALID', { details: { declined: true } });
      const check = checkOutput<T>(validate, answer.text);
      if (check.ok) {
        output = check.value;
        break;
      }
      if (attempts >= ATTEMPTS)
        throw new PlaybookError('AI_OUTPUT_INVALID', { details: { attempts } });
      correction = { previousOutput: answer.text, feedback: feedbackFor(check.issues) };
    }
  } catch (thrown) {
    const error =
      thrown instanceof PlaybookError ? thrown : new PlaybookError('INTERNAL', { cause: thrown });
    await logCall(db, actor, provider, prepared, {
      status: statusForError(error.code),
      error,
      model,
      usage,
      audit: true,
    });
    throw error;
  }

  const aiCallId = await logCall(db, actor, provider, prepared, {
    status: 'succeeded',
    model,
    usage,
  });
  return {
    output,
    aiCallId,
    provider: provider.name,
    model: model ?? provider.name,
    usage,
    attempts,
    sources: context.blocks.map(({ id, source, label }) => ({ id, source, label })),
  };
}

function feedbackFor(issues: readonly ValidationIssue[]): string {
  return renderCorrection(issues.slice(0, 50));
}

/**
 * Writes the ai_calls row, and for a failure after the model was asked, a failed audit row. If
 * the log itself cannot be written, the caller gets the original error with that as its cause.
 */
async function logCall(
  db: Database,
  actor: Actor,
  provider: AiProvider,
  { input, context, aiCallId }: Prepared,
  outcome: {
    status: AiCallStatus;
    error?: PlaybookError;
    model?: string | null;
    usage?: { inputTokens: number; outputTokens: number; costUsd: number };
    audit?: boolean;
  },
): Promise<string> {
  const errorCode: ErrorCode | null = outcome.error?.code ?? null;
  try {
    return await withActor(db, actor, async (tx) => {
      const result = {
        model: outcome.model ?? null,
        inputTokens: outcome.usage?.inputTokens ?? 0,
        outputTokens: outcome.usage?.outputTokens ?? 0,
        costUsd: outcome.usage?.costUsd ?? 0,
        status: outcome.status,
        errorCode,
      };
      let id: string;
      if (aiCallId) {
        await completeAiCall(tx, aiCallId, result);
        id = aiCallId;
      } else {
        id = await recordAiCall(tx, actor, {
          purpose: input.purpose,
          provider: provider.name,
          sources: context.sources,
          ...result,
        });
      }
      if (outcome.audit && errorCode)
        await recordAudit(tx, {
          actor,
          action: 'ai.use',
          resourceKind: 'organization',
          resourceId: actor.orgId,
          result: 'failed',
          details: { code: errorCode, aiCallId: id, purpose: input.purpose },
        });
      return id;
    });
  } catch (logFailure) {
    const original = outcome.error;
    if (!original) throw new PlaybookError('INTERNAL', { cause: logFailure });
    throw new PlaybookError(original.code, {
      message: original.message,
      ...(original.details !== undefined ? { details: original.details } : {}),
      cause: { original: original.cause, logFailure },
    });
  }
}
