/**
 * The automation spec safety rules (AUTOMATION_RULES), checked on a spec that already matches the
 * JSON Schema. Each problem names the step it is in and the rule it breaks.
 */
import {
  lintTypeDefinition,
  riskOfStep,
  type AutomationSpec,
  type Binding,
  type EntryTypeDefinition,
  type FieldDefinition,
  type RiskClass,
  type Step,
  type ToolDefinition,
  type Value,
} from '@playbook/contracts';
import type { TypeRegistry } from '@playbook/ontology';
import { analyseFormula, type FormulaContext } from '../formulas/analyse.js';
import { IssueList, type SpecIssue } from './issues.js';
import { checkSchedule } from './schedule.js';
import { indexSteps, stepName, stepsById, type StepInfo } from './steps.js';
import { toolRiskOf, type ToolAccess } from './tools.js';

/** Checks whether an entry or dataset a binding names exists and may be used. */
export type ResolveBinding = (binding: Binding) => Promise<boolean>;

export interface RuleOptions {
  mode: 'template' | 'concrete';
  /** Required for concrete specs: the organisation's app actions. */
  tools?: ToolAccess;
  /** The automation being checked, so a trigger naming it can be refused. */
  automationId?: string;
  registry: TypeRegistry;
  resolveBinding?: ResolveBinding;
}

/** What the rules found about each step of a spec that passes them. */
export interface ValidatedStep {
  step: Step;
  pointer: string;
  /** Its number on screen, "4" or "4.1". */
  number: string;
  /** The for-each it sits in. */
  parentId?: string;
  risk: RiskClass;
  /** Approval steps before it that list it in their covers. */
  approvedBy: string[];
}

export interface RuleResult {
  issues: SpecIssue[];
  steps: Map<string, ValidatedStep>;
}

/** Whether a value is `{ expr }`, an expression to work out. */
export function isExpression(value: unknown): value is { expr: string } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as { expr?: unknown }).expr === 'string' &&
    Object.keys(value).length === 1
  );
}

interface ExpressionAt {
  pointer: string;
  expression: string;
  /** In a read-data filter, `row` is the row being checked. */
  row?: boolean;
  /** The for-each items expression is worked out before any item exists. */
  outsideItem?: boolean;
}

function valueExpressions(value: Value | undefined, pointer: string, out: ExpressionAt[]): void {
  if (isExpression(value)) out.push({ pointer: `${pointer}/expr`, expression: value.expr });
}

function mapExpressions(
  map: Record<string, Value> | undefined,
  pointer: string,
  out: ExpressionAt[],
) {
  for (const [key, value] of Object.entries(map ?? {}))
    valueExpressions(value, `${pointer}/${key}`, out);
}

/** Every expression in a step, with where it is. */
export function expressionsOf(info: StepInfo): ExpressionAt[] {
  const out: ExpressionAt[] = [];
  const p = `${info.pointer}/config`;
  const step = info.step;
  switch (step.kind) {
    case 'read-data':
      if (step.config.filter)
        out.push({ pointer: `${p}/filter`, expression: step.config.filter, row: true });
      break;
    case 'calculate':
      out.push({ pointer: `${p}/expression`, expression: step.config.expression });
      break;
    case 'rule':
      step.config.rules.forEach((r, i) =>
        out.push({ pointer: `${p}/rules/${i}/when`, expression: r.when }),
      );
      break;
    case 'branch':
      step.config.cases.forEach((c, i) =>
        out.push({ pointer: `${p}/cases/${i}/when`, expression: c.when }),
      );
      break;
    case 'ai-task':
      mapExpressions(step.config.inputs, `${p}/inputs`, out);
      break;
    case 'approval':
      mapExpressions(step.config.show, `${p}/show`, out);
      break;
    case 'report':
      step.config.sections.forEach((s, i) =>
        valueExpressions(s.body, `${p}/sections/${i}/body`, out),
      );
      break;
    case 'notify':
      valueExpressions(step.config.message, `${p}/message`, out);
      break;
    case 'email': {
      const addresses = step.config.to.addresses;
      if (addresses && !Array.isArray(addresses))
        out.push({ pointer: `${p}/to/addresses/expr`, expression: addresses.expr });
      valueExpressions(step.config.subject, `${p}/subject`, out);
      valueExpressions(step.config.body, `${p}/body`, out);
      break;
    }
    case 'connector-tool':
      mapExpressions(step.config.input, `${p}/input`, out);
      break;
    case 'for-each':
      out.push({ pointer: `${p}/items`, expression: step.config.items, outsideItem: true });
      break;
  }
  return out;
}

/** Every binding in a spec: input sources and read-data sources. */
function bindingsOf(spec: AutomationSpec, index: readonly StepInfo[]) {
  const out: { pointer: string; binding: Binding }[] = [];
  spec.inputs.forEach((input, i) =>
    out.push({ pointer: `/inputs/${i}/binding`, binding: input.binding }),
  );
  for (const info of index)
    if (info.step.kind === 'read-data')
      out.push({ pointer: `${info.pointer}/config/source`, binding: info.step.config.source });
  return out;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** A frozen copy of a spec, safe to hand on. */
export function freezeSpec(spec: AutomationSpec): AutomationSpec {
  return deepFreeze(structuredClone(spec));
}

function describeTool(found: { tool: ToolDefinition; connection: { name: string } }): string {
  return `"${found.tool.name}" in "${found.connection.name}"`;
}

/** Problems with an app action: does it exist, is it connected, has it been allowed. */
function checkTool(
  list: IssueList,
  tools: ToolAccess,
  at: string,
  connectionId: string,
  toolId: string,
  input: Record<string, unknown> | undefined,
  usage: 'step' | 'binding',
): void {
  const found = tools.find(connectionId, toolId);
  switch (found.status) {
    case 'no-connection':
      list.add(
        'tools-exist',
        `${at}/connectionId`,
        'invalid-reference',
        "It is not one of your organisation's connected apps.",
      );
      return;
    case 'not-connected':
      list.add(
        'tools-exist',
        `${at}/connectionId`,
        'invalid',
        found.definition?.status === 'not-yet-available'
          ? `"${found.connection.name}" is not available yet.`
          : `"${found.connection.name}" is not connected. Connect it again first.`,
      );
      break;
    case 'no-tool':
      list.add(
        'tools-exist',
        `${at}/toolId`,
        'invalid-reference',
        `"${found.connection.name}" has no action "${toolId}".`,
      );
      return;
    case 'not-granted':
      list.add(
        'tools-exist',
        `${at}/toolId`,
        'invalid',
        `${describeTool(found)} has not been allowed for automations. An owner or admin can allow it in Connected apps.`,
      );
      break;
    case 'usable':
      break;
  }
  const tool = 'tool' in found ? found.tool : undefined;
  if (!tool) return;
  if (usage === 'binding' && tool.risk !== 'read')
    list.add(
      'tools-exist',
      `${at}/toolId`,
      'invalid',
      `"${tool.name}" changes data in the app, so it cannot be used to read an input. Use an app action step instead.`,
    );
  const keys = new Set(tool.input.fields.map((f) => f.key));
  for (const key of Object.keys(input ?? {}))
    if (!keys.has(key))
      list.add(
        'tools-exist',
        `${at}/input/${key}`,
        'unknown-field',
        `"${tool.name}" has no input "${key}".`,
      );
  for (const field of tool.input.fields)
    if (field.required && !(input && field.key in input))
      list.add(
        'tools-exist',
        `${at}/input/${field.key}`,
        'required',
        `"${tool.name}" needs "${field.label}".`,
      );
}

/** The index pointer for a lint path of keys; `last` picks the last of fields sharing a key. */
function keyPointer(
  fields: readonly FieldDefinition[],
  path: string,
  base: string,
  last: boolean,
): string {
  let pointer = base;
  let current: readonly FieldDefinition[] | undefined = fields;
  const keys = path.split('/').filter(Boolean);
  for (const [n, key] of keys.entries()) {
    const i: number =
      (last && n === keys.length - 1
        ? current?.findLastIndex((f) => f.key === key)
        : current?.findIndex((f) => f.key === key)) ?? -1;
    if (!current || i < 0) break;
    pointer += `/${i}`;
    const field: FieldDefinition = current[i]!;
    current = field.kind === 'group' ? field.fields : undefined;
    if (current) pointer += '/fields';
  }
  return pointer;
}

/** The ai-task output fields, checked with the rules an entry type's fields must meet. */
function checkAiOutput(list: IssueList, info: StepInfo, registry: TypeRegistry): void {
  if (info.step.kind !== 'ai-task') return;
  const fields = info.step.config.output.fields;
  const definition: EntryTypeDefinition = {
    id: 'hub.automation-ai-output',
    version: 1,
    label: info.step.label,
    pluralLabel: info.step.label,
    description: info.step.config.purpose,
    category: 'automation',
    sharingClass: 'company-private',
    allowedIn: ['brain'],
    titleField: '',
    fields,
  };
  const issues = lintTypeDefinition(definition, {
    units: registry.units,
    industries: registry.industries,
    knownTypeIds: new Set(registry.typeIds()),
  });
  const base = `${info.pointer}/config/output/fields`;
  for (const issue of issues) {
    if (issue.path === '/titleField' || issue.path === '/allowedIn') continue;
    const duplicate = issue.message.startsWith('Duplicate');
    list.add(
      'ai-output-typed',
      keyPointer(fields, issue.path, base, duplicate),
      'invalid',
      issue.message,
    );
  }
}

/** Runs every rule. Assumes the spec matches the JSON Schema. */
export async function checkRules(spec: AutomationSpec, options: RuleOptions): Promise<RuleResult> {
  const index = indexSteps(spec.steps);
  const byId = stepsById(index);
  const list = new IssueList(index);
  const order = new Map(index.map((info, i) => [info, i]));

  // input-keys-unique
  const inputKeys = new Set<string>();
  spec.inputs.forEach((input, i) => {
    if (inputKeys.has(input.key))
      list.add(
        'input-keys-unique',
        `/inputs/${i}/key`,
        'not-unique',
        `Another input already uses the key "${input.key}".`,
      );
    inputKeys.add(input.key);
  });

  // step-ids-unique
  const seenIds = new Set<string>();
  for (const info of index) {
    if (seenIds.has(info.step.id))
      list.add(
        'step-ids-unique',
        `${info.pointer}/id`,
        'not-unique',
        `Another step already uses the identifier "${info.step.id}". Each step needs its own.`,
      );
    seenIds.add(info.step.id);
  }

  // no-nested-for-each
  for (const info of index)
    if (info.parent && info.step.kind === 'for-each')
      list.addOwn(
        'no-nested-for-each',
        `${info.pointer}/kind`,
        'invalid',
        `A "For each item" step cannot sit inside another one (${stepName(info.parent)}).`,
      );

  // forward-only
  for (const info of index) {
    const targets: { pointer: string; target: string }[] = [];
    const step = info.step;
    if (step.next) targets.push({ pointer: `${info.pointer}/next`, target: step.next });
    const then = step.onError?.then;
    if (then && typeof then === 'object')
      targets.push({ pointer: `${info.pointer}/onError/then/goto`, target: then.goto });
    if (step.kind === 'branch') {
      step.config.cases.forEach((c, i) =>
        targets.push({ pointer: `${info.pointer}/config/cases/${i}/goto`, target: c.goto }),
      );
      if (step.config.otherwise !== 'end')
        targets.push({
          pointer: `${info.pointer}/config/otherwise`,
          target: step.config.otherwise,
        });
      if (step.next)
        list.addOwn(
          'forward-only',
          `${info.pointer}/next`,
          'invalid',
          'A "Choose a path" step decides what comes next from its paths. Remove "Next step".',
        );
    }
    for (const { pointer, target } of targets) {
      const j = info.siblings.findIndex((s) => s.id === target);
      if (j < 0) {
        const elsewhere = byId.get(target);
        list.add(
          'forward-only',
          pointer,
          'invalid-reference',
          elsewhere
            ? `It can only go to a later step in the same list, and ${stepName(elsewhere)} is ${elsewhere.parent ? 'inside' : 'outside'} a "For each item" step.`
            : `There is no step "${target}".`,
        );
      } else if (j <= info.index) {
        list.add(
          'forward-only',
          pointer,
          'invalid-reference',
          j === info.index
            ? 'A step cannot go back to itself. Steps only go forward, so nothing repeats except "For each item".'
            : 'It can only go forward, to a later step. Steps never go back, so nothing repeats except "For each item".',
        );
      }
    }
  }

  // no-requirement-in-concrete and references-exist
  for (const { pointer, binding } of bindingsOf(spec, index)) {
    if (binding.kind === 'requirement' && options.mode === 'concrete')
      list.add(
        'no-requirement-in-concrete',
        pointer,
        'invalid',
        "It still points at data the playbook needs. Link it to your company's data first.",
      );
  }
  if (options.resolveBinding) {
    const references: { pointer: string; binding: Binding }[] = bindingsOf(spec, index).filter(
      ({ binding }) =>
        binding.kind === 'brain-entry' ||
        binding.kind === 'dataset' ||
        binding.kind === 'parameter' ||
        binding.kind === 'entry' ||
        (binding.kind === 'requirement' && options.mode === 'template'),
    );
    for (const info of index)
      if (info.step.kind === 'rule' && info.step.config.decisionRuleEntryId)
        references.push({
          pointer: `${info.pointer}/config/decisionRuleEntryId`,
          binding: { kind: 'entry', entryId: info.step.config.decisionRuleEntryId },
        });
    for (const { pointer, binding } of references)
      if (!(await options.resolveBinding(binding)))
        list.add('references-exist', pointer, 'invalid-reference');
  }

  // tools-exist
  if (options.mode === 'concrete') {
    const tools = options.tools;
    if (!tools)
      throw new Error("Checking a company automation needs its organisation's app actions.");
    spec.inputs.forEach((input, i) => {
      if (input.binding.kind === 'connector-tool')
        checkTool(
          list,
          tools,
          `/inputs/${i}/binding`,
          input.binding.connectionId,
          input.binding.toolId,
          input.binding.input,
          'binding',
        );
    });
    for (const info of index) {
      const step = info.step;
      if (step.kind === 'connector-tool')
        checkTool(
          list,
          tools,
          `${info.pointer}/config`,
          step.config.connectionId,
          step.config.toolId,
          step.config.input,
          'step',
        );
      if (step.kind === 'read-data' && step.config.source.kind === 'connector-tool')
        checkTool(
          list,
          tools,
          `${info.pointer}/config/source`,
          step.config.source.connectionId,
          step.config.source.toolId,
          step.config.source.input,
          'binding',
        );
    }
  }

  // schedule-interval
  if (spec.trigger.kind === 'schedule')
    for (const problem of checkSchedule(spec.trigger.cron, spec.trigger.timezone))
      list.add('schedule-interval', `/trigger/${problem.part}`, problem.code, problem.hint);

  // no-self-trigger
  if (spec.trigger.kind === 'event' && spec.trigger.event === 'automation.run-succeeded') {
    const followed = spec.trigger.filter?.automationId;
    if (!followed)
      list.add(
        'no-self-trigger',
        '/trigger/filter/automationId',
        'required',
        'Choose which automation this one follows. Without one it would also follow itself.',
      );
    else if (options.automationId && followed === options.automationId)
      list.addOwn(
        'no-self-trigger',
        '/trigger/filter/automationId',
        'invalid',
        'An automation cannot start itself. Choose another automation to follow.',
      );
  }

  // formulas-parse and inputs-resolve
  const topIds = spec.steps.map((s) => s.id);
  for (const info of index) {
    const earlier = info.parent
      ? [
          ...topIds.slice(0, info.parent.index),
          ...info.siblings.slice(0, info.index).map((s) => s.id),
        ]
      : topIds.slice(0, info.index);
    for (const at of expressionsOf(info)) {
      const context: FormulaContext = {
        inputs: inputKeys,
        earlierSteps: new Set(earlier),
        ownStepId: info.step.id,
        item: Boolean(info.parent) && !at.outsideItem,
        row: Boolean(at.row),
      };
      const analysis = analyseFormula(at.expression, context);
      for (const problem of analysis.problems)
        list.addOwn(
          problem.reason === 'unknown-reference' ? 'inputs-resolve' : 'formulas-parse',
          at.pointer,
          problem.code,
          problem.message,
        );
    }
  }

  // ai-output-typed
  for (const info of index) checkAiOutput(list, info, options.registry);

  // approval-covers: an approval lists only steps that come after it
  for (const info of index) {
    if (info.step.kind !== 'approval') continue;
    (info.step.config.covers ?? []).forEach((id, i) => {
      const target = byId.get(id);
      const pointer = `${info.pointer}/config/covers/${i}`;
      if (!target)
        list.add('approval-covers', pointer, 'invalid-reference', `There is no step "${id}".`);
      else if ((order.get(target) ?? 0) <= (order.get(info) ?? 0))
        list.add(
          'approval-covers',
          pointer,
          'invalid-reference',
          `An approval can only approve steps that come after it, and ${stepName(target)} does not.`,
        );
    });
  }

  // consequential-covered
  const risks = new Map<StepInfo, RiskClass>();
  for (const info of index)
    risks.set(
      info,
      riskOfStep(info.step, (connectionId, toolId) =>
        toolRiskOf(options.tools, connectionId, toolId),
      ),
    );
  const covered = coverage(spec.steps);
  const listedBy = new Map<string, StepInfo[]>();
  for (const info of index)
    if (info.step.kind === 'approval')
      for (const id of info.step.config.covers ?? [])
        listedBy.set(id, [...(listedBy.get(id) ?? []), info]);
  for (const info of index) {
    if (risks.get(info) !== 'consequential') continue;
    // A company automation's app action that cannot be found is already an error; its risk is
    // checked once it names a real action.
    if (options.mode === 'concrete' && info.step.kind === 'connector-tool') {
      const found = options.tools?.find(info.step.config.connectionId, info.step.config.toolId);
      if (!found || !('tool' in found) || !found.tool) continue;
    }
    if (covered.get(info.step)?.has(info.step.id)) continue;
    const reason = consequenceOf(info.step, options.tools);
    const listed = (listedBy.get(info.step.id) ?? []).filter(
      (a) => (order.get(a) ?? 0) < (order.get(info) ?? 0),
    );
    list.addOwn(
      'consequential-covered',
      info.pointer,
      'required',
      listed.length > 0
        ? `It ${reason}, so it needs an approval before it on every path. ${listed.map(stepName).join(' and ')} approves it, but some paths reach it without that approval.`
        : `It ${reason}, so it needs an approval before it on every path. Add an approval step before it that lists it in "Steps it approves".`,
    );
  }

  const steps = new Map<string, ValidatedStep>();
  for (const info of index) {
    if (steps.has(info.step.id)) continue;
    steps.set(info.step.id, {
      step: info.step,
      pointer: info.pointer,
      number: info.number,
      ...(info.parent ? { parentId: info.parent.step.id } : {}),
      risk: risks.get(info) ?? 'consequential',
      approvedBy: (listedBy.get(info.step.id) ?? [])
        .filter((a) => (order.get(a) ?? 0) < (order.get(info) ?? 0))
        .map((a) => a.step.id),
    });
  }
  return { issues: list.issues, steps };
}

function consequenceOf(step: Step, tools: ToolAccess | undefined): string {
  if (step.kind === 'email') return 'sends email to addresses outside your organisation';
  if (step.kind === 'connector-tool') {
    const found = tools?.find(step.config.connectionId, step.config.toolId);
    if (found && 'tool' in found && found.tool)
      return `uses "${found.tool.name}", which has consequences outside Playbook (such as payments, messages to customers or deletions)`;
    return 'uses an app action whose consequences cannot be checked, so it is treated as one with consequences outside Playbook';
  }
  return 'has consequences outside Playbook';
}

/**
 * For each step, the steps that are approved on every path that reaches it (the covers of the
 * approvals passed). Jumps that do not go forward are left out: they are reported separately. A
 * failed or rejected approval approves nothing, so error paths carry what came before it, and an
 * approval inside a "For each item" approves nothing after the for-each, which may have no items.
 */
export function coverage(steps: readonly Step[]): Map<Step, Set<string>> {
  const result = new Map<Step, Set<string>>();
  const walk = (list: readonly Step[], entry: Set<string>) => {
    const incoming: (Set<string> | undefined)[] = new Array(list.length);
    incoming[0] = new Set(entry);
    const flowTo = (from: number, to: number, set: Set<string>) => {
      if (to <= from || to >= list.length) return;
      const existing = incoming[to];
      incoming[to] = existing ? new Set([...existing].filter((id) => set.has(id))) : new Set(set);
    };
    const flowToId = (from: number, id: string | undefined, set: Set<string>) => {
      if (id === undefined || id === 'end') return;
      flowTo(
        from,
        list.findIndex((s) => s.id === id),
        set,
      );
    };
    list.forEach((step, i) => {
      const before = incoming[i] ?? new Set<string>();
      result.set(step, before);
      let after = before;
      if (step.kind === 'approval') after = new Set([...before, ...(step.config.covers ?? [])]);
      if (step.kind === 'for-each') walk(step.config.steps, before);
      const nextIndex = step.next ? list.findIndex((s) => s.id === step.next) : i + 1;
      if (step.kind === 'branch') {
        for (const c of step.config.cases) flowToId(i, c.goto, after);
        flowToId(i, step.config.otherwise, after);
      } else flowTo(i, nextIndex, after);
      const then = step.onError?.then;
      if (then === 'continue') flowTo(i, step.kind === 'branch' ? i + 1 : nextIndex, before);
      else if (then && typeof then === 'object') flowToId(i, then.goto, before);
    });
  };
  walk(steps, new Set());
  return result;
}
