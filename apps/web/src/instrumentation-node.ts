/**
 * Server start-up on the Node.js runtime, loaded by instrumentation.ts only there.
 *
 * Registers @hub/ai's gateway with @hub/core, so core services can ask a model without importing
 * @hub/ai (which depends on core). Without ANTHROPIC_API_KEY the gateway still answers every
 * call with AI_NOT_CONNECTED, logged, and the screens offer the manual path.
 */
import { createAiGateway } from '@hub/ai';
import { setAiGateway } from '@hub/core';

/** Registers the AI gateway once for this server. */
export function registerAiGateway(): void {
  setAiGateway(createAiGateway());
}
