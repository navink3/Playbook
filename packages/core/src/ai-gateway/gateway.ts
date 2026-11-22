/**
 * The AI gateway (change request 022 C): how core services ask a model for something.
 *
 * `@hub/ai` depends on `@hub/core`, so core never imports it (a lint rule refuses it anywhere in
 * packages/core/src). Instead core defines the calls its services make here, and `@hub/ai`
 * implements them (`createAiGateway`). The web app registers that implementation once at server
 * start (`apps/web/src/instrumentation.ts`), the worker does the same, and tests register one
 * backed by the scripted provider. Until one is registered every call answers AI_NOT_CONNECTED,
 * which is what every AI-assisted flow already handles with its manual path.
 *
 * The registered gateway is kept on `globalThis`, so a bundler that loads core twice (Next.js
 * compiles instrumentation and routes separately) still sees the one registration.
 */
import { HubError, type Actor, type SourceRef } from '@hub/contracts';
import type { Database, Transaction } from '@hub/db';
import type { ServiceOptions } from '../service/index.js';

/** The model tiers a call can ask for, cheapest first. The gateway maps them to models. */
export const AI_MODEL_TIERS = ['routine', 'standard', 'complex'] as const;
export type AiModelTier = (typeof AI_MODEL_TIERS)[number];

export type AiSourceKind = SourceRef['kind'];

/**
 * Reads one source for a prompt, as the actor, through the actor's own transaction. Throws
 * HubError NOT_FOUND when the actor cannot read it.
 */
export type AiSourceReader<K extends AiSourceKind = AiSourceKind> = (
  tx: Transaction,
  actor: Actor,
  source: Extract<SourceRef, { kind: K }>,
) => Promise<{ label: string; text: string }>;

/** Readers a call supplies for source kinds core reads itself; other kinds use the gateway's own. */
export type AiSourceReaderMap = { [K in AiSourceKind]?: AiSourceReader<K> };

/** One structured generation call. */
export interface AiStructuredRequest {
  /** What the call is for, as logged in ai_calls, e.g. "authoring.extract". */
  purpose: string;
  modelTier: AiModelTier;
  /** The feature's instructions. Product text, never content from a source. */
  system: string;
  /** What to produce this time. */
  task?: string;
  /** Everything the model may read, each read as the actor. One unreadable source fails all. */
  sources: SourceRef[];
  /** JSON Schema of the answer, an object at its root. Only output valid against it is returned. */
  outputSchema: Record<string, unknown>;
  /** Readers for source kinds this call reads in full (for example guided-capture answers). */
  readers?: AiSourceReaderMap;
}

/** A source as the model saw it, so citations ("source-1", ...) map back to the pointer. */
export interface AiCitedSource {
  id: string;
  source: SourceRef;
  label: string;
}

/** What a structured call returns: always output that passed the schema, and the logged call. */
export interface AiStructuredResult<T> {
  /** Valid against the request's output schema. A proposal: a person reviews it. */
  output: T;
  /** The ai_calls row; record it as EntryProvenance.aiCallId when the proposal is accepted. */
  aiCallId: string;
  /** The sources in the order the model saw them. */
  sources: AiCitedSource[];
}

/** The AI calls core services make. Implemented by @hub/ai (createAiGateway). */
export interface AiGateway {
  /** Whether a model is connected, so screens can offer the AI path or only the manual one. */
  isConnected(): boolean;
  /**
   * Asks a model for an answer matching `request.outputSchema`, from sources the actor may read,
   * as the actor. Authorised, logged in ai_calls and limited by the organisation's spending.
   * Throws AI_NOT_CONNECTED without a model, AI_LIMIT_REACHED, AI_OUTPUT_INVALID or NOT_FOUND.
   */
  generateStructured<T>(
    db: Database,
    actor: Actor,
    request: AiStructuredRequest,
    options?: ServiceOptions,
  ): Promise<AiStructuredResult<T>>;
}

/** The gateway used until one is registered: no model, every call is AI_NOT_CONNECTED. */
export const notConnectedAiGateway: AiGateway = Object.freeze({
  isConnected: () => false,
  async generateStructured(): Promise<never> {
    throw new HubError('AI_NOT_CONNECTED');
  },
});

const REGISTRY = Symbol.for('hub.core.ai-gateway');
type Registry = { [REGISTRY]?: AiGateway };

/** Registers the gateway core services use; undefined goes back to the not-connected one. */
export function setAiGateway(gateway: AiGateway | undefined): void {
  const holder = globalThis as Registry;
  if (gateway) holder[REGISTRY] = gateway;
  else delete holder[REGISTRY];
}

/** The registered gateway, or the not-connected one when none is registered. */
export function aiGateway(): AiGateway {
  return (globalThis as Registry)[REGISTRY] ?? notConnectedAiGateway;
}
