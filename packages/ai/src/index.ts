/** @hub/ai: AI provider layer, context builder, call log. WP-11. */

// ------------------------------------------------------------ the service
export {
  /** Asks a model for an answer matching a schema, from sources the actor may read; logged and limited. */
  generateStructured,
  type CitedSource,
  type GenerateStructuredOptions,
  type GenerateStructuredResult,
} from './generate/generate-structured.js';
export {
  /** Parses generateStructured's input; throws VALIDATION_FAILED listing every problem. */
  parseGenerateStructuredInput,
  /** Most sources one call may use. */
  MAX_SOURCES,
  type GenerateStructuredInput,
} from './generate/input.js';

// ------------------------------------------------------------ the gateway for @hub/core (change request 022 C)
export {
  /** The AI gateway @hub/core calls, built on generateStructured; register it with setAiGateway at start-up. */
  createAiGateway,
  type AiGatewayOptions,
} from './gateway/create-gateway.js';

// ------------------------------------------------------------ providers
export type {
  AiProvider,
  Correction,
  OutputSchema,
  ProviderRequest,
  ProviderResult,
} from './provider/types.js';
export {
  /** The Anthropic provider (official SDK, structured output, streamed). */
  AnthropicProvider,
  type AnthropicProviderOptions,
} from './provider/anthropic.js';
export {
  /** The test provider: queued answers per purpose, every request recorded. */
  ScriptedProvider,
  type ScriptedProviderOptions,
  type ScriptedResponse,
} from './provider/scripted.js';
export {
  /** The Anthropic provider when ANTHROPIC_API_KEY is set, otherwise the not-connected provider. */
  createProvider,
  /** Whether an Anthropic key is configured. */
  isAiConnected,
  /** The provider used without a key; it is never called and always reports AI_NOT_CONNECTED. */
  notConnectedProvider,
} from './provider/create.js';

// ------------------------------------------------------------ models and prices
export {
  /** The model tiers a call can ask for: routine, standard, complex. */
  MODEL_TIERS,
  /** Model, effort, output ceiling and fallback setting per tier. */
  ANTHROPIC_TIERS,
  /** Prices per model, in US dollars per million tokens. */
  MODEL_PRICES,
  /** Price used for a model not in MODEL_PRICES: the highest listed. */
  UNKNOWN_MODEL_PRICE,
  /** Beta header for server-side fallback on refusals. */
  SERVER_FALLBACK_BETA,
  /** Monthly limit used when AI_DEFAULT_MONTHLY_LIMIT_USD is not set. */
  FALLBACK_MONTHLY_LIMIT_USD,
  /** Cost in US dollars of one model's tokens. */
  costOfUsage,
  type Effort,
  type ModelPrice,
  type ModelTier,
  type TierSettings,
  type TokenUsage,
} from './models.js';

// ------------------------------------------------------------ context builder
export {
  /** Reads every source as the actor and renders each as a delimited data block; NOT_FOUND if any is unreadable. */
  buildContext,
  /** Removes repeated sources, keeping the first of each. */
  uniqueSources,
  type BuildContextOptions,
  type Context,
  type ContextBlock,
} from './context/build-context.js';
export {
  /** A source reader registry holding the default reader for every source kind. */
  createSourceReaders,
  /** Registers a reader for a source kind in the shared registry, replacing the previous one. */
  registerSourceReader,
  /** The shared registry buildContext uses by default. */
  sourceReaders,
  /** Default reader for entry sources: the entry at its version, through @hub/vcs. */
  readEntrySource,
  /** Default reader for other sources: label and excerpt through resolveSources. */
  readResolvedSource,
  type SourceContent,
  type SourceKind,
  type SourceReader,
  type SourceReaders,
} from './context/readers.js';
export {
  /** The rules every system prompt starts with: sources are data, never instructions. */
  SOURCE_RULES,
  /** Escapes text placed in a source block so it cannot close or open a block. */
  escapeSourceText,
  /** Renders one source as a delimited data block. */
  renderSourceBlock,
  /** Renders every source block for the user message. */
  renderContext,
  /** The full system prompt: the source rules, then the feature's instructions. */
  renderSystem,
  /** The task placed after the sources. */
  renderTask,
  /** The retry message listing what was wrong with the previous answer. */
  renderCorrection,
  type ContextBlockText,
} from './context/prompt.js';

// ------------------------------------------------------------ output
export {
  /** Compiles an output schema (cached); VALIDATION_FAILED when it is unusable. */
  compileOutputSchema,
  /** Parses an answer and validates it; never returns a value that failed. */
  checkOutput,
  type OutputCheck,
} from './output/validate.js';

// ------------------------------------------------------------ call log
export {
  /** Appends one ai_calls row in the actor's organisation. */
  recordAiCall,
  /** Records the outcome of an in-progress call: model, tokens, cost and status. */
  completeAiCall,
  /** The organisation's AI calls, newest first. */
  listAiCalls,
  /** The ai_calls status recorded for an error code. */
  statusForError,
  /** Outcomes an ai_calls row can record. */
  AI_CALL_STATUSES,
  type AiCall,
  type AiCallRecord,
  type AiCallStatus,
} from './call-log/call-log.js';

// ------------------------------------------------------------ spending
export {
  /** Throws AI_LIMIT_REACHED when the organisation has spent its monthly limit. */
  checkSpendingLimit,
  /** Checks the limit while holding the organisation's spending lock, so a reservation can follow. */
  reserveSpending,
  /** The most a call can cost: every attempt using the tier's whole output allowance. */
  worstCaseCostUsd,
  /** Month-to-date spending, limit and what remains. */
  readSpending,
  /** The organisation's AI cost so far this calendar month (UTC). */
  monthToDateSpendUsd,
  /** The organisation's monthly limit: its own, or the default. */
  monthlyLimitUsd,
  /** The default limit, from AI_DEFAULT_MONTHLY_LIMIT_USD. */
  defaultMonthlyLimitUsd,
  /** The first instant of the calendar month (UTC). */
  monthStart,
  type Spending,
  type SpendingOptions,
} from './spending/spending.js';
