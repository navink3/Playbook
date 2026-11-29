/**
 * The step editor's working copy of a workflow (an AutomationSpec) and the pure helpers behind its
 * forms: new steps of each kind, unique names, values typed as text or as a formula, the steps a
 * jump or an approval may point at, and tidying before the workflow is saved. Safe for client
 * components; nothing here checks the workflow, which core does when it is saved.
 */
import type {
  AutomationSpec,
  Binding,
  PlaybookErrorShape,
  Recipients,
  Step,
  StepKind,
  ValidationIssue,
  Value,
} from '@playbook/contracts';

/** A step as the editor holds it: any automation spec step. */
export type DraftStep = Step;

/** A blank workflow with the name given. */
export function emptySpec(name: string): AutomationSpec {
  return { specVersion: 1, name, trigger: { kind: 'manual' }, inputs: [], steps: [] };
}

/** Every step id in a list, for-each steps followed by the steps inside them. */
export function allStepIds(steps: readonly Step[]): string[] {
  return steps.flatMap((s) => [s.id, ...(s.kind === 'for-each' ? allStepIds(s.config.steps) : [])]);
}

/** Every step of a list, for-each steps followed by the steps inside them. */
export function allSteps(steps: readonly Step[]): Step[] {
  return steps.flatMap((s) => [s, ...(s.kind === 'for-each' ? allSteps(s.config.steps) : [])]);
}

/**
 * A name made from words, as formulas refer to it: lower camel case, starting with a letter, at
 * most 40 characters. "Work out the VAT" becomes "workOutTheVat".
 */
export function nameFromWords(words: string, fallback = 'value'): string {
  const parts = words
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.toLowerCase());
  while (parts.length > 0 && !/^[a-z]/.test(parts[0]!)) parts.shift();
  const joined = parts
    .map((p, i) => (i === 0 ? p : `${p.charAt(0).toUpperCase()}${p.slice(1)}`))
    .join('')
    .slice(0, 40);
  return /^[a-z][a-zA-Z0-9]*$/.test(joined) ? joined : fallback;
}

/** A name not yet taken: the base, or the base with the lowest number after it that is free. */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) if (!used.has(`${base}${n}`)) return `${base}${n}`;
}

const STEP_ID_BASE: Record<StepKind, string> = {
  'read-data': 'read',
  calculate: 'calculate',
  rule: 'decide',
  branch: 'choose',
  'ai-task': 'askAi',
  approval: 'approve',
  report: 'report',
  notify: 'notify',
  email: 'email',
  'connector-tool': 'appAction',
  'for-each': 'eachItem',
};

const DEFAULT_LABELS: Record<StepKind, string> = {
  'read-data': 'Read the data',
  calculate: 'Work out a value',
  rule: 'Apply the rules',
  branch: 'Choose what happens next',
  'ai-task': 'Ask AI',
  approval: 'Ask for approval',
  report: 'Save a report',
  notify: 'Tell the team',
  email: 'Send an email',
  'connector-tool': 'Use a connected app',
  'for-each': 'For each item',
};

/** A new step of a kind, with a name no other step uses and settings to fill in. */
export function newStep(kind: StepKind, takenIds: Iterable<string>): DraftStep {
  const id = uniqueName(STEP_ID_BASE[kind], takenIds);
  const label = DEFAULT_LABELS[kind];
  const base = { id, label };
  switch (kind) {
    case 'read-data':
      return { ...base, kind, config: { source: { kind: 'run-input' } } };
    case 'calculate':
      return { ...base, kind, config: { expression: '' } };
    case 'rule':
      return { ...base, kind, config: { rules: [{ when: '', output: '' }] } };
    case 'branch':
      return { ...base, kind, config: { cases: [{ when: '', goto: '' }], otherwise: 'end' } };
    case 'ai-task':
      return {
        ...base,
        kind,
        config: {
          purpose: '',
          instructions: '',
          inputs: {},
          output: { fields: [{ key: 'answer', label: 'Answer', kind: 'text' }] },
        },
      };
    case 'approval':
      return { ...base, kind, config: { approvers: { roles: ['approver'] }, message: '' } };
    case 'report':
      return { ...base, kind, config: { title: '', sections: [{ heading: '', body: '' }] } };
    case 'notify':
      return { ...base, kind, config: { recipients: { roles: ['owner'] }, message: '' } };
    case 'email':
      return { ...base, kind, config: { to: { roles: ['owner'] }, subject: '', body: '' } };
    case 'connector-tool':
      return { ...base, kind, config: { connectionId: '', toolId: '', input: {} } };
    case 'for-each':
      return { ...base, kind, config: { items: '', maxItems: 100, as: 'item', steps: [] } };
  }
}

/** The steps a step at `index` of a list may jump to: the later steps at the same level. */
export function laterSteps(steps: readonly Step[], index: number): Step[] {
  return steps.slice(index + 1);
}

/**
 * The steps an approval may cover: those after it at its own level, with the steps inside a
 * later for-each. `path` is the approval's place: its index, and inside a for-each the for-each's
 * index first.
 */
export function coverableSteps(spec: AutomationSpec, path: readonly number[]): Step[] {
  if (path.length === 1) return allSteps(spec.steps.slice(path[0]! + 1));
  const parent = spec.steps[path[0]!];
  if (parent?.kind !== 'for-each') return [];
  return parent.config.steps.slice(path[1]! + 1);
}

// ------------------------------------------------------------ values

/** How a value is typed in a form: as plain text, or as a formula worked out when it runs. */
export type ValueMode = 'text' | 'formula';

/** An automation spec Value as the form shows it. Other fixed values (numbers, lists) show as a formula. */
export function fromValue(value: Value | undefined): { mode: ValueMode; text: string } {
  if (value === undefined || value === null) return { mode: 'text', text: '' };
  if (typeof value === 'string') return { mode: 'text', text: value };
  if (typeof value === 'object' && !Array.isArray(value) && 'expr' in value)
    return { mode: 'formula', text: String((value as { expr: unknown }).expr ?? '') };
  return { mode: 'formula', text: JSON.stringify(value) };
}

/** The automation spec Value a form gives. */
export function toValue(mode: ValueMode, text: string): Value {
  return mode === 'formula' ? { expr: text } : text;
}

/** How a fixed value (a rule's result, a constant input) is typed in a form. */
export type LiteralKind = 'text' | 'number' | 'boolean';

/** A fixed value as the form shows it; undefined when the form cannot show it. */
export function fromLiteral(value: unknown): { kind: LiteralKind; text: string } | undefined {
  if (value === undefined) return { kind: 'text', text: '' };
  if (typeof value === 'string') return { kind: 'text', text: value };
  if (typeof value === 'number') return { kind: 'number', text: String(value) };
  if (typeof value === 'boolean') return { kind: 'boolean', text: value ? 'yes' : 'no' };
  return undefined;
}

/**
 * The fixed value a form gives. A number that cannot be read stays as the text typed, so core's
 * check can name the problem rather than the form losing what was typed.
 */
export function toLiteral(kind: LiteralKind, text: string): unknown {
  if (kind === 'number') {
    const n = Number(text.trim().replace(/,/g, ''));
    return text.trim() !== '' && Number.isFinite(n) ? n : text;
  }
  if (kind === 'boolean') return text === 'yes';
  return text;
}

/** A list typed one item per line or separated by commas. */
export function listFromText(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ------------------------------------------------------------ changing the working copy

type Path = readonly (string | number)[];

/** A copy of `target` with the value at `path` replaced; undefined removes it. */
export function setAt<T>(target: T, path: Path, value: unknown): T {
  if (path.length === 0) return value as T;
  const [head, ...rest] = path;
  if (Array.isArray(target)) {
    const copy = [...target];
    copy[head as number] = setAt(copy[head as number], rest, value);
    return copy as T;
  }
  const record = { ...((target ?? {}) as Record<string, unknown>) };
  const next = setAt(record[head as string], rest, value);
  if (next === undefined) delete record[head as string];
  else record[head as string] = next;
  return record as T;
}

/** The value at `path`, or undefined. */
export function getAt(target: unknown, path: Path): unknown {
  let current = target;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string | number, unknown>)[key];
  }
  return current;
}

/** A copy of the list with one item moved from one place to another. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return [...list];
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

/** A copy of the list without the item at `index`. */
export function removeItem<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

/** Recipients with empty lists left out. */
export function tidyRecipients(recipients: Recipients | undefined): Recipients | undefined {
  if (!recipients) return undefined;
  const out: Recipients = {};
  if (recipients.roles && recipients.roles.length > 0) out.roles = [...recipients.roles];
  if (recipients.userIds && recipients.userIds.length > 0) out.userIds = [...recipients.userIds];
  return out.roles || out.userIds ? out : undefined;
}

/** Leaves out optional text the person left empty, so the workflow holds only what was set. */
function tidyStep(step: Step): Step {
  const copy = { ...step } as Step & Record<string, unknown>;
  if (!copy.explanation?.trim()) delete copy.explanation;
  if (!copy.next) delete copy.next;
  if (copy.onError && Object.keys(copy.onError).length === 0) delete copy.onError;
  const config = { ...(copy.config as Record<string, unknown>) };
  for (const key of ['filter', 'unit', 'as', 'outputKind'] as const)
    if (copy.kind !== 'for-each' && config[key] === '') delete config[key];
  if (copy.kind === 'approval') {
    if (Array.isArray(config.covers) && config.covers.length === 0) delete config.covers;
  }
  if (copy.kind === 'report') {
    const shareWith = tidyRecipients(config.shareWith as Recipients | undefined);
    if (shareWith) config.shareWith = shareWith;
    else delete config.shareWith;
  }
  if (copy.kind === 'for-each')
    config.steps = (config.steps as Step[]).map((inner) => tidyStep(inner));
  return { ...copy, config } as Step;
}

/** The workflow ready to save: its name, and optional text left empty taken out. */
export function tidySpec(spec: AutomationSpec, name: string): AutomationSpec {
  const out: AutomationSpec = {
    ...spec,
    name: name.trim() || spec.name,
    steps: spec.steps.map(tidyStep),
    inputs: spec.inputs.map((input) => {
      const copy = { ...input };
      if (!copy.unit) delete copy.unit;
      if (!copy.required) delete copy.required;
      return copy;
    }),
  };
  if (!out.description?.trim()) delete out.description;
  if (out.onFailure) {
    const notify = tidyRecipients(out.onFailure.notify);
    if (notify) out.onFailure = { notify };
    else delete out.onFailure;
  }
  return out;
}

/** A new binding of a kind, with nothing chosen yet. */
export function newBinding(kind: Binding['kind']): Binding {
  switch (kind) {
    case 'constant':
      return { kind, value: '' };
    case 'run-input':
      return { kind };
    case 'brain-entry':
    case 'parameter':
    case 'entry':
    case 'requirement':
      return { kind, entryId: '' };
    case 'dataset':
      return { kind, datasetId: '' };
    case 'connector-tool':
      return { kind, connectionId: '', toolId: '' };
  }
}

// ------------------------------------------------------------ problems from core

/** Every problem core listed when it refused the workflow. */
export function specIssues(
  error: PlaybookErrorShape | undefined,
): (ValidationIssue & { stepId?: string })[] {
  return (error?.details?.issues ?? []) as (ValidationIssue & { stepId?: string })[];
}

/** The problems core found in one step, by its id or its place in the workflow. */
export function issuesForStep(
  error: PlaybookErrorShape | undefined,
  stepId: string,
  pointer: string,
): string[] {
  return specIssues(error)
    .filter((i) => i.stepId === stepId || (!i.stepId && i.field.startsWith(`${pointer}/`)))
    .map((i) => i.message);
}

/** The problems core found at or under a place in the workflow, not in a step. */
export function issuesUnder(error: PlaybookErrorShape | undefined, pointer: string): string[] {
  return specIssues(error)
    .filter((i) => !i.stepId && (i.field === pointer || i.field.startsWith(`${pointer}/`)))
    .map((i) => i.message);
}
