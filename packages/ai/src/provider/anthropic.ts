/**
 * The Anthropic provider: the official SDK, structured output (output_config.format), streamed so
 * long answers do not hit request timeouts. Active only when ANTHROPIC_API_KEY is set; without it
 * createProvider returns the not-connected provider and nothing here runs.
 */
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { PlaybookError } from '@playbook/contracts';
import {
  ANTHROPIC_TIERS,
  SERVER_FALLBACK_BETA,
  costOfUsage,
  type ModelTier,
  type TierSettings,
  type TokenUsage,
} from '../models.js';
import type { AiProvider, OutputSchema, ProviderRequest, ProviderResult } from './types.js';

export interface AnthropicProviderOptions {
  /** The API key. Required unless a client is given. */
  apiKey?: string;
  /** A ready client, for tests (a stubbed fetch) or special set-ups. */
  client?: Anthropic;
  /** Overrides the tier settings in models.ts. */
  tiers?: Readonly<Record<ModelTier, TierSettings>>;
}

type StreamParams = Parameters<Anthropic['beta']['messages']['stream']>[0];
type BetaMessage = Anthropic.Beta.BetaMessage;

/** The schema sent to the API: constraints it cannot enforce are moved into descriptions. */
function apiSchema(schema: OutputSchema): Record<string, unknown> {
  return jsonSchemaOutputFormat(structuredClone(schema) as { type: 'object' }).schema;
}

function messagesFor(request: ProviderRequest): StreamParams['messages'] {
  const messages: StreamParams['messages'] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: request.context },
        { type: 'text', text: request.task },
      ],
    },
  ];
  if (request.correction) {
    messages.push(
      { role: 'assistant', content: request.correction.previousOutput || '(no answer)' },
      { role: 'user', content: request.correction.feedback },
    );
  }
  return messages;
}

/** Tokens and cost, per model when a fallback model answered part of the request. */
function usageAndCost(message: BetaMessage, requestedModel: string): [TokenUsage, number] {
  const u = message.usage;
  const usage: TokenUsage = {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadInputTokens: u.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: u.cache_creation_input_tokens ?? 0,
  };
  const iterations = (u.iterations ?? []).filter(
    (i) => i.type === 'message' || i.type === 'fallback_message',
  );
  if (iterations.length === 0) return [usage, costOfUsage(message.model, usage)];
  let cost = 0;
  for (const i of iterations) {
    const model = 'model' in i && i.model ? i.model : requestedModel;
    cost += costOfUsage(model, {
      inputTokens: i.input_tokens,
      outputTokens: i.output_tokens,
      cacheReadInputTokens: i.cache_read_input_tokens,
      cacheCreationInputTokens: i.cache_creation_input_tokens,
    });
  }
  return [usage, cost];
}

/** SDK errors as Playbook errors. The key, the request and the response never reach the message. */
function toPlaybookError(error: unknown): PlaybookError {
  if (error instanceof PlaybookError) return error;
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  )
    return new PlaybookError('AI_NOT_CONNECTED', { cause: error });
  if (error instanceof Anthropic.RateLimitError)
    return new PlaybookError('RATE_LIMITED', { cause: error });
  return new PlaybookError('INTERNAL', { cause: error });
}

export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic';
  readonly connected = true;
  readonly #client: Anthropic;
  readonly #tiers: Readonly<Record<ModelTier, TierSettings>>;

  constructor(options: AnthropicProviderOptions) {
    if (!options.client && !options.apiKey?.trim()) throw new PlaybookError('AI_NOT_CONNECTED');
    // The key is passed explicitly, so no other credential on the machine is ever picked up.
    this.#client = options.client ?? new Anthropic({ apiKey: options.apiKey!.trim() });
    this.#tiers = options.tiers ?? ANTHROPIC_TIERS;
  }

  async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
    const tier = this.#tiers[request.modelTier];
    const params: StreamParams = {
      model: tier.model,
      max_tokens: tier.maxTokens,
      system: request.system,
      messages: messagesFor(request),
      output_config: {
        effort: tier.effort,
        format: { type: 'json_schema', schema: apiSchema(request.outputSchema) },
      },
      ...(tier.serverFallback ? { betas: [SERVER_FALLBACK_BETA], fallbacks: 'default' } : {}),
    };
    let message: BetaMessage;
    try {
      message = await this.#client.beta.messages.stream(params).finalMessage();
    } catch (error) {
      throw toPlaybookError(error);
    }
    const [usage, costUsd] = usageAndCost(message, tier.model);
    const text = message.content
      .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');
    return {
      text,
      model: message.model,
      usage,
      costUsd,
      refused: message.stop_reason === 'refusal',
    };
  }
}
