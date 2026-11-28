/**
 * Metamodel Ontology metamodel.
 *
 * An entry type is data: a definition listing labelled, typed fields. Every entry in every
 * repository is validated against the exact type version it records. `compileEntrySchema` is the
 * normative mapping from a type definition to the JSON Schema its entries must satisfy; the
 * ontology engine uses it and adds the registry, reference checks and error messages.
 */

export const CONTRACT_VERSION_ONTOLOGY = '1.0.0';

export const SCHEMA_BASE = 'https://schemas.hub.local';
export const METAMODEL_SCHEMA_ID = `${SCHEMA_BASE}/ontology/metamodel.schema.json`;
export const AUTOMATION_SPEC_SCHEMA_ID = `${SCHEMA_BASE}/automation/spec.schema.json`;

/** Repository kinds. Declared here because types state where they may be used. */
export const REPOSITORY_KINDS = ['knowledge', 'brain', 'industry'] as const;
export type RepositoryKind = (typeof REPOSITORY_KINDS)[number];

/**
 * knowledge: reusable expertise. Copied by forks, may be contributed back, may be public.
 * company-private: a company's own facts, data links and automations. Never copied by a fork,
 * never contributed back, never visible outside the owning organisation.
 */
export const SHARING_CLASSES = ['knowledge', 'company-private'] as const;
export type SharingClass = (typeof SHARING_CLASSES)[number];

/** Groups types on screen. Has no effect on validation. */
export const TYPE_CATEGORIES = [
  'knowledge',
  'industry',
  'adaptation',
  'automation',
  'company',
] as const;
export type TypeCategory = (typeof TYPE_CATEGORIES)[number];

export const FIELD_KINDS = [
  'text',
  'richText',
  'number',
  'boolean',
  'date',
  'datetime',
  'choice',
  'quantity',
  'unit',
  'industry',
  'reference',
  'dataSource',
  'file',
  'formula',
  'automationSpec',
  'group',
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export const DATA_SOURCE_KINDS = ['brain-entry', 'dataset-column', 'connector-tool'] as const;
export type DataSourceKind = (typeof DATA_SOURCE_KINDS)[number];

/** Patterns shared by schemas and services. */
export const PATTERNS = {
  typeId: '^[a-z][a-z0-9]*(\\.[a-z][a-z0-9-]*)+$',
  fieldKey: '^[a-z][a-zA-Z0-9]*$',
  choiceValue: '^[a-z0-9][a-z0-9-]*$',
  unitCode: '^[A-Za-z0-9][A-Za-z0-9_.-]*$',
  industryCode: '^[a-z][a-z0-9-]*(\\.[a-z][a-z0-9-]*)*$',
  uuid: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
} as const;

export const LIMITS = {
  fieldsPerType: 100,
  groupDepth: 3,
  textMaxLengthDefault: 500,
  textMaxLengthCeiling: 5_000,
  richTextMaxLengthDefault: 50_000,
  richTextMaxLengthCeiling: 200_000,
  formulaMaxLength: 2_000,
  listMaxItemsDefault: 200,
  listMaxItemsCeiling: 1_000,
  labelMaxLength: 80,
  descriptionMaxLength: 1_000,
} as const;

interface FieldBase {
  /** Stable key, camelCase. Never changes once a type version is published. */
  key: string;
  /** Shown to people. Plain language. */
  label: string;
  /** Explains the field to authors; also given to the AI. */
  description?: string;
  /** A required field must be present and non-empty. Absent means empty; null is never valid. */
  required?: boolean;
  /** The value is a list of this field's kind. */
  many?: boolean;
  /** Only with `many`. Defaults to LIMITS.listMaxItemsDefault. */
  maxItems?: number;
}

export interface TextField extends FieldBase {
  kind: 'text';
  maxLength?: number;
  multiline?: boolean;
}
/** Markdown. */
export interface RichTextField extends FieldBase {
  kind: 'richText';
  maxLength?: number;
}
export interface NumberField extends FieldBase {
  kind: 'number';
  integer?: boolean;
  minimum?: number;
  maximum?: number;
}
export interface BooleanField extends FieldBase {
  kind: 'boolean';
}
/** ISO 8601 calendar date, YYYY-MM-DD. */
export interface DateField extends FieldBase {
  kind: 'date';
}
/** ISO 8601 date and time with offset. */
export interface DateTimeField extends FieldBase {
  kind: 'datetime';
}
export interface ChoiceOption {
  value: string;
  label: string;
  description?: string;
}
export interface ChoiceField extends FieldBase {
  kind: 'choice';
  options: ChoiceOption[];
}
/** A number with a unit from the units registry. `dimension` restricts the allowed units. */
export interface QuantityField extends FieldBase {
  kind: 'quantity';
  dimension?: string;
  minimum?: number;
  maximum?: number;
}
/** A unit code from the units registry. */
export interface UnitField extends FieldBase {
  kind: 'unit';
  dimension?: string;
}
/** An industry code from the industry list. */
export interface IndustryField extends FieldBase {
  kind: 'industry';
}
/** Points at another entry in the same repository. `targetTypes` may be ['*']. */
export interface ReferenceField extends FieldBase {
  kind: 'reference';
  targetTypes: string[];
}
/** Points at company data outside the repository. Allowed only in company-private types. */
export interface DataSourceField extends FieldBase {
  kind: 'dataSource';
  sources?: DataSourceKind[];
}
export interface FileField extends FieldBase {
  kind: 'file';
  mediaTypes?: string[];
}
/** A JSONata expression. Evaluated only by the automation formula sandbox. */
export interface FormulaField extends FieldBase {
  kind: 'formula';
}
/**
 * An automation spec. `template`: may contain requirement bindings (recipes in playbooks).
 * `concrete`: every binding resolved to company data (company-private automations).
 */
export interface AutomationSpecField extends FieldBase {
  kind: 'automationSpec';
  mode: 'template' | 'concrete';
}
/** A nested set of fields. With `many`, a list of rows. Nesting is limited to LIMITS.groupDepth. */
export interface GroupField extends FieldBase {
  kind: 'group';
  fields: FieldDefinition[];
}

export type FieldDefinition =
  | TextField
  | RichTextField
  | NumberField
  | BooleanField
  | DateField
  | DateTimeField
  | ChoiceField
  | QuantityField
  | UnitField
  | IndustryField
  | ReferenceField
  | DataSourceField
  | FileField
  | FormulaField
  | AutomationSpecField
  | GroupField;

export type TypeStatus = 'active' | 'deprecated';

export interface EntryTypeDefinition {
  /** Namespaced, e.g. `hub.decision-rule`. `hub.` is reserved for base types. */
  id: string;
  /** Starts at 1. A published version never changes; changes publish a new version. */
  version: number;
  label: string;
  pluralLabel: string;
  description: string;
  category: TypeCategory;
  sharingClass: SharingClass;
  /** Repository kinds this type may be used in. */
  allowedIn: RepositoryKind[];
  /** Key of a required top-level text field used as the entry's title. */
  titleField: string;
  /** At most one entry of this type per repository. */
  singleton?: boolean;
  status?: TypeStatus;
  fields: FieldDefinition[];
}

/** Value shapes for the structured field kinds. */
export interface QuantityValue {
  value: number;
  unit: string;
}
export interface ReferenceValue {
  entryId: string;
}
export type DataSourceValue =
  | { kind: 'brain-entry'; entryId: string; field?: string }
  | { kind: 'dataset-column'; datasetId: string; column: string }
  | { kind: 'connector-tool'; connectionId: string; toolId: string; outputPath?: string };
export interface FileValue {
  fileId: string;
  name: string;
  mediaType: string;
}

/** An entry as stored in a repository version. `id` is stable across versions and forks. */
export interface Entry<D extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  typeId: string;
  typeVersion: number;
  data: D;
}

export interface TypeRef {
  id: string;
  version: number;
}

/** units.json */
export interface UnitsRegistry {
  dimensions: { id: string; label: string; description?: string }[];
  units: { code: string; dimension: string; label: string; symbol?: string }[];
}

/** industries.json */
export interface IndustryList {
  industries: { code: string; label: string; parent?: string; description?: string }[];
}

export interface CompileContext {
  units: UnitsRegistry;
  industries: IndustryList;
}

type JsonSchema = Record<string, unknown>;

const UUID_SCHEMA: JsonSchema = { type: 'string', pattern: PATTERNS.uuid };

function unitCodes(units: UnitsRegistry, dimension: string | undefined): string[] {
  return units.units.filter((u) => !dimension || u.dimension === dimension).map((u) => u.code);
}

function compileSingle(field: FieldDefinition, ctx: CompileContext): JsonSchema {
  switch (field.kind) {
    case 'text':
      return {
        type: 'string',
        minLength: 1,
        maxLength: field.maxLength ?? LIMITS.textMaxLengthDefault,
      };
    case 'richText':
      return {
        type: 'string',
        minLength: 1,
        maxLength: field.maxLength ?? LIMITS.richTextMaxLengthDefault,
      };
    case 'number': {
      const s: JsonSchema = { type: field.integer ? 'integer' : 'number' };
      if (field.minimum !== undefined) s.minimum = field.minimum;
      if (field.maximum !== undefined) s.maximum = field.maximum;
      return s;
    }
    case 'boolean':
      return { type: 'boolean' };
    case 'date':
      return { type: 'string', format: 'date' };
    case 'datetime':
      return { type: 'string', format: 'date-time' };
    case 'choice':
      return { type: 'string', enum: field.options.map((o) => o.value) };
    case 'quantity': {
      const value: JsonSchema = { type: 'number' };
      if (field.minimum !== undefined) value.minimum = field.minimum;
      if (field.maximum !== undefined) value.maximum = field.maximum;
      return {
        type: 'object',
        additionalProperties: false,
        required: ['value', 'unit'],
        properties: {
          value,
          unit: { type: 'string', enum: unitCodes(ctx.units, field.dimension) },
        },
      };
    }
    case 'unit':
      return { type: 'string', enum: unitCodes(ctx.units, field.dimension) };
    case 'industry':
      return { type: 'string', enum: ctx.industries.industries.map((i) => i.code) };
    case 'reference':
      return {
        type: 'object',
        additionalProperties: false,
        required: ['entryId'],
        properties: { entryId: UUID_SCHEMA },
      };
    case 'dataSource': {
      const allowed = field.sources ?? [...DATA_SOURCE_KINDS];
      const variants: Record<DataSourceKind, JsonSchema> = {
        'brain-entry': {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'entryId'],
          properties: {
            kind: { const: 'brain-entry' },
            entryId: UUID_SCHEMA,
            field: { type: 'string', pattern: PATTERNS.fieldKey },
          },
        },
        'dataset-column': {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'datasetId', 'column'],
          properties: {
            kind: { const: 'dataset-column' },
            datasetId: UUID_SCHEMA,
            column: { type: 'string', minLength: 1, maxLength: 200 },
          },
        },
        'connector-tool': {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'connectionId', 'toolId'],
          properties: {
            kind: { const: 'connector-tool' },
            connectionId: UUID_SCHEMA,
            toolId: { type: 'string', minLength: 1, maxLength: 200 },
            outputPath: { type: 'string', maxLength: 500 },
          },
        },
      };
      return { oneOf: allowed.map((k) => variants[k]) };
    }
    case 'file':
      return {
        type: 'object',
        additionalProperties: false,
        required: ['fileId', 'name', 'mediaType'],
        properties: {
          fileId: UUID_SCHEMA,
          name: { type: 'string', minLength: 1, maxLength: 255 },
          mediaType: field.mediaTypes
            ? { type: 'string', enum: field.mediaTypes }
            : { type: 'string', minLength: 3, maxLength: 255 },
        },
      };
    case 'formula':
      return { type: 'string', minLength: 1, maxLength: LIMITS.formulaMaxLength };
    case 'automationSpec':
      return { $ref: AUTOMATION_SPEC_SCHEMA_ID };
    case 'group':
      return compileObject(field.fields, ctx);
  }
}

function compileField(field: FieldDefinition, ctx: CompileContext): JsonSchema {
  const single = compileSingle(field, ctx);
  if (!field.many) return single;
  return {
    type: 'array',
    items: single,
    minItems: field.required ? 1 : 0,
    maxItems: field.maxItems ?? LIMITS.listMaxItemsDefault,
  };
}

function compileObject(fields: FieldDefinition[], ctx: CompileContext): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const f of fields) properties[f.key] = compileField(f, ctx);
  return {
    type: 'object',
    additionalProperties: false,
    required: fields.filter((f) => f.required).map((f) => f.key),
    properties,
  };
}

/**
 * The JSON Schema (draft 2020-12) that an entry's `data` must satisfy for this type version.
 * Requires Ajv with ajv-formats and the automation spec automation spec schema registered. Not
 * covered here, and enforced by the ontology engine: that references point at existing entries of
 * an allowed type, and that `concrete` automation specs contain no requirement bindings.
 */
export function compileEntrySchema(def: EntryTypeDefinition, ctx: CompileContext): JsonSchema {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `${SCHEMA_BASE}/types/${def.id}/${def.version}`,
    title: def.label,
    ...compileObject(def.fields, ctx),
  };
}

export interface TypeLintIssue {
  path: string;
  message: string;
}

function walk(
  fields: FieldDefinition[],
  path: string,
  depth: number,
  visit: (f: FieldDefinition, path: string, depth: number) => void,
): void {
  for (const f of fields) {
    const p = `${path}/${f.key}`;
    visit(f, p, depth);
    if (f.kind === 'group') walk(f.fields, p, depth + 1, visit);
  }
}

/**
 * Rules a definition must meet beyond the metamodel schema. A definition with any issue cannot be
 * registered. `knownTypeIds` should include the definition's own id.
 */
export function lintTypeDefinition(
  def: EntryTypeDefinition,
  ctx: CompileContext & { knownTypeIds: ReadonlySet<string> },
): TypeLintIssue[] {
  const issues: TypeLintIssue[] = [];
  const dims = new Set(ctx.units.dimensions.map((d) => d.id));

  const title = def.fields.find((f) => f.key === def.titleField);
  if (!title)
    issues.push({ path: '/titleField', message: 'Title field is not one of the fields.' });
  else if (title.kind !== 'text' || !title.required || title.many)
    issues.push({
      path: '/titleField',
      message: 'Title field must be a required, single text field.',
    });

  if (def.sharingClass === 'company-private' && def.allowedIn.includes('industry'))
    issues.push({
      path: '/allowedIn',
      message: 'Company-private types cannot be used in industry packs.',
    });
  if (def.sharingClass === 'knowledge' && def.allowedIn.includes('brain'))
    issues.push({
      path: '/allowedIn',
      message: 'Knowledge types cannot be used in a Company Brain.',
    });

  const checkKeys = (fields: FieldDefinition[], path: string) => {
    const seen = new Set<string>();
    for (const f of fields) {
      if (seen.has(f.key))
        issues.push({ path: `${path}/${f.key}`, message: 'Duplicate field key.' });
      seen.add(f.key);
      if (f.kind === 'group') checkKeys(f.fields, `${path}/${f.key}`);
    }
  };
  checkKeys(def.fields, '');

  walk(def.fields, '', 1, (f, p, depth) => {
    if (f.maxItems !== undefined && !f.many)
      issues.push({ path: p, message: 'maxItems is allowed only on list fields.' });
    if (f.maxItems !== undefined && f.maxItems > LIMITS.listMaxItemsCeiling)
      issues.push({ path: p, message: `maxItems may not exceed ${LIMITS.listMaxItemsCeiling}.` });
    switch (f.kind) {
      case 'group':
        if (depth >= LIMITS.groupDepth)
          issues.push({ path: p, message: `Groups may nest at most ${LIMITS.groupDepth} levels.` });
        break;
      case 'quantity':
      case 'unit':
        if (f.dimension && !dims.has(f.dimension))
          issues.push({ path: p, message: `Unknown dimension "${f.dimension}".` });
        break;
      case 'reference':
        for (const t of f.targetTypes)
          if (t !== '*' && !ctx.knownTypeIds.has(t))
            issues.push({ path: p, message: `Unknown target type "${t}".` });
        break;
      case 'dataSource':
        if (def.sharingClass !== 'company-private')
          issues.push({
            path: p,
            message: 'Data source fields are allowed only in company-private types.',
          });
        break;
      case 'automationSpec':
        if (f.mode === 'concrete' && def.sharingClass !== 'company-private')
          issues.push({
            path: p,
            message: 'Concrete automation specs are allowed only in company-private types.',
          });
        break;
      case 'choice': {
        const values = f.options.map((o) => o.value);
        if (new Set(values).size !== values.length)
          issues.push({ path: p, message: 'Duplicate choice values.' });
        break;
      }
      case 'text':
        if (f.maxLength !== undefined && f.maxLength > LIMITS.textMaxLengthCeiling)
          issues.push({
            path: p,
            message: `Text maxLength may not exceed ${LIMITS.textMaxLengthCeiling}.`,
          });
        break;
      case 'richText':
        if (f.maxLength !== undefined && f.maxLength > LIMITS.richTextMaxLengthCeiling)
          issues.push({
            path: p,
            message: `Rich text maxLength may not exceed ${LIMITS.richTextMaxLengthCeiling}.`,
          });
        break;
      default:
        break;
    }
  });
  return issues;
}
