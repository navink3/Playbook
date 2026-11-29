/**
 * Service input validation: a JSON Schema (validated with Ajv, draft 2020-12) or a parse function.
 * Either way a bad input is VALIDATION_FAILED listing every issue with its field path.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { validationError } from '@playbook/contracts';
import { mapAjvErrors } from '@playbook/ontology';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;

/** Turns raw input into the service's input, or throws VALIDATION_FAILED. */
export type InputParser<I> = (raw: unknown) => I;

/** A JSON Schema object describing a service's input. */
export type InputSchema = Readonly<Record<string, unknown>>;

let ajv: Ajv2020 | undefined;
function sharedAjv(): Ajv2020 {
  if (!ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, verbose: true });
    addFormats(ajv);
  }
  return ajv;
}

/** A parse function from a JSON Schema. Compiled once; bad input throws VALIDATION_FAILED. */
export function inputSchema<I>(schema: InputSchema): InputParser<I> {
  const validate = sharedAjv().compile(schema as Record<string, unknown>);
  return (raw: unknown): I => {
    if (validate(raw)) return raw as I;
    const issues = mapAjvErrors(validate.errors, raw, []);
    throw validationError(
      issues.length > 0 ? issues : [{ field: '', code: 'invalid', message: 'This is not valid.' }],
    );
  };
}

/** The parse function for a definition's input: itself, or compiled from a JSON Schema. */
export function toParser<I>(input: InputParser<I> | InputSchema): InputParser<I> {
  return typeof input === 'function' ? input : inputSchema<I>(input);
}
