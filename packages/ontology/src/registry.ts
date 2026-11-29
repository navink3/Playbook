/**
 * The type registry: entry type versions, units and industries held as data. Pure, with no
 * Database. Registered type versions are frozen and never replaced.
 */
import type { Ajv2020, ValidateFunction } from 'ajv/dist/2020.js';
import {
  PlaybookError,
  METAMODEL_SCHEMA_ID,
  compileEntrySchema,
  lintTypeDefinition,
  validationError,
  type EntryTypeDefinition,
  type IndustryList,
  type TypeRef,
  type UnitsRegistry,
  type ValidationIssue,
} from '@playbook/contracts';
import { createAjv } from './ajv.js';
import { issueMessage, locateField, describeLocation, makeIssue, mapAjvErrors } from './issues.js';
import type { LabelledField } from './issues.js';

/** Ids starting with this are base types, loaded from the contracts by seedPlatformData. */
export const RESERVED_TYPE_PREFIX = 'hub.';

export interface TypeRegistryInput {
  types?: readonly EntryTypeDefinition[];
  units: UnitsRegistry;
  industries: IndustryList;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Labels for the parts of a type definition, so registration issues read in plain language. */
const FIELD_DEFINITION_LABELS: LabelledField[] = [
  { key: 'key', label: 'Key' },
  { key: 'label', label: 'Label' },
  { key: 'description', label: 'Description' },
  { key: 'kind', label: 'Kind' },
  { key: 'required', label: 'Required' },
  { key: 'many', label: 'List' },
  { key: 'maxItems', label: 'Most items' },
  { key: 'options', label: 'Options', many: true },
  { key: 'targetTypes', label: 'Points at', many: true },
  { key: 'dimension', label: 'Dimension' },
  { key: 'mode', label: 'Mode' },
];
const NESTED_FIELDS: LabelledField = { key: 'fields', label: 'Fields', many: true };
NESTED_FIELDS.fields = [...FIELD_DEFINITION_LABELS, NESTED_FIELDS];

const DEFINITION_LABELS: readonly LabelledField[] = [
  { key: 'id', label: 'Type id' },
  { key: 'version', label: 'Version' },
  { key: 'label', label: 'Name' },
  { key: 'pluralLabel', label: 'Plural name' },
  { key: 'description', label: 'Description' },
  { key: 'category', label: 'Category' },
  { key: 'sharingClass', label: 'Sharing class' },
  { key: 'allowedIn', label: 'Where it can be used', many: true },
  { key: 'titleField', label: 'Title field' },
  { key: 'singleton', label: 'One per repository' },
  { key: 'status', label: 'Status' },
  NESTED_FIELDS,
];

function refKey(ref: TypeRef): string {
  return `${ref.id}@${ref.version}`;
}

export class TypeRegistry {
  readonly units: UnitsRegistry;
  readonly industries: IndustryList;
  private readonly versionsById = new Map<string, Map<number, EntryTypeDefinition>>();
  private readonly validators = new Map<string, ValidateFunction>();
  private ajvInstance: Ajv2020 | undefined;

  /** Builds a registry from data already checked (base types, or rows loaded from the database). */
  constructor(input: TypeRegistryInput) {
    this.units = deepFreeze(structuredClone(input.units));
    this.industries = deepFreeze(structuredClone(input.industries));
    for (const def of input.types ?? []) this.store(def);
  }

  private store(def: EntryTypeDefinition): EntryTypeDefinition {
    let versions = this.versionsById.get(def.id);
    if (!versions) {
      versions = new Map();
      this.versionsById.set(def.id, versions);
    }
    if (versions.has(def.version))
      throw new PlaybookError('INTERNAL', {
        message: `Entry type ${def.id} version ${def.version} was given twice.`,
      });
    const frozen = deepFreeze(structuredClone(def));
    versions.set(def.version, frozen);
    return frozen;
  }

  /** @internal The registry's Ajv instance, created on first use. */
  get ajv(): Ajv2020 {
    this.ajvInstance ??= createAjv();
    return this.ajvInstance;
  }

  /** The exact type version, if registered. */
  getType(ref: TypeRef): EntryTypeDefinition | undefined {
    return this.versionsById.get(ref.id)?.get(ref.version);
  }

  /** The exact type version, or NOT_FOUND. */
  requireType(ref: TypeRef): EntryTypeDefinition {
    const def = this.getType(ref);
    if (!def)
      throw new PlaybookError('NOT_FOUND', { details: { typeId: ref.id, version: ref.version } });
    return def;
  }

  /** The highest registered version of a type id. */
  latestType(id: string): EntryTypeDefinition | undefined {
    const versions = this.versionsById.get(id);
    if (!versions) return undefined;
    return versions.get(Math.max(...versions.keys()));
  }

  /** Registered version numbers of a type id, lowest first. */
  typeVersions(id: string): number[] {
    return [...(this.versionsById.get(id)?.keys() ?? [])].sort((a, b) => a - b);
  }

  hasTypeId(id: string): boolean {
    return this.versionsById.has(id);
  }

  typeIds(): string[] {
    return [...this.versionsById.keys()].sort();
  }

  /** Every registered type version. */
  listTypes(): EntryTypeDefinition[] {
    return this.typeIds().flatMap((id) =>
      this.typeVersions(id).map((v) => this.getType({ id, version: v })!),
    );
  }

  /** The highest version of every type id. */
  latestTypes(): EntryTypeDefinition[] {
    return this.typeIds().map((id) => this.latestType(id)!);
  }

  /** Labels of the unit dimensions, for messages. */
  dimensionLabels(): Map<string, string> {
    return new Map(this.units.dimensions.map((d) => [d.id, d.label]));
  }

  /**
   * Every reason the definition cannot be registered: the metamodel, lintTypeDefinition, a reserved
   * id, a version that is not new and higher, or a sharing class that differs from earlier
   * versions. Empty when it can be registered.
   */
  checkDefinition(definition: unknown): ValidationIssue[] {
    const metamodel = this.ajv.getSchema(METAMODEL_SCHEMA_ID);
    if (!metamodel) throw new PlaybookError('INTERNAL');
    if (!metamodel(definition))
      return mapAjvErrors(metamodel.errors, definition, DEFINITION_LABELS);

    const def = definition as EntryTypeDefinition;
    const issues: ValidationIssue[] = [];
    const add = (field: string, code: ValidationIssue['code'], hint?: string) =>
      issues.push(makeIssue(DEFINITION_LABELS, field, code, hint));

    if (def.id.startsWith(RESERVED_TYPE_PREFIX))
      add(
        '/id',
        'invalid',
        `Ids starting with "${RESERVED_TYPE_PREFIX}" are kept for Playbook base types.`,
      );

    const versions = this.typeVersions(def.id);
    const latest = versions.at(-1);
    if (versions.includes(def.version))
      add(
        '/version',
        'not-unique',
        `Version ${def.version} of this type already exists and cannot be changed. Publish version ${(latest ?? 0) + 1} instead.`,
      );
    else if (latest !== undefined && def.version < latest)
      add('/version', 'out-of-range', `It must be higher than the latest version, ${latest}.`);

    const previous = this.latestType(def.id);
    if (previous && previous.sharingClass !== def.sharingClass)
      add(
        '/sharingClass',
        'invalid',
        `Earlier versions are "${previous.sharingClass}". A new version cannot change who it may be shared with.`,
      );

    const knownTypeIds = new Set([...this.versionsById.keys(), def.id]);
    for (const lint of lintTypeDefinition(def, {
      units: this.units,
      industries: this.industries,
      knownTypeIds,
    })) {
      // Lint paths are "/titleField", "/allowedIn", or a field's key path such as "/steps/name".
      const onDefinition = lint.path === '/titleField' || lint.path === '/allowedIn';
      const subject = describeLocation(
        locateField(onDefinition ? DEFINITION_LABELS : def.fields, lint.path),
      );
      issues.push({
        field: lint.path,
        code: 'invalid',
        message: issueMessage(subject, 'invalid', lint.message),
      });
    }

    if (issues.length === 0) {
      try {
        this.ajv.compile(this.entrySchemaWithoutId(def));
      } catch {
        issues.push({
          field: '',
          code: 'invalid',
          message: issueMessage('', 'invalid', 'Its entries could not be prepared for checking.'),
        });
      }
    }
    return issues;
  }

  /**
   * Registers a new type version, after every check in checkDefinition. Throws VALIDATION_FAILED
   * listing each problem. Returns the stored, frozen definition, usable for validation at once.
   */
  register(definition: unknown): EntryTypeDefinition {
    const issues = this.checkDefinition(definition);
    if (issues.length > 0) throw validationError(issues);
    return this.store(definition as EntryTypeDefinition);
  }

  private entrySchemaWithoutId(def: EntryTypeDefinition): Record<string, unknown> {
    const schema = compileEntrySchema(def, { units: this.units, industries: this.industries });
    delete schema.$id;
    return schema;
  }

  /** @internal The compiled check for a type version's entry data. */
  entryValidator(ref: TypeRef): ValidateFunction | undefined {
    const key = refKey(ref);
    const cached = this.validators.get(key);
    if (cached) return cached;
    const def = this.getType(ref);
    if (!def) return undefined;
    const validate = this.ajv.compile(this.entrySchemaWithoutId(def));
    this.validators.set(key, validate);
    return validate;
  }
}
