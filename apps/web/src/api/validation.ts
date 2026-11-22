/**
 * Request checks against the C9 schemas, before any service is called, and the response shapes
 * the contract tests check against. Problems are C10 validation issues with a field path into
 * the request: /name for a body field, /limit for a query parameter.
 */
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { validationError, type ValidationIssue } from '@hub/contracts';
import { mapAjvErrors } from '@hub/ontology';
import { apiDocument, type ApiOperation, type Schema } from './openapi';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const DOCUMENT_ID = 'hub-api';

function newAjv(coerce: boolean): Ajv2020 {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    verbose: true,
    validateSchema: false,
    ...(coerce ? { coerceTypes: true } : {}),
  });
  addFormats(ajv);
  ajv.addFormat('binary', true);
  ajv.addSchema({ $id: DOCUMENT_ID, components: apiDocument().document.components });
  return ajv;
}

let plain: Ajv2020 | undefined;
let coercing: Ajv2020 | undefined;

/** Points local references (#/components/...) at the registered document. */
function anchored(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(anchored);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] =
      key === '$ref' && typeof inner === 'string' && inner.startsWith('#/')
        ? `${DOCUMENT_ID}${inner}`
        : anchored(inner);
  }
  return out;
}

const compiled = new Map<string, ValidateFunction>();

function validator(key: string, schema: Schema, coerce = false): ValidateFunction {
  const cacheKey = `${coerce ? 'c' : 'p'}:${key}`;
  let fn = compiled.get(cacheKey);
  if (!fn) {
    const ajv = coerce ? (coercing ??= newAjv(true)) : (plain ??= newAjv(false));
    fn = ajv.compile(anchored(schema) as Schema);
    compiled.set(cacheKey, fn);
  }
  return fn;
}

function issuesOf(fn: ValidateFunction, data: unknown, prefix = ''): ValidationIssue[] {
  return mapAjvErrors(fn.errors, data, []).map((issue) => ({
    ...issue,
    field: `${prefix}${issue.field}`,
  }));
}

/**
 * The path and query parameters, checked and converted to their types (integers, booleans).
 * Unknown query parameters are left out. Throws VALIDATION_FAILED listing every problem.
 */
export function checkParameters(
  operation: ApiOperation,
  pathParameters: Record<string, string>,
  query: URLSearchParams,
  formatNotApplied: readonly string[] = [],
): { path: Record<string, unknown>; query: Record<string, unknown> } {
  const schemaOf = (p: { name: string; schema?: Schema }): Schema => {
    if (!formatNotApplied.includes(p.name) || !p.schema) return p.schema ?? {};
    const { format: _format, ...rest } = p.schema;
    return rest;
  };
  const issues: ValidationIssue[] = [];
  const out = { path: {} as Record<string, unknown>, query: {} as Record<string, unknown> };
  for (const where of ['path', 'query'] as const) {
    const parameters = operation.parameters.filter((p) => p.in === where);
    if (parameters.length === 0) continue;
    const data: Record<string, unknown> = {};
    for (const p of parameters) {
      const value = where === 'path' ? pathParameters[p.name] : (query.get(p.name) ?? undefined);
      if (value !== undefined) data[p.name] = value;
    }
    const schema: Schema = {
      type: 'object',
      properties: Object.fromEntries(parameters.map((p) => [p.name, schemaOf(p)])),
      required: parameters.filter((p) => p.required).map((p) => p.name),
    };
    const fn = validator(`${operation.operationId}:${where}`, schema, true);
    if (!fn(data)) issues.push(...issuesOf(fn, data));
    // Defaults from the schema (limit 50) are not applied: services keep their own.
    out[where] = data;
  }
  if (issues.length > 0) throw validationError(issues);
  return out;
}

/** A JSON body, checked against the operation's request schema. */
export function checkJsonBody(operation: ApiOperation, body: unknown): void {
  if (!operation.body) return;
  const fn = validator(`${operation.operationId}:body`, operation.body.schema);
  if (!fn(body)) throw validationError(issuesOf(fn, body));
}

/** Whether a response body matches the schema documented for its status (contract tests). */
export function responseIssues(
  operation: ApiOperation,
  status: number,
  body: unknown,
): ValidationIssue[] | null {
  if (!operation.responses.has(status)) return null;
  const schema = operation.responses.get(status);
  if (!schema) return [];
  const fn = validator(`${operation.operationId}:response:${status}`, schema);
  return fn(body) ? [] : issuesOf(fn, body);
}
