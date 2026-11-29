/**
 * Upload inputs carry the file's bytes next to ordinary fields. The ordinary fields are checked
 * with a JSON Schema; the bytes must be a Uint8Array (a Node Buffer is one).
 */
import { PlaybookError, validationError, type ValidationIssue } from '@playbook/contracts';
import { inputSchema, type InputParser, type InputSchema } from '../service/index.js';

/** A parser for `{ ...fields, bytes }`: the fields against `schema`, the bytes as binary. */
export function uploadInput<I extends { bytes: Uint8Array }>(
  schema: InputSchema & { properties: Record<string, unknown>; required?: readonly string[] },
): InputParser<I> {
  const parseFields = inputSchema<Omit<I, 'bytes'>>(schema);
  return (raw: unknown): I => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
      throw validationError([{ field: '', code: 'wrong-type', message: 'This is not valid.' }]);
    const { bytes, ...fields } = raw as Record<string, unknown>;
    const issues: ValidationIssue[] = [];
    if (!(bytes instanceof Uint8Array))
      issues.push({
        field: '/bytes',
        code: 'required',
        message: 'This is required. Choose a file to upload.',
      });
    let parsed: Omit<I, 'bytes'> | undefined;
    try {
      parsed = parseFields(fields);
    } catch (error) {
      if (!(error instanceof PlaybookError)) throw error;
      issues.push(...(error.details?.issues ?? []));
    }
    if (issues.length > 0 || !parsed) throw validationError(issues);
    return { ...parsed, bytes } as I;
  };
}

/** JSON Schema for a uuid string. */
export const UUID = { type: 'string', format: 'uuid' } as const;
