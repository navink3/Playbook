/**
 * The scripted provider, for tests: answers come from a queue per purpose, and every request is
 * recorded exactly as a real provider would receive it.
 */
import { PlaybookError } from '@playbook/contracts';
import type { TokenUsage } from '../models.js';
import type { AiProvider, ProviderRequest, ProviderResult } from './types.js';

/** One queued answer. Give `output` (sent as JSON), or `text`, or `refused`, or `error`. */
export interface ScriptedResponse {
  output?: unknown;
  text?: string;
  refused?: boolean;
  /** Thrown instead of answering. */
  error?: Error;
  model?: string;
  usage?: Partial<TokenUsage>;
  costUsd?: number;
}

export interface ScriptedProviderOptions {
  /** False to behave like a provider with no key. Defaults to true. */
  connected?: boolean;
  name?: string;
}

export class ScriptedProvider implements AiProvider {
  readonly name: string;
  readonly connected: boolean;
  /** Every request received, oldest first. */
  readonly requests: ProviderRequest[] = [];
  readonly #queues = new Map<string, ScriptedResponse[]>();

  constructor(options: ScriptedProviderOptions = {}) {
    this.name = options.name ?? 'scripted';
    this.connected = options.connected ?? true;
  }

  /** Adds answers for a purpose, used in order. */
  queue(purpose: string, ...responses: ScriptedResponse[]): this {
    this.#queues.set(purpose, [...(this.#queues.get(purpose) ?? []), ...responses]);
    return this;
  }

  /** How many answers are still queued, for a purpose or in total. */
  pending(purpose?: string): number {
    if (purpose !== undefined) return this.#queues.get(purpose)?.length ?? 0;
    let total = 0;
    for (const queue of this.#queues.values()) total += queue.length;
    return total;
  }

  /** Requests received for one purpose. */
  requestsFor(purpose: string): ProviderRequest[] {
    return this.requests.filter((r) => r.purpose === purpose);
  }

  async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
    if (!this.connected) throw new PlaybookError('AI_NOT_CONNECTED');
    this.requests.push(structuredClone(request));
    const response = this.#queues.get(request.purpose)?.shift();
    if (!response)
      throw new PlaybookError('INTERNAL', {
        message: `No scripted answer is queued for "${request.purpose}".`,
      });
    if (response.error) throw response.error;
    const text =
      response.text ?? (response.output === undefined ? '' : JSON.stringify(response.output));
    return {
      text,
      model: response.model ?? 'scripted',
      usage: {
        inputTokens: response.usage?.inputTokens ?? 0,
        outputTokens: response.usage?.outputTokens ?? 0,
      },
      costUsd: response.costUsd ?? 0,
      refused: response.refused ?? false,
    };
  }
}
