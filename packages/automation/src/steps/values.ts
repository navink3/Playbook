/**
 * Working out a step's settings: values that are formulas (`{ expr }`) are worked out through the
 * runner's formula service, over the automation spec scope (`inputs`, `steps`, `item`). Literal
 * values are used as written. Also: reading a value as text for a message, and checking a value is
 * of the kind a step says it gives.
 */
import { validationError, type StepContext, type Value, type ValueKind } from '@playbook/contracts';
import { isExpression } from '../validate/rules.js';

/**
 * The key an AI task puts on its output, so whatever carries it shows that AI wrote it. The same
 * as AI_GENERATED_KEY in @playbook/core (reports). Field keys start with a letter, so it never clashes.
 */
export const AI_GENERATED_KEY = '_aiGenerated';

/** What an AI task's output carries under AI_GENERATED_KEY. */
export interface AiGeneratedMark {
  aiCallId: string;
  /** The AI task's purpose, as its author wrote it. */
  purpose: string;
  stepId: string;
}

/** The scope formulas see: inputs, earlier steps' outputs and, inside a for-each, the item. */
export function scopeOf(
  ctx: StepContext,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    inputs: ctx.scope.inputs,
    steps: ctx.scope.steps,
    ...(ctx.scope.item !== undefined ? { item: ctx.scope.item } : {}),
    ...extra,
  };
}

/** A setting's value: worked out when it is a formula, as written otherwise. */
export async function resolveValue(
  value: Value | undefined,
  ctx: StepContext,
  extra?: Record<string, unknown>,
): Promise<unknown> {
  if (isExpression(value)) return ctx.services.evaluate(value.expr, scopeOf(ctx, extra));
  return value;
}

/** Every value of a map of settings, worked out. */
export async function resolveValues(
  values: Record<string, Value> | undefined,
  ctx: StepContext,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    const resolved = await resolveValue(value, ctx);
    if (resolved !== undefined) out[key] = resolved;
  }
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isQuantity(value: unknown): value is { value: number; unit: string } {
  return (
    isRecord(value) &&
    typeof value.value === 'number' &&
    typeof value.unit === 'string' &&
    Object.keys(value).length === 2
  );
}

/** Whether a value carries the AI-generated mark anywhere inside it. */
export function carriesAiMark(value: unknown, depth = 0): boolean {
  if (depth > 50 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => carriesAiMark(v, depth + 1));
  if (Object.hasOwn(value, AI_GENERATED_KEY)) return true;
  return Object.values(value).some((v) => carriesAiMark(v, depth + 1));
}

function textOf(value: unknown, depth: number): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (depth > 5) return JSON.stringify(value);
  if (isQuantity(value)) return `${value.value} ${value.unit}`;
  if (Array.isArray(value)) {
    const parts = value.map((v) => textOf(v, depth + 1));
    return parts.every((p) => !p.includes('\n')) ? parts.join(', ') : parts.join('\n');
  }
  if (isRecord(value))
    return Object.entries(value)
      .filter(([key]) => key !== AI_GENERATED_KEY)
      .map(([key, v]) => `${key}: ${textOf(v, depth + 1)}`)
      .join('\n');
  return '';
}

/**
 * A value as plain text for a message, subject or email: text as it is, numbers and yes/no as
 * written, a quantity as "1200 GBP", a list joined, a record one "key: value" line each. The
 * AI-generated mark itself is left out.
 */
export function asText(value: unknown): string {
  return textOf(value, 0).trim();
}

/**
 * Whether a condition holds. Yes holds; no, empty and missing do not. Anything else is
 * VALIDATION_FAILED: a condition must give yes or no.
 */
export function holds(value: unknown, field: string): boolean {
  if (value === true) return true;
  if (value === false || value === null || value === undefined) return false;
  throw validationError([
    {
      field,
      code: 'wrong-type',
      message: `This condition must give yes or no, but it gave ${describeValue(value)}.`,
    },
  ]);
}

/** A short description of a value, for messages. */
export function describeValue(value: unknown): string {
  if (value === null || value === undefined) return 'nothing';
  if (typeof value === 'string')
    return `the text "${value.length > 60 ? `${value.slice(0, 57)}...` : value}"`;
  if (typeof value === 'number') return `the number ${value}`;
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return `a list of ${value.length}`;
  return 'a record';
}

const KIND_WORDS: Record<ValueKind, string> = {
  number: 'a number',
  quantity: 'a quantity with a unit',
  text: 'text',
  date: 'a date',
  boolean: 'yes or no',
  table: 'a table',
  list: 'a list',
  record: 'a record',
  document: 'a document',
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a value is of an automation spec value kind. */
export function isOfKind(value: unknown, kind: ValueKind): boolean {
  switch (kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'quantity':
      return isQuantity(value) && Number.isFinite(value.value);
    case 'text':
      return typeof value === 'string';
    case 'date':
      return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(value));
    case 'boolean':
      return typeof value === 'boolean';
    case 'table':
      return Array.isArray(value) && value.every(isRecord);
    case 'list':
      return Array.isArray(value);
    case 'record':
      return isRecord(value);
    case 'document':
      return typeof value === 'string' || isRecord(value);
  }
}

/** Throws VALIDATION_FAILED unless the value is of the kind the step says it gives. */
export function requireKind(value: unknown, kind: ValueKind, field: string): void {
  if (isOfKind(value, kind)) return;
  throw validationError([
    {
      field,
      code: 'wrong-type',
      message: `This step should give ${KIND_WORDS[kind]}, but it gave ${describeValue(value)}.`,
    },
  ]);
}
