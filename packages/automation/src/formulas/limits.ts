/**
 * Limits on formulas (C5 expressions) and the functions they may use. Formulas are JSONata
 * expressions evaluated in the sandbox in ./evaluate.ts; they are data, never code.
 */

export interface FormulaLimits {
  /** Longest a formula may take to work out, in milliseconds. */
  timeoutMs: number;
  /** Deepest a formula may nest while it is worked out (recursion included). */
  maxDepth: number;
  /** Most items a list made inside a formula may hold. */
  maxListLength: number;
  /** Longest text a formula may make, in characters. */
  maxTextLength: number;
  /** Most values (numbers, texts, items, fields) a formula's result may hold. */
  maxResultValues: number;
}

/** The limits every formula runs with unless a caller lowers them. */
export const FORMULA_LIMITS: Readonly<FormulaLimits> = Object.freeze({
  timeoutMs: 1000,
  maxDepth: 500,
  maxListLength: 100_000,
  maxTextLength: 1_000_000,
  maxResultValues: 1_000_000,
});

/**
 * The JSONata functions formulas may use, by name without the `$`. Everything else built into
 * JSONata is refused when a formula is checked and replaced by a refusal when it runs. Left out on
 * purpose: `$eval` (runs text as a new formula, outside these checks), `$match` (needs patterns,
 * which are refused), `$random` and `$shuffle` (results could not be repeated), `$clone`, and the
 * web-address and base64 helpers (no use in a business calculation).
 */
export const ALLOWED_FUNCTIONS = [
  // numbers and totals
  'sum',
  'count',
  'max',
  'min',
  'average',
  'number',
  'abs',
  'floor',
  'ceil',
  'round',
  'power',
  'sqrt',
  'formatNumber',
  'formatBase',
  'formatInteger',
  'parseInteger',
  // text
  'string',
  'length',
  'substring',
  'substringBefore',
  'substringAfter',
  'uppercase',
  'lowercase',
  'trim',
  'pad',
  'contains',
  'split',
  'join',
  'replace',
  // yes or no
  'boolean',
  'not',
  'exists',
  // lists
  'append',
  'reverse',
  'sort',
  'distinct',
  'zip',
  'map',
  'filter',
  'single',
  'reduce',
  // records
  'keys',
  'lookup',
  'spread',
  'merge',
  'each',
  'sift',
  'type',
  // dates and times
  'now',
  'millis',
  'fromMillis',
  'toMillis',
  // stopping with a message
  'error',
  'assert',
] as const;
export type AllowedFunction = (typeof ALLOWED_FUNCTIONS)[number];

/** Every function JSONata 2.2 has built in, allowed or not. */
export const JSONATA_FUNCTIONS = [
  ...ALLOWED_FUNCTIONS,
  'eval',
  'match',
  'random',
  'shuffle',
  'clone',
  'base64encode',
  'base64decode',
  'encodeUrlComponent',
  'encodeUrl',
  'decodeUrlComponent',
  'decodeUrl',
] as const;

/** Built-in functions a formula may not use, refused when checked and when run. */
export const REFUSED_FUNCTIONS: readonly string[] = JSONATA_FUNCTIONS.filter(
  (name) => !(ALLOWED_FUNCTIONS as readonly string[]).includes(name),
);

/**
 * Field names a formula may not use. JSONata already reads only a value's own fields, so these
 * would find nothing; refusing them as well keeps a formula away from the machinery of the
 * language it runs in, whatever a future version of JSONata does.
 */
export const REFUSED_NAMES: ReadonlySet<string> = new Set([
  'constructor',
  'prototype',
  '__proto__',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  'apply',
  'bind',
  'call',
  'caller',
  'callee',
  'arguments',
  'implementation',
  'signature',
]);
