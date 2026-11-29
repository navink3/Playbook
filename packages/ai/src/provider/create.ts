/**
 * Choosing the provider. The Anthropic provider is used only when ANTHROPIC_API_KEY is set;
 * otherwise every call gets AI_NOT_CONNECTED and the feature's manual path is used.
 */
import { PlaybookError } from '@playbook/contracts';
import { AnthropicProvider } from './anthropic.js';
import type { AiProvider, ProviderResult } from './types.js';

/** The provider used when no key is set. It is never called; generateStructured checks first. */
export const notConnectedProvider: AiProvider = Object.freeze({
  name: 'anthropic',
  connected: false,
  async generateStructured(): Promise<ProviderResult> {
    throw new PlaybookError('AI_NOT_CONNECTED');
  },
});

let cached: { key: string; provider: AnthropicProvider } | undefined;

/** Whether an Anthropic key is configured. */
export function isAiConnected(env: Readonly<Record<string, string | undefined>> = process.env) {
  return Boolean(env.ANTHROPIC_API_KEY?.trim());
}

/** The Anthropic provider when ANTHROPIC_API_KEY is set, otherwise notConnectedProvider. */
export function createProvider(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AiProvider {
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (!key) return notConnectedProvider;
  if (cached?.key !== key) cached = { key, provider: new AnthropicProvider({ apiKey: key }) };
  return cached.provider;
}
