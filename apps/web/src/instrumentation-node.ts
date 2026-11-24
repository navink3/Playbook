/**
 * Server start-up on the Node.js runtime, loaded by instrumentation.ts only there.
 *
 * Registers @hub/ai's gateway with @hub/core, so core services can ask a model without importing
 * @hub/ai (which depends on core). Without ANTHROPIC_API_KEY the gateway still answers every
 * call with AI_NOT_CONNECTED, logged, and the screens offer the manual path.
 */
import { createAiGateway } from '@hub/ai';
import { checkStartupSettings, readConnectionAddresses, setAiGateway } from '@hub/core';

/**
 * Refuses to start with unsafe settings (review after Wave 9, finding 9): an https APP_URL with
 * TRUSTED_PROXY_HOPS at 0. The message names the setting to change, and the process ends, so the
 * service manager shows a server that failed to start, not one answering every request with an
 * error.
 */
export function checkSettings(): void {
  try {
    checkStartupSettings();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

/** Registers the AI gateway once for this server. */
export function registerAiGateway(): void {
  setAiGateway(createAiGateway());
}

/**
 * Makes each request's connection address known to core (its sign-in limits, the API and MCP),
 * so with TRUSTED_PROXY_HOPS at 0 every visitor is counted under their own address rather than
 * one shared one. A value a visitor sends under the same header is replaced.
 */
export function readVisitorAddresses(): void {
  readConnectionAddresses();
}
