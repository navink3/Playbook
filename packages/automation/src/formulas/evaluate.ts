/**
 * The formula sandbox. A formula is a JSONata expression over plain data. Before it runs it is
 * checked (./analyse.ts): only allowed functions, no patterns, no refused names. While it runs:
 * 1. it sees only a copy of its data, made of plain values (no functions, no shared objects);
 * 2. every built-in function that is not allowed is replaced by one that refuses;
 * 3. JSONata's own guards stop it after the time limit, past the depth limit or when a list grows
 *    past the list limit, and texts longer than the text limit are stopped as they are made;
 * 4. its result is copied back out as plain values, within the result limit.
 * JSONata has no access to the file system, the network or the environment, and nothing that
 * could reach them is given to it.
 */
import jsonata from 'jsonata';
import {
  PlaybookError,
  findBannedTerms,
  type IssueCode,
  type ValidationIssue,
} from '@playbook/contracts';
import { analyseFormula, type FormulaContext, type FormulaProblemReason } from './analyse.js';
import { FORMULA_LIMITS, REFUSED_FUNCTIONS, type FormulaLimits } from './limits.js';

/** Why a formula stopped while it was being worked out. */
export type FormulaStopReason = 'timeout' | 'too-deep' | 'too-large' | 'failed';

export interface EvaluateFormulaOptions {
  /** Lower limits for this formula. Raising a limit above FORMULA_LIMITS is not allowed. */
  limits?: Partial<FormulaLimits>;
  /** When given, the formula must also refer only to what the context allows. */
  context?: FormulaContext;
  /** Where the formula sits, for the field of any validation issue. Defaults to "/expression". */
  field?: string;
}

/** A formula evaluator, as the runner gives steps (StepServices.evaluate). */
export type FormulaEvaluator = (
  expression: string,
  scope: Record<string, unknown>,
) => Promise<unknown>;

const LIMIT_CODES: Record<string, FormulaStopReason> = {
  D1011: 'too-deep',
  D1012: 'timeout',
  D2014: 'too-large',
  D2015: 'too-large',
};

/** The limits a formula runs with: the defaults, lowered by the caller where asked. */
export function resolveLimits(limits: Partial<FormulaLimits> = {}): FormulaLimits {
  const out = { ...FORMULA_LIMITS };
  for (const key of Object.keys(FORMULA_LIMITS) as (keyof FormulaLimits)[]) {
    const value = limits[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
      out[key] = Math.min(value, FORMULA_LIMITS[key]);
  }
  return out;
}

class Budget {
  remaining: number;
  constructor(limit: number) {
    this.remaining = limit;
  }
  spend(): void {
    this.remaining -= 1;
    if (this.remaining < 0) throw new SandboxStop('too-large');
  }
}

/** Thrown inside the sandbox; turned into a PlaybookError on the way out. */
class SandboxStop extends Error {
  constructor(
    readonly reason: FormulaStopReason | 'refused',
    readonly detail?: string,
  ) {
    super(reason);
  }
}

/**
 * A copy of data as plain values. Objects in the copy have no prototype, so nothing in them leads
 * anywhere but to the data. Functions, symbols and other non-data values are dropped.
 */
function toSandboxData(value: unknown, budget: Budget, limits: FormulaLimits, depth = 0): unknown {
  budget.spend();
  if (depth > limits.maxDepth) throw new SandboxStop('too-deep');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    if (value.length > limits.maxTextLength) throw new SandboxStop('too-large');
    return value;
  }
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) {
    if (value.length > limits.maxListLength) throw new SandboxStop('too-large');
    return value.map((v) => toSandboxData(v, budget, limits, depth + 1) ?? null);
  }
  if (typeof value === 'object') {
    const out = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const copied = toSandboxData(v, budget, limits, depth + 1);
      if (copied !== undefined) out[k] = copied;
    }
    return out;
  }
  return undefined;
}

/** The result as plain values: JSONata's lists become arrays, objects ordinary objects. */
function fromSandboxData(
  value: unknown,
  budget: Budget,
  limits: FormulaLimits,
  depth = 0,
): unknown {
  budget.spend();
  if (depth > limits.maxDepth) throw new SandboxStop('too-deep');
  if (value === undefined || value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new SandboxStop('failed', 'The result is not a finite number.');
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > limits.maxTextLength) throw new SandboxStop('too-large');
    return value;
  }
  if (typeof value === 'function' || isJsonataFunction(value))
    throw new SandboxStop('failed', 'A formula must produce a value, not a function.');
  if (Array.isArray(value)) {
    if (value.length > limits.maxListLength) throw new SandboxStop('too-large');
    const out: unknown[] = [];
    for (const v of value) {
      const copied = fromSandboxData(v, budget, limits, depth + 1);
      if (copied !== undefined) out.push(copied);
    }
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const copied = fromSandboxData(v, budget, limits, depth + 1);
      if (copied !== undefined) out[k] = copied;
    }
    return out;
  }
  return undefined;
}

function isJsonataFunction(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    ((value as { _jsonata_function?: unknown })._jsonata_function === true ||
      (value as { _jsonata_lambda?: unknown })._jsonata_lambda === true)
  );
}

/** Code points, as JSONata counts length. */
function textLength(text: string): number {
  return Array.from(text).length;
}

function refusal(name: string) {
  return () => {
    throw new SandboxStop('refused', `This formula uses $${name}, which formulas cannot use.`);
  };
}

/** Patterns are refused before a formula runs; this refuses any that got this far. */
class RefusedPattern {
  constructor() {
    throw new SandboxStop('refused', 'Formulas cannot use patterns (regular expressions).');
  }
}

function prepare(expression: string, limits: FormulaLimits) {
  const compiled = jsonata(expression, {
    timeout: limits.timeoutMs,
    stack: limits.maxDepth,
    sequence: limits.maxListLength,
    RegexEngine: RefusedPattern as unknown as RegExpConstructor,
  });
  for (const name of REFUSED_FUNCTIONS) compiled.assign(name, refusal(name));

  // $pad and $join can make long text in one call, before any check could run: refuse first.
  compiled.registerFunction(
    'pad',
    function pad(text: string | undefined, width: number, char?: string) {
      if (text === undefined) return undefined;
      const fill = char === undefined || char.length === 0 ? ' ' : char;
      const target = Math.trunc(width);
      if (Math.abs(target) > limits.maxTextLength) throw new SandboxStop('too-large');
      const padLength = Math.abs(target) - textLength(text);
      if (padLength <= 0) return text;
      const padding = Array.from(fill.repeat(Math.ceil(padLength / textLength(fill))))
        .slice(0, padLength)
        .join('');
      return target > 0 ? text + padding : padding + text;
    },
    '<s-ns?:s>',
  );
  compiled.registerFunction(
    'join',
    function join(items: string[] | undefined, separator?: string) {
      if (items === undefined) return undefined;
      const sep = separator ?? '';
      let total = 0;
      for (const item of items) total += item.length + sep.length;
      if (total > limits.maxTextLength) throw new SandboxStop('too-large');
      return items.join(sep);
    },
    '<a<s>s?:s>',
  );

  // Every value JSONata works out passes here: long text is stopped as soon as it is made.
  compiled.assign(
    Symbol.for('jsonata.__evaluate_exit') as unknown as string,
    (_expr: unknown, _input: unknown, _environment: unknown, result: unknown) => {
      if (typeof result === 'string' && result.length > limits.maxTextLength)
        throw new SandboxStop('too-large');
    },
  );
  return compiled;
}

function safeDetail(error: unknown): string | undefined {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== 'string' || message.length === 0 || message.length > 300) return undefined;
  if (findBannedTerms(message).length > 0) return undefined;
  return message.endsWith('.') ? message : `${message}.`;
}

function stopMessage(reason: FormulaStopReason, limits: FormulaLimits): string {
  switch (reason) {
    case 'timeout':
      return `This formula took longer than ${limits.timeoutMs / 1000} seconds and was stopped.`;
    case 'too-deep':
      return 'This formula went too deep (for example, a function that calls itself without end) and was stopped.';
    case 'too-large':
      return 'This formula made a list, a text or a result that is too large, and was stopped.';
    case 'failed':
      return 'This formula could not be worked out.';
  }
}

function invalidFormula(
  field: string,
  issues: { code: IssueCode; message: string }[],
  reason: FormulaProblemReason | 'refused',
): PlaybookError {
  const list: ValidationIssue[] = issues.map((i) => ({ field, code: i.code, message: i.message }));
  return new PlaybookError('VALIDATION_FAILED', {
    message: list[0]?.message ?? 'This formula is not valid.',
    field,
    details: { issues: list, reason },
  });
}

function toPlaybookError(error: unknown, limits: FormulaLimits, field: string): PlaybookError {
  if (error instanceof PlaybookError) return error;
  if (error instanceof SandboxStop) {
    if (error.reason === 'refused')
      return invalidFormula(
        field,
        [{ code: 'invalid', message: error.detail ?? 'This formula is not allowed.' }],
        'refused',
      );
    if (error.reason === 'failed')
      return new PlaybookError('VALIDATION_FAILED', {
        message: [stopMessage('failed', limits), error.detail].filter(Boolean).join(' '),
        field,
        details: {
          issues: [
            {
              field,
              code: 'invalid',
              message: [stopMessage('failed', limits), error.detail].filter(Boolean).join(' '),
            },
          ],
          reason: 'failed',
        },
      });
    return new PlaybookError('LIMIT_REACHED', {
      message: stopMessage(error.reason, limits),
      field,
      details: { reason: error.reason, limits: { ...limits } },
    });
  }
  const code = (error as { code?: unknown } | null)?.code;
  const limitReason = typeof code === 'string' ? LIMIT_CODES[code] : undefined;
  if (limitReason)
    return new PlaybookError('LIMIT_REACHED', {
      message: stopMessage(limitReason, limits),
      field,
      details: { reason: limitReason, limits: { ...limits } },
    });
  if (error instanceof RangeError) {
    // The engine's own ceilings: a call stack too deep, or a text or list too long.
    const reason: FormulaStopReason = /call stack/i.test(error.message) ? 'too-deep' : 'too-large';
    return new PlaybookError('LIMIT_REACHED', {
      message: stopMessage(reason, limits),
      field,
      details: { reason, limits: { ...limits } },
    });
  }
  // A formula that fails on its data: dividing text, $error("..."), a wrong kind of value.
  const message = [stopMessage('failed', limits), safeDetail(error)].filter(Boolean).join(' ');
  return new PlaybookError('VALIDATION_FAILED', {
    message,
    field,
    details: { issues: [{ field, code: 'invalid', message }], reason: 'failed' },
  });
}

/**
 * Works out a formula over its data in the sandbox. Throws VALIDATION_FAILED when the formula is
 * not allowed or fails on its data, and LIMIT_REACHED when it runs too long, goes too deep or
 * makes something too large. Returns plain values; undefined when the formula finds nothing.
 */
export async function evaluateFormula(
  expression: string,
  scope: Record<string, unknown>,
  options: EvaluateFormulaOptions = {},
): Promise<unknown> {
  const limits = resolveLimits(options.limits);
  const field = options.field ?? '/expression';
  const analysis = analyseFormula(expression, options.context);
  if (!analysis.ok)
    throw invalidFormula(field, analysis.problems, analysis.problems[0]?.reason ?? 'syntax');
  try {
    const compiled = prepare(expression, limits);
    const data = toSandboxData(scope, new Budget(limits.maxResultValues), limits);
    const result: unknown = await compiled.evaluate(data);
    return fromSandboxData(result, new Budget(limits.maxResultValues), limits);
  } catch (error) {
    throw toPlaybookError(error, limits, field);
  }
}

/** A FormulaEvaluator with the given limits, for the runner to hand to steps. */
export function createFormulaEvaluator(limits: Partial<FormulaLimits> = {}): FormulaEvaluator {
  return (expression, scope) => evaluateFormula(expression, scope, { limits });
}
