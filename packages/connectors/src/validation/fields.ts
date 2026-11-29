/**
 * Validation of data crossing the connector boundary: tool inputs before a call, tool outputs after
 * it, and output that a tool imports as entries. All of it goes through the ontology: the metamodel
 * compiled schema, the type registry's units and industries, and validateEntry for imported
 * entries. Issues are standard issues with field paths.
 */
import {
  compileEntrySchema,
  validationError,
  type FieldDefinition,
  type ToolDefinition,
  type TypeRef,
  type ValidationIssue,
} from '@playbook/contracts';
import {
  mapAjvErrors,
  validateEntry,
  type ResolveEntry,
  type TypeRegistry,
} from '@playbook/ontology';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { connectorAjv } from './ajv.js';

const CACHE_LIMIT = 500;
const validators = new Map<string, ValidateFunction>();

function validatorFor(
  registry: TypeRegistry,
  fields: readonly FieldDefinition[],
): ValidateFunction {
  const schema = compileEntrySchema(
    {
      id: 'connector.tool-data',
      version: 1,
      label: 'Tool data',
      pluralLabel: 'Tool data',
      description: 'Data passed to or returned by a connector tool.',
      category: 'company',
      sharingClass: 'company-private',
      allowedIn: ['brain'],
      titleField: '',
      fields: [...fields],
    },
    { units: registry.units, industries: registry.industries },
  );
  delete schema.$id;
  const key = JSON.stringify(schema);
  let validate = validators.get(key);
  if (!validate) {
    validate = connectorAjv().compile(schema);
    if (validators.size >= CACHE_LIMIT) validators.clear();
    validators.set(key, validate);
  }
  return validate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Every issue with `data` against a tool's fields (metamodel field kinds, units and industries from
 * the registry). Empty when valid. References are checked for shape only: data from outside a
 * repository cannot point at an entry in it.
 */
export function validateFields(
  registry: TypeRegistry,
  fields: readonly FieldDefinition[],
  data: unknown,
): ValidationIssue[] {
  if (!isRecord(data))
    return [{ field: '', code: 'wrong-type', message: 'This is the wrong kind of value.' }];
  const validate = validatorFor(registry, fields);
  if (validate(data)) return [];
  return mapAjvErrors(validate.errors, data, fields, {
    dimensionLabels: registry.dimensionLabels(),
  });
}

/** validateFields, throwing VALIDATION_FAILED listing every issue. */
export function assertValidFields(
  registry: TypeRegistry,
  fields: readonly FieldDefinition[],
  data: unknown,
): asserts data is Record<string, unknown> {
  const issues = validateFields(registry, fields, data);
  if (issues.length > 0) throw validationError(issues);
}

/** Output of a tool with `imports`, checked and ready to be stored as entries of that type. */
export interface PreparedImport {
  typeRef: TypeRef;
  /** One entry's data per imported row, each valid against `typeRef`. */
  entries: Record<string, unknown>[];
}

/**
 * The rows a tool's output imports. When the output's only field is a list of groups, each row is
 * one entry; otherwise the whole output is one entry.
 */
function importRows(
  tool: ToolDefinition,
  output: Record<string, unknown>,
): { pointer: string; data: unknown }[] {
  const [only, ...others] = tool.output.fields;
  if (only && others.length === 0 && only.kind === 'group' && only.many) {
    const rows = output[only.key];
    return Array.isArray(rows)
      ? rows.map((data, i) => ({ pointer: `/${only.key}/${i}`, data }))
      : [];
  }
  return [{ pointer: '', data: output }];
}

/**
 * Checks a tool's output against the ontology type it imports (its latest version), so invalid
 * data is rejected before anything is stored. Throws VALIDATION_FAILED with every issue, each
 * path pointing into the tool's output.
 */
export async function prepareImport(
  registry: TypeRegistry,
  tool: ToolDefinition,
  output: Record<string, unknown>,
  options: { resolveEntry?: ResolveEntry } = {},
): Promise<PreparedImport> {
  const typeId = tool.imports;
  const type = typeId ? registry.latestType(typeId) : undefined;
  if (!typeId || !type)
    throw validationError([
      {
        field: '',
        code: 'invalid',
        message: `This app's data cannot be stored here: the kind of entry it imports (${typeId ?? 'none'}) is not recognised.`,
      },
    ]);
  const typeRef = { id: type.id, version: type.version };
  const resolveEntry = options.resolveEntry ?? (() => null);
  const issues: ValidationIssue[] = [];
  const entries: Record<string, unknown>[] = [];
  for (const row of importRows(tool, output)) {
    const found = await validateEntry(registry, typeRef, row.data, { resolveEntry });
    for (const issue of found) issues.push({ ...issue, field: `${row.pointer}${issue.field}` });
    if (found.length === 0) entries.push(row.data as Record<string, unknown>);
  }
  if (issues.length > 0) throw validationError(issues);
  return { typeRef, entries };
}
