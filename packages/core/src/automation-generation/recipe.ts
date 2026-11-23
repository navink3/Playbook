/**
 * Building a company automation from a recipe's workflow template (pure: no database). A template
 * names what the playbook needs with requirement bindings (C5 Binding `requirement`); each is
 * replaced by the company's data link for that requirement (C2 Data link), so the automation reads
 * the company's own data and holds no placeholder (C5 rule no-requirement-in-concrete).
 */
import type { AutomationSpec, Binding, DataSourceValue, Entry, Step } from '@hub/contracts';
import type { SpecExplanation, StepExplanation } from '@hub/automation/explain';

type BasedOn = NonNullable<AutomationSpec['basedOn']>[number];

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
const isBinding = (value: unknown): value is Binding =>
  isObject(value) && typeof value.kind === 'string';

/**
 * The steps of a list and those inside "for each" steps. Tolerates any value, since it also
 * reads proposals from AI before the validator has checked them.
 */
function stepsOf(value: unknown): Step[] {
  const out: Step[] = [];
  for (const step of listOf(value)) {
    out.push(step as unknown as Step);
    if (step.kind === 'for-each' && isObject(step.config)) out.push(...stepsOf(step.config.steps));
  }
  return out;
}

/** Calls `visit` with every binding of a spec: its inputs and its read-data steps, nested too. */
export function forEachBinding(
  spec: AutomationSpec,
  visit: (binding: Binding, set: (next: Binding) => void) => void,
): void {
  for (const input of listOf(spec.inputs))
    if (isBinding(input.binding))
      visit(input.binding, (next) => {
        input.binding = next;
      });
  for (const step of stepsOf(spec.steps)) {
    const config = (step as { config?: unknown }).config;
    if (step.kind === 'read-data' && isObject(config) && isBinding(config.source))
      visit(config.source, (next) => {
        config.source = next;
      });
  }
}

/** Every step of a spec, those inside "for each" steps too. */
export function allSteps(spec: AutomationSpec): Step[] {
  return stepsOf(spec.steps);
}

/** The requirements a spec's requirement bindings name, in order, each once. */
export function requirementIdsOf(spec: AutomationSpec): string[] {
  const ids: string[] = [];
  forEachBinding(spec, (binding) => {
    if (binding.kind === 'requirement' && !ids.includes(binding.entryId)) ids.push(binding.entryId);
  });
  return ids;
}

/** The entries a spec names by id: parameter and entry bindings, and decision rules. */
export function entryIdsOf(spec: AutomationSpec): string[] {
  const ids = new Set<string>();
  forEachBinding(spec, (binding) => {
    if (
      (binding.kind === 'parameter' ||
        binding.kind === 'entry' ||
        binding.kind === 'requirement') &&
      typeof binding.entryId === 'string'
    )
      ids.add(binding.entryId);
  });
  for (const step of allSteps(spec)) {
    const config = (step as { config?: unknown }).config;
    if (step.kind === 'rule' && isObject(config) && typeof config.decisionRuleEntryId === 'string')
      ids.add(config.decisionRuleEntryId);
  }
  return [...ids];
}

/**
 * The binding that reads what a data link points at. A table requirement linked to a dataset
 * column reads the whole dataset (a table has many columns; the link names the one it was made
 * with); anything else reads only the linked column.
 */
export function bindingForLink(source: DataSourceValue, dataKind?: unknown): Binding {
  switch (source.kind) {
    case 'brain-entry':
      return {
        kind: 'brain-entry',
        entryId: source.entryId,
        ...(source.field !== undefined ? { field: source.field } : {}),
      };
    case 'dataset-column':
      return {
        kind: 'dataset',
        datasetId: source.datasetId,
        version: 'latest',
        ...(dataKind === 'table' ? {} : { columns: [source.column] }),
      };
    case 'connector-tool':
      return { kind: 'connector-tool', connectionId: source.connectionId, toolId: source.toolId };
  }
}

/**
 * The template with every requirement binding replaced by the binding its data link gives, as a
 * new spec. `unresolved` lists the requirements with no binding (nothing is replaced for them).
 */
export function resolveTemplate(
  template: AutomationSpec,
  bindings: ReadonlyMap<string, Binding>,
): { spec: AutomationSpec; unresolved: string[] } {
  const spec = structuredClone(template);
  const unresolved: string[] = [];
  forEachBinding(spec, (binding, set) => {
    if (binding.kind !== 'requirement') return;
    const next = bindings.get(binding.entryId);
    if (next) set(structuredClone(next));
    else if (!unresolved.includes(binding.entryId)) unresolved.push(binding.entryId);
  });
  return { spec, unresolved };
}

/**
 * What a company automation is based on (C5 "Based on"): the playbook entries of the fork it was
 * built from, at the version read: the recipe, what the recipe needs, uses and sets, and every
 * entry the workflow names. Company entries (data links, settings) are not playbook entries and
 * are left out; adopting an update that changes any entry listed sends the automation back to
 * draft.
 */
export function basedOnFor(options: {
  spec: AutomationSpec;
  state: ReadonlyMap<string, Entry>;
  repositoryId: string;
  commitId: string;
  recipe?: Entry;
  isCompanyPrivate: (entry: Entry) => boolean;
}): BasedOn[] {
  const { spec, state, recipe } = options;
  const ids = new Set<string>();
  if (recipe) {
    ids.add(recipe.id);
    for (const key of ['requires', 'parameters', 'uses'])
      for (const id of referenceIds(recipe.data[key])) ids.add(id);
  }
  for (const id of entryIdsOf(spec)) ids.add(id);
  const out: BasedOn[] = [];
  for (const id of ids) {
    const entry = state.get(id);
    if (!entry || options.isCompanyPrivate(entry)) continue;
    out.push({ repositoryId: options.repositoryId, entryId: id, commitId: options.commitId });
  }
  return out;
}

/** The entry ids of a list of reference values. */
export function referenceIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value)
    if (
      item !== null &&
      typeof item === 'object' &&
      typeof (item as { entryId?: unknown }).entryId === 'string' &&
      !ids.includes((item as { entryId: string }).entryId)
    )
      ids.push((item as { entryId: string }).entryId);
  return ids;
}

/** The explanation of a validated spec as lines: its summary, its inputs and each step. */
export function explanationLines(explanation: SpecExplanation): string[] {
  const steps = (list: readonly StepExplanation[]): string[] =>
    list.flatMap((s) => [
      `Step ${s.number} ("${s.label}"): ${s.explanation}`,
      ...steps(s.steps ?? []),
    ]);
  return [
    explanation.summary,
    ...explanation.inputs.map((i) => i.text),
    ...steps(explanation.steps),
    ...(explanation.onFailure ? [explanation.onFailure] : []),
  ].filter((line) => line.trim().length > 0);
}
