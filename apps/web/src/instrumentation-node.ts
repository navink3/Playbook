/**
 * Server start-up on the Node.js runtime, loaded by instrumentation.ts only there.
 *
 * Registers @hub/ai's gateway with @hub/core, so core services can ask a model without importing
 * @hub/ai (which depends on core). Without ANTHROPIC_API_KEY the gateway still answers every
 * call with AI_NOT_CONNECTED, logged, and the screens offer the manual path.
 */
import { createAiGateway } from '@hub/ai';
import { checkStartupSettings, setAiGateway } from '@hub/core';

/**
 * Refuses to start with unsafe settings (review after Wave 9, finding 9): an https APP_URL with
 * TRUSTED_PROXY_HOPS at 0. The error names the setting to change.
 */
export function checkSettings(): void {
  checkStartupSettings();
}

/** Registers the AI gateway once for this server. */
export function registerAiGateway(): void {
  setAiGateway(createAiGateway());
}
