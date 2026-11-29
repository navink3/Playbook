/** Entry validation: the compiled type check, reference checks and concrete automation checks. */
import {
  PATTERNS,
  validationError,
  type FieldDefinition,
  type TypeRef,
  type ValidationIssue,
} from '@playbook/contracts';
import { escapeSegment, issueMessage, makeIssue, mapAjvErrors } from './issues.js';
import type { TypeRegistry } from './registry.js';

/** What the caller knows about an entry a reference points at. */
export interface ResolvedEntry {
  typeId: string;
  typeVersion?: number;
}

/**
 * Looks up an entry, in the same repository version as the entry being checked, by id. Returns
 * null or undefined when there is no such entry, or when the caller may not see it.
 */
export type ResolveEntry = (
  entryId: string,
) => Promise<ResolvedEntry | null | undefined> | ResolvedEntry | null | undefined;

export interface ValidateEntryOptions {
  resolveEntry: ResolveEntry;
}

const UUID = new RegExp(PATTERNS.uuid);

interface Found {
  pointer: string;
  field: FieldDefinition;
  value: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every present value of the given field kinds, with its pointer, through lists and groups. */
function collect(
  fields: readonly FieldDefinition[],
  data: unknown,
  pointer: string,
  kinds: ReadonlySet<FieldDefinition['kind']>,
  out: Found[],
): void {
  if (!isRecord(data)) return;
  for (const field of fields) {
    const raw = data[field.key];
    if (raw === undefined) continue;
    const base = `${pointer}/${escapeSegment(field.key)}`;
    const items: [string, unknown][] = field.many
      ? Array.isArray(raw)
        ? raw.map((v, i) => [`${base}/${i}`, v])
        : []
      : [[base, raw]];
    for (const [p, v] of items) {
      if (field.kind === 'group') collect(field.fields, v, p, kinds, out);
      else if (kinds.has(field.kind)) out.push({ pointer: p, field, value: v });
    }
  }
}

/** Pointers of every requirement binding inside an automation spec value. */
function requirementBindings(value: unknown, pointer: string, out: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => requirementBindings(v, `${pointer}/${i}`, out));
    return;
  }
  if (!isRecord(value)) return;
  if (value.kind === 'requirement' && typeof value.entryId === 'string') out.push(pointer);
  for (const [key, child] of Object.entries(value))
    requirementBindings(child, `${pointer}/${escapeSegment(key)}`, out);
}

function targetLabels(registry: TypeRegistry, targetTypes: readonly string[]): string {
  return targetTypes.map((id) => registry.latestType(id)?.label ?? id).join(', ');
}

/**
 * Checks an entry's data against its exact type version. Returns every issue, each with a field
 * path, an issue code and a plain-language message naming the field; empty when the data is valid.
 * References are checked through `resolveEntry`: they must point at an existing entry of one of
 * the field's target types. Concrete automation specs must not contain requirement bindings.
 */
export async function validateEntry(
  registry: TypeRegistry,
  typeRef: TypeRef,
  data: unknown,
  options: ValidateEntryOptions,
): Promise<ValidationIssue[]> {
  const def = registry.getType(typeRef);
  const validate = registry.entryValidator(typeRef);
  if (!def || !validate)
    return [
      {
        field: '',
        code: 'invalid',
        message: issueMessage(
          '',
          'invalid',
          `This kind of entry is not recognised (${typeRef.id}, version ${typeRef.version}).`,
        ),
      },
    ];

  const issues = validate(data)
    ? []
    : mapAjvErrors(validate.errors, data, def.fields, {
        dimensionLabels: registry.dimensionLabels(),
      });
  const flagged = new Set(issues.map((i) => i.field));
  const hasIssueWithin = (pointer: string) =>
    [...flagged].some((f) => f === pointer || f.startsWith(`${pointer}/`));

  const found: Found[] = [];
  collect(def.fields, data, '', new Set(['reference', 'automationSpec']), found);

  const references: (Found & { entryId: string })[] = [];
  for (const item of found) {
    if (item.field.kind === 'reference') {
      const entryId = isRecord(item.value) ? item.value.entryId : undefined;
      if (typeof entryId === 'string' && UUID.test(entryId) && !hasIssueWithin(item.pointer))
        references.push({ ...item, entryId });
    } else if (item.field.kind === 'automationSpec' && item.field.mode === 'concrete') {
      const pointers: string[] = [];
      requirementBindings(item.value, item.pointer, pointers);
      for (const p of pointers)
        issues.push(
          makeIssue(
            def.fields,
            p,
            'invalid',
            'A company automation cannot use a playbook data requirement. Link it to your company data first.',
          ),
        );
    }
  }

  const ids = [...new Set(references.map((r) => r.entryId))];
  const resolved = new Map(
    await Promise.all(
      ids.map(async (id) => [id, (await options.resolveEntry(id)) ?? null] as const),
    ),
  );
  for (const ref of references) {
    if (ref.field.kind !== 'reference') continue;
    const target = resolved.get(ref.entryId);
    const anyType = ref.field.targetTypes.includes('*');
    if (!target) issues.push(makeIssue(def.fields, ref.pointer, 'invalid-reference'));
    else if (!anyType && !ref.field.targetTypes.includes(target.typeId))
      issues.push(
        makeIssue(
          def.fields,
          ref.pointer,
          'invalid-reference',
          `It must point at one of: ${targetLabels(registry, ref.field.targetTypes)}.`,
        ),
      );
  }
  return issues;
}

/** validateEntry, throwing VALIDATION_FAILED with every issue when the data is not valid. */
export async function assertValidEntry(
  registry: TypeRegistry,
  typeRef: TypeRef,
  data: unknown,
  options: ValidateEntryOptions,
): Promise<void> {
  const issues = await validateEntry(registry, typeRef, data, options);
  if (issues.length > 0) throw validationError(issues);
}
