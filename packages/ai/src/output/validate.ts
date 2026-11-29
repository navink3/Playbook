/**
 * Validating AI output against the caller's JSON Schema (Ajv, draft 2020-12). Output that fails
 * is never returned: generateStructured retries once with the problems, then refuses.
 */
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { PlaybookError, validationError, type ValidationIssue } from '@playbook/contracts';
import { mapAjvErrors } from '@playbook/ontology';
import type { OutputSchema } from '../provider/types.js';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;

let ajv: Ajv2020 | undefined;
function sharedAjv(): Ajv2020 {
  if (!ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, verbose: true });
    addFormats(ajv);
  }
  return ajv;
}

const MAX_CACHED = 200;
const compiled = new Map<string, ValidateFunction>();

/**
 * Compiles an output schema (cached). Throws VALIDATION_FAILED at /outputSchema when it is not a
 * usable JSON Schema with an object at its root.
 */
export function compileOutputSchema(schema: unknown): ValidateFunction {
  const invalid = (message: string) =>
    validationError([{ field: '/outputSchema', code: 'invalid', message }]);
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema))
    throw invalid('The output format must be an object.');
  if ((schema as { type?: unknown }).type !== 'object')
    throw invalid('The output format must describe an object.');
  const key = JSON.stringify(schema);
  const hit = compiled.get(key);
  if (hit) return hit;
  let validate: ValidateFunction;
  try {
    validate = sharedAjv().compile(structuredClone(schema) as OutputSchema);
  } catch (error) {
    throw new PlaybookError('VALIDATION_FAILED', {
      field: '/outputSchema',
      details: {
        issues: [
          { field: '/outputSchema', code: 'invalid', message: 'The output format is not valid.' },
        ],
      },
      cause: error,
    });
  }
  if (compiled.size >= MAX_CACHED) compiled.delete(compiled.keys().next().value!);
  compiled.set(key, validate);
  return validate;
}

export type OutputCheck<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

/** Parses an answer as JSON and validates it. Never returns a value that failed. */
export function checkOutput<T>(validate: ValidateFunction, text: string): OutputCheck<T> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {
      ok: false,
      issues: [
        {
          field: '',
          code: 'invalid-format',
          message: 'The answer was not in the required format.',
        },
      ],
    };
  }
  if (validate(value)) return { ok: true, value: value as T };
  const issues = mapAjvErrors(validate.errors, value, []);
  return {
    ok: false,
    issues:
      issues.length > 0 ? issues : [{ field: '', code: 'invalid', message: 'This is not valid.' }],
  };
}
