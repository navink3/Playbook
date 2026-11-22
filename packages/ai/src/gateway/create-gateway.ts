/**
 * The AI gateway core services call (change request 022 C), built on generateStructured.
 *
 * @hub/core defines the interface and never imports @hub/ai. The web app registers this
 * implementation once at server start (`setAiGateway(createAiGateway())` in instrumentation.ts),
 * the worker does the same, and tests register one with the scripted provider.
 */
import type { Actor } from '@hub/contracts';
import type {
  AiGateway,
  AiModelTier,
  AiSourceReaderMap,
  AiStructuredRequest,
  AiStructuredResult,
  ServiceOptions,
} from '@hub/core';
import type { Database } from '@hub/db';
import {
  sourceReaders as sharedReaders,
  type SourceKind,
  type SourceReaders,
} from '../context/readers.js';
import {
  generateStructured,
  type GenerateStructuredOptions,
} from '../generate/generate-structured.js';
import type { ModelTier } from '../models.js';
import { createProvider } from '../provider/create.js';
import type { AiProvider } from '../provider/types.js';

// Core's tiers and these must be the same three.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const tiersMatch: Same<AiModelTier, ModelTier> = true;
void tiersMatch;

export interface AiGatewayOptions {
  /** Defaults to createProvider() at each call: Anthropic when ANTHROPIC_API_KEY is set, else not connected. */
  provider?: AiProvider;
  /** Defaults to the shared registry (sourceReaders). A call's own readers come first. */
  readers?: SourceReaders;
  /** The moment used for the month-to-date spending check (tests). */
  now?: Date;
  /** Limit for organisations without their own. Defaults to AI_DEFAULT_MONTHLY_LIMIT_USD. */
  defaultMonthlyLimitUsd?: number;
}

/** A registry that reads with the call's readers first, then the base registry. */
function layered(base: SourceReaders, own: AiSourceReaderMap | undefined): SourceReaders {
  if (!own || Object.keys(own).length === 0) return base;
  const mine = new Map(Object.entries(own)) as Map<SourceKind, unknown>;
  return {
    register: (kind, reader) => base.register(kind, reader),
    get: (kind) => (mine.get(kind) as ReturnType<SourceReaders['get']>) ?? base.get(kind),
  };
}

/** The AI gateway for @hub/core: generateStructured as the actor, logged and limited. */
export function createAiGateway(options: AiGatewayOptions = {}): AiGateway {
  const provider = () => options.provider ?? createProvider();
  return {
    isConnected: () => provider().connected,
    async generateStructured<T>(
      db: Database,
      actor: Actor,
      request: AiStructuredRequest,
      callOptions: ServiceOptions = {},
    ): Promise<AiStructuredResult<T>> {
      const { readers, ...input } = request;
      const generateOptions: GenerateStructuredOptions = {
        ...callOptions,
        provider: provider(),
        readers: layered(options.readers ?? sharedReaders, readers),
        ...(options.now ? { now: options.now } : {}),
        ...(options.defaultMonthlyLimitUsd !== undefined
          ? { defaultMonthlyLimitUsd: options.defaultMonthlyLimitUsd }
          : {}),
      };
      const result = await generateStructured<T>(db, actor, input, generateOptions);
      return { output: result.output, aiCallId: result.aiCallId, sources: result.sources };
    },
  };
}
