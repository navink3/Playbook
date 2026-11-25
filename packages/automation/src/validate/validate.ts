/**
 * The automation spec validator (C5, WP-26): no unsafe or malformed automation can be stored as
 * valid. A spec is checked against the C5 JSON Schema, then against every rule in
 * AUTOMATION_RULES. A company automation (concrete) is checked as an actor, against the app
 * actions their organisation has connected and allowed; a recipe template is checked without one.
 */
import { HubError, type Actor, type AutomationSpec } from '@hub/contracts';
import type { Database } from '@hub/db';
import { createBaseRegistry, loadRegistry, type TypeRegistry } from '@hub/ontology';
import type { SpecIssue } from './issues.js';
import { checkRules, freezeSpec, type ResolveBinding, type ValidatedStep } from './rules.js';
import { checkStructure } from './structure.js';
import { loadToolAccess, type ToolAccess } from './tools.js';

/** When a schedule next starts a run (change request 042). */
export { nextScheduledTime } from './next-run.js';

/** A spec that passed every check, with what the checks found. Frozen. */
export interface ValidatedSpec {
  readonly spec: AutomationSpec;
  readonly mode: 'template' | 'concrete';
  /** Every step by id, including those inside "For each item" steps. */
  readonly steps: ReadonlyMap<string, ValidatedStep>;
  /** Steps that need an approval before them, each covered on every path. */
  readonly consequentialStepIds: readonly string[];
}

export type SpecValidation =
  { ok: true; spec: ValidatedSpec; issues: [] } | { ok: false; issues: SpecIssue[] };

interface CommonOptions {
  /** The automation being checked, so it cannot be set to follow itself. */
  automationId?: string;
  /** Types, units and industries for AI task output fields. Defaults to the base types. */
  registry?: TypeRegistry;
  /** Checks that entries and datasets the spec names exist and may be used. */
  resolveBinding?: ResolveBinding;
}

export type ValidateSpecOptions =
  /** A recipe in a playbook: may hold requirement bindings; app actions are not checked. */
  | (CommonOptions & { mode: 'template' })
  /** A company automation: no requirement bindings; every app action usable by the organisation. */
  | (CommonOptions & { mode: 'concrete'; tools: ToolAccess });

let baseRegistry: TypeRegistry | undefined;

/** Every problem with a spec, or the validated spec. Never throws for a bad spec. */
export async function validateSpec(
  spec: unknown,
  options: ValidateSpecOptions,
): Promise<SpecValidation> {
  const structure = checkStructure(spec);
  if (structure.length > 0) return { ok: false, issues: structure };
  const valid = spec as AutomationSpec;
  const registry = options.registry ?? (baseRegistry ??= createBaseRegistry());
  const result = await checkRules(valid, {
    mode: options.mode,
    registry,
    ...(options.mode === 'concrete' ? { tools: options.tools } : {}),
    ...(options.automationId ? { automationId: options.automationId } : {}),
    ...(options.resolveBinding ? { resolveBinding: options.resolveBinding } : {}),
  });
  if (result.issues.length > 0) return { ok: false, issues: result.issues };
  const frozen = freezeSpec(valid);
  return {
    ok: true,
    issues: [],
    spec: Object.freeze({
      spec: frozen,
      mode: options.mode,
      steps: result.steps,
      consequentialStepIds: Object.freeze(
        [...result.steps.values()].filter((s) => s.risk === 'consequential').map((s) => s.step.id),
      ),
    }),
  };
}

export interface ValidateAsActorOptions {
  /** Defaults to concrete: a company automation. */
  mode?: 'template' | 'concrete';
  automationId?: string;
  resolveBinding?: ResolveBinding;
}

/**
 * Validates a spec as an actor: app actions are checked against the connections and grants of
 * the actor's organisation, as the actor may see them, and AI output fields against the types
 * registered in the database.
 */
export async function validateSpecAsActor(
  db: Database,
  actor: Actor,
  spec: unknown,
  options: ValidateAsActorOptions = {},
): Promise<SpecValidation> {
  const registry = await loadRegistry(db, actor);
  const common = {
    registry,
    ...(options.automationId ? { automationId: options.automationId } : {}),
    ...(options.resolveBinding ? { resolveBinding: options.resolveBinding } : {}),
  };
  if (options.mode === 'template') return validateSpec(spec, { ...common, mode: 'template' });
  const tools = await loadToolAccess(db, actor);
  return validateSpec(spec, { ...common, mode: 'concrete', tools });
}

/** The error for a spec with problems: AUTOMATION_INVALID listing every issue. */
export function specInvalidError(issues: readonly SpecIssue[]): HubError {
  const first = issues[0];
  return new HubError('AUTOMATION_INVALID', {
    ...(issues.length === 1 && first ? { field: first.field } : {}),
    details: { issues: [...issues] },
  });
}

/** The validated spec, or AUTOMATION_INVALID listing every issue. */
export function requireValidSpec(validation: SpecValidation): ValidatedSpec {
  if (validation.ok) return validation.spec;
  throw specInvalidError(validation.issues);
}

/** The C9 ValidationResult shape (validateAutomation): whether it is valid, and every issue. */
export function validationResultForApi(validation: SpecValidation): {
  valid: boolean;
  issues: { rule: string; stepId?: string; message: string; field: string; code: string }[];
} {
  return {
    valid: validation.ok,
    issues: validation.issues.map((i) => ({
      rule: i.rule,
      ...(i.stepId ? { stepId: i.stepId } : {}),
      message: i.message,
      field: i.field,
      code: i.code,
    })),
  };
}
