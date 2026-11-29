/**
 * The provider interface. A provider turns one prompt into one answer. It never sees the database,
 * never decides what the actor may read, and never validates against the schema: the
 * generateStructured service does all of that, so every provider behaves the same.
 */
import type { ModelTier, TokenUsage } from '../models.js';

/** A JSON Schema whose root is an object, as structured output requires. */
export type OutputSchema = Readonly<Record<string, unknown>> & { readonly type: 'object' };

/** Asking again after an answer that did not match its schema. */
export interface Correction {
  /** The previous answer, exactly as the model gave it. */
  previousOutput: string;
  /** What was wrong with it, in plain language, one line per problem. */
  feedback: string;
}

/** Exactly what is sent to the model. Rendered by @playbook/ai, identical for every provider. */
export interface ProviderRequest {
  /** What the call is for, e.g. "authoring.suggest-steps". Scripted responses are queued by it. */
  purpose: string;
  modelTier: ModelTier;
  /** The complete system prompt: how to treat sources, then the feature's instructions. */
  system: string;
  /** Every source, each in its own delimited data block (see renderContext). */
  context: string;
  /** What to produce this time. */
  task: string;
  outputSchema: OutputSchema;
  /** Present on the one retry after an answer failed its schema. */
  correction?: Correction;
}

/** One answer, not yet validated. */
export interface ProviderResult {
  /** The answer as text; expected to be JSON matching outputSchema. */
  text: string;
  /** The model that answered (after any server-side fallback). */
  model: string;
  usage: TokenUsage;
  /** Cost of this request in US dollars. */
  costUsd: number;
  /** True when the model declined to answer. */
  refused: boolean;
}

export interface AiProvider {
  /** Recorded in ai_calls.provider. */
  readonly name: string;
  /** False when the provider cannot be used (no key). Callers check this before calling. */
  readonly connected: boolean;
  /**
   * Sends one prompt and returns the answer. Throws PlaybookError: AI_NOT_CONNECTED when the provider
   * is not connected or its key is refused, RATE_LIMITED, or INTERNAL.
   */
  generateStructured(request: ProviderRequest): Promise<ProviderResult>;
}
