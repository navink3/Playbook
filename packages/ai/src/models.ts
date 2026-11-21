/**
 * The one place models, prices and limits are configured. Every AI call names a tier, never a
 * model, so a model can be changed here without touching a feature.
 *
 * Prices are Anthropic's first-party list prices in US dollars per million tokens (November 2026).
 */

/** How demanding a call is. Routine calls use a smaller, cheaper model (PLAN section 9, risk 1). */
export const MODEL_TIERS = ['routine', 'standard', 'complex'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface TierSettings {
  /** Anthropic model id, exactly as published (no date suffix). */
  model: string;
  /** output_config.effort: how much the model thinks before answering. */
  effort: Effort;
  /** Ceiling on output tokens (thinking included). Calls are streamed, so this can be large. */
  maxTokens: number;
  /**
   * Whether a request the model declines is re-run on a fallback model chosen by the API
   * (server-side fallback, `fallbacks: "default"`). Claude Haiku has no server-side fallback.
   */
  serverFallback: boolean;
}

/** Model per tier. Thinking is adaptive (the default on these models); effort sets its depth. */
export const ANTHROPIC_TIERS: Readonly<Record<ModelTier, TierSettings>> = {
  routine: { model: 'claude-haiku-5-5', effort: 'low', maxTokens: 16_000, serverFallback: false },
  standard: {
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    maxTokens: 32_000,
    serverFallback: true,
  },
  complex: { model: 'claude-opus-5-5', effort: 'high', maxTokens: 64_000, serverFallback: true },
};

/** The beta header that enables server-side fallback on a refusal. */
export const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion: number;
  cacheWritePerMillion: number;
  /** A higher rate for prompts above a size, where the model has one. */
  longPrompt?: { aboveInputTokens: number; inputPerMillion: number; outputPerMillion: number };
}

const price = (
  input: number,
  output: number,
  cacheRead = input * 0.1,
  longPrompt?: ModelPrice['longPrompt'],
): ModelPrice => ({
  inputPerMillion: input,
  outputPerMillion: output,
  cacheReadPerMillion: cacheRead,
  cacheWritePerMillion: input * 1.25,
  ...(longPrompt ? { longPrompt } : {}),
});

/**
 * Prices of the tier models and of the models a server-side fallback can answer with. A model not
 * listed is charged at UNKNOWN_MODEL_PRICE, the highest here, so spending is never understated.
 */
export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'claude-haiku-5-5': price(0.1, 0.5, 0.01, {
    aboveInputTokens: 100_000,
    inputPerMillion: 0.5,
    outputPerMillion: 2.5,
  }),
  'claude-sonnet-5-5': price(2, 10, 0.1),
  'claude-sonnet-5': price(2, 10),
  'claude-sonnet-4-6': price(3, 15),
  'claude-opus-5-5': price(4, 20, 0.2),
  'claude-opus-5': price(5, 25),
  'claude-opus-4-8': price(5, 25),
};

export const UNKNOWN_MODEL_PRICE: ModelPrice = price(5, 25);

/** Used when AI_DEFAULT_MONTHLY_LIMIT_USD is not set: the value in .env.example. */
export const FALLBACK_MONTHLY_LIMIT_USD = 50;

/** Tokens one model used in one request. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

/** Cost in US dollars of one model's tokens, at MODEL_PRICES (or UNKNOWN_MODEL_PRICE). */
export function costOfUsage(model: string | null | undefined, usage: TokenUsage): number {
  const p = (model ? MODEL_PRICES[model] : undefined) ?? UNKNOWN_MODEL_PRICE;
  const cacheRead = usage.cacheReadInputTokens ?? 0;
  const cacheWrite = usage.cacheCreationInputTokens ?? 0;
  const prompt = usage.inputTokens + cacheRead + cacheWrite;
  const long = p.longPrompt && prompt > p.longPrompt.aboveInputTokens ? p.longPrompt : undefined;
  const input = long?.inputPerMillion ?? p.inputPerMillion;
  const output = long?.outputPerMillion ?? p.outputPerMillion;
  const scale = input / p.inputPerMillion;
  return (
    (usage.inputTokens * input +
      usage.outputTokens * output +
      cacheRead * p.cacheReadPerMillion * scale +
      cacheWrite * p.cacheWritePerMillion * scale) /
    1_000_000
  );
}
