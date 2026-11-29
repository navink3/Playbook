/**
 * explain(spec): an automation in plain language, step by step, for the person who approves it.
 * Step kinds are named with STEP_KIND_LABELS and the product's words come from TERMS; no word in
 * BANNED_TERMS is ever written. What the author wrote (labels, messages, their own explanation of a
 * step) is quoted as it is.
 */
import {
  DEFAULT_LIMITS,
  STEP_KIND_LABELS,
  TERMS,
  riskOfStep,
  type AutomationSpec,
  type Binding,
  type OrgRole,
  type Recipients,
  type RiskClass,
  type Step,
  type StepKind,
  type Trigger,
} from '@playbook/contracts';
import { analyseFormula } from '../formulas/analyse.js';
import { describeSchedule } from '../validate/schedule.js';
import { indexSteps, stepName, stepsById, type StepInfo } from '../validate/steps.js';
import { toolRiskOf, type ToolAccess } from '../validate/tools.js';

export interface StepExplanation {
  stepId: string;
  /** Its number on screen: "4", or "4.1" inside step 4. */
  number: string;
  kind: StepKind;
  /** The step kind's screen name, from STEP_KIND_LABELS. */
  kindLabel: string;
  /** The author's name for the step. */
  label: string;
  /** What the step does, in plain language (Explanation `explanation`). */
  explanation: string;
  /** The author's own explanation, when they gave one. */
  authorNote?: string;
  risk: RiskClass;
  /** For "For each item": the steps repeated for each item. */
  steps?: StepExplanation[];
}

export interface SpecExplanation {
  name: string;
  /** One paragraph: when it runs and what it does. */
  summary: string;
  /** When it runs. */
  trigger: string;
  inputs: { key: string; label: string; text: string }[];
  steps: StepExplanation[];
  /** The limits every run has. */
  limits: string;
  /** Who is told when a run fails, if anyone. */
  onFailure?: string;
}

export interface ExplainOptions {
  /** To name app actions and connected apps; without it they are described generally. */
  tools?: ToolAccess;
}

const ROLE_NAMES: Record<OrgRole, string> = {
  owner: 'owners',
  admin: 'admins',
  approver: 'approvers',
  editor: 'editors',
  viewer: 'viewers',
};

function list(items: readonly string[], conjunction = 'and'): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items.at(-1)}`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /[.!?]"?$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function join(...sentences: (string | undefined | false)[]): string {
  return sentences
    .filter((s): s is string => Boolean(s))
    .map(sentence)
    .filter(Boolean)
    .join(' ');
}

function duration(seconds: number): string {
  if (seconds % 3600 === 0) return plural(seconds / 3600, 'hour');
  if (seconds % 60 === 0) return plural(seconds / 60, 'minute');
  return plural(seconds, 'second');
}

/** "owners and admins", "owners and 2 named people". */
export function describeRecipients(recipients: Recipients | undefined): string {
  const parts: string[] = [];
  const roles = recipients?.roles ?? [];
  if (roles.length) parts.push(list(roles.map((r) => ROLE_NAMES[r])));
  const people = recipients?.userIds?.length ?? 0;
  if (people) parts.push(people === 1 ? 'one named person' : `${people} named people`);
  return parts.length ? list(parts) : 'nobody';
}

function describeLiteral(value: unknown): string {
  if (typeof value === 'string') return `"${value}"`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null || value === undefined) return 'nothing';
  if (Array.isArray(value)) return `a list of ${plural(value.length, 'item')}`;
  return 'a set of values';
}

interface Names {
  spec: AutomationSpec;
  byId: Map<string, StepInfo>;
  tools?: ToolAccess;
}

function stepRef(names: Names, id: string): string {
  if (id === 'end') return 'the end';
  const info = names.byId.get(id);
  return info ? stepName(info) : `"${id}"`;
}

function describeTool(names: Names, connectionId: string, toolId: string): string {
  const found = names.tools?.find(connectionId, toolId);
  if (found && 'connection' in found) {
    const tool = 'tool' in found && found.tool ? `"${found.tool.name}"` : `the action "${toolId}"`;
    return `${tool} in ${found.connection.name}`;
  }
  return `the action "${toolId}" in a ${TERMS.connection.label.toLowerCase()}`;
}

/** Where an input or read comes from, in plain language. */
function describeBinding(names: Names, binding: Binding): string {
  switch (binding.kind) {
    case 'constant':
      return `a fixed value, ${describeLiteral(binding.value)}`;
    case 'run-input':
      return 'a value given by the person who starts the run';
    case 'brain-entry':
      return binding.field
        ? `the "${binding.field}" of an entry in the ${TERMS.brain.label}`
        : `an entry in the ${TERMS.brain.label}`;
    case 'dataset': {
      const version =
        binding.version === undefined || binding.version === 'latest'
          ? 'its latest version'
          : `version ${binding.version}`;
      const columns = binding.columns?.length
        ? `, columns ${list(binding.columns.map((c) => `"${c}"`))}`
        : '';
      return `a dataset (${version}${columns})`;
    }
    case 'connector-tool':
      return describeTool(names, binding.connectionId, binding.toolId);
    case 'parameter':
      return 'a setting in the playbook';
    case 'entry':
      return 'an entry in the playbook';
    case 'requirement':
      return `data the playbook needs, linked to your company's data with a ${TERMS.dataLink.label.toLowerCase()} when the automation is set up`;
  }
}

/** What a formula uses: "Revenue and the result of step 2 ("Total costs")". */
function describeUses(names: Names, expression: string): string | undefined {
  const { references } = analyseFormula(expression);
  const parts: string[] = [];
  for (const ref of references) {
    if (ref.kind === 'input') {
      const input = names.spec.inputs.find((i) => i.key === ref.key);
      parts.push(input ? `"${input.label}"` : `the input "${ref.key}"`);
    } else if (ref.kind === 'step') parts.push(`the result of ${stepRef(names, ref.stepId)}`);
    else if (ref.kind === 'item') parts.push('the current item');
    else if (ref.kind === 'row') parts.push('each row');
    else if (ref.kind === 'all-inputs') parts.push('the inputs');
    else parts.push('the results of earlier steps');
  }
  return parts.length ? list([...new Set(parts)]) : undefined;
}

function describeOnError(names: Names, step: Step): string | undefined {
  const onError = step.onError;
  if (!onError) return undefined;
  const parts: string[] = [];
  if (onError.retry) {
    const wait = onError.retry.backoffSeconds
      ? `, waiting ${duration(onError.retry.backoffSeconds)} between tries`
      : '';
    parts.push(
      `If it fails, it is tried up to ${plural(onError.retry.maxAttempts, 'time')} in all${wait}`,
    );
  }
  const then = onError.then;
  const lead = onError.retry ? 'If it still fails' : 'If it fails';
  if (then === 'continue') parts.push(`${lead}, the run carries on with the next step`);
  else if (then && typeof then === 'object')
    parts.push(`${lead}, the run goes to ${stepRef(names, then.goto)}`);
  else parts.push(`${lead}, the run stops`);
  return join(...parts);
}

function describeStep(names: Names, info: StepInfo, risk: RiskClass): string {
  const step = info.step;
  switch (step.kind) {
    case 'read-data':
      return join(
        `Reads ${describeBinding(names, step.config.source)}`,
        step.config.filter && 'It keeps only the rows that meet a condition',
      );
    case 'calculate': {
      const uses = describeUses(names, step.config.expression);
      return join(
        uses
          ? `Works out a value from ${uses}, with a formula`
          : 'Works out a value with a formula',
        step.config.unit && `The result is in ${step.config.unit}`,
      );
    }
    case 'rule': {
      const labelled = step.config.rules.map((r) => r.label).filter((l): l is string => Boolean(l));
      return join(
        `Applies ${plural(step.config.rules.length, 'rule')} in order, and the first that matches gives the result${labelled.length ? ` (${list(labelled.map((l) => `"${l}"`))})` : ''}`,
        step.config.decisionRuleEntryId && 'The rules come from a decision rule in the playbook',
        step.config.default !== undefined
          ? `If none matches, the result is ${describeLiteral(step.config.default)}`
          : 'If none matches, there is no result',
      );
    }
    case 'branch': {
      const cases = step.config.cases.map(
        (c, i) =>
          `${c.label ? `if "${c.label}"` : `if condition ${i + 1} is met`}, it goes to ${stepRef(names, c.goto)}`,
      );
      const otherwise =
        step.config.otherwise === 'end'
          ? 'Otherwise it stops here'
          : `Otherwise it goes to ${stepRef(names, step.config.otherwise)}`;
      return join(`Chooses what happens next: ${cases.join('; ')}`, otherwise);
    }
    case 'ai-task': {
      const fields = step.config.output.fields.map((f) => `"${f.label}"`);
      return join(
        `Asks AI to help with: ${step.config.purpose}`,
        `It must answer with ${list(fields)}`,
        step.config.requireCitations && 'Every answer must cite its sources',
        step.config.modelTier === 'fast' && 'It uses the faster AI model',
        'The answer is marked as suggested by AI',
      );
    }
    case 'approval': {
      const covers = (step.config.covers ?? []).map((id) => stepRef(names, id));
      return join(
        `Waits for ${describeRecipients(step.config.approvers)} to approve${covers.length ? ` before ${list(covers)} can go ahead` : ''}`,
        `They see the message "${step.config.message}"`,
        step.config.timeoutHours !== undefined &&
          `If nobody decides within ${plural(step.config.timeoutHours, 'hour')}, it counts as rejected`,
        'If it is rejected, the run stops',
      );
    }
    case 'report': {
      const headings = step.config.sections.map((s) => `"${s.heading}"`);
      return join(
        `Saves a report, "${step.config.title}", with ${plural(headings.length, 'section')} (${list(headings)}) and the sources it used`,
        step.config.shareWith && `It is shared with ${describeRecipients(step.config.shareWith)}`,
      );
    }
    case 'notify':
      return join(`Sends an in-app message to ${describeRecipients(step.config.recipients)}`);
    case 'email': {
      const { addresses, ...members } = step.config.to;
      const who: string[] = [];
      if (members.roles?.length || members.userIds?.length) who.push(describeRecipients(members));
      if (Array.isArray(addresses))
        who.push(plural(addresses.length, 'outside address', 'outside addresses'));
      else if (addresses) who.push('outside addresses worked out during the run');
      return join(
        `Sends an email to ${list(who)}`,
        addresses && 'Email to outside addresses needs an approval before it',
      );
    }
    case 'connector-tool': {
      const tool = describeTool(names, step.config.connectionId, step.config.toolId);
      return join(
        `${risk === 'read' ? 'Reads data with' : 'Uses'} ${tool}`,
        risk === 'read'
          ? 'It only reads data'
          : risk === 'write'
            ? 'It changes data in the app'
            : 'It has consequences outside Playbook, such as payments, messages or deletions, so it needs an approval before it',
      );
    }
    case 'for-each': {
      const uses = describeUses(names, step.config.items);
      return join(
        `Repeats the ${plural(step.config.steps.length, 'step')} below for each item in ${uses ?? 'a list worked out by a formula'}, up to ${plural(step.config.maxItems, 'item')}`,
        `Each item is called "${step.config.as}"`,
      );
    }
  }
}

function explainSteps(names: Names, infos: StepInfo[], parent?: StepInfo): StepExplanation[] {
  return infos
    .filter((info) => info.parent === parent)
    .map((info) => {
      const step = info.step;
      const risk = riskOfStep(step, (c, t) => toolRiskOf(names.tools, c, t));
      const text = join(
        describeStep(names, info, risk),
        step.next && `Then it goes to ${stepRef(names, step.next)}`,
        step.timeoutSeconds !== undefined && `It may take up to ${duration(step.timeoutSeconds)}`,
        describeOnError(names, step),
      );
      const out: StepExplanation = {
        stepId: step.id,
        number: info.number,
        kind: step.kind,
        kindLabel: STEP_KIND_LABELS[step.kind],
        label: step.label,
        explanation: text,
        risk,
        ...(step.explanation ? { authorNote: step.explanation } : {}),
      };
      if (step.kind === 'for-each') out.steps = explainSteps(names, infos, info);
      return out;
    });
}

/** When an automation runs, in plain language. */
export function describeTrigger(trigger: Trigger): string {
  switch (trigger.kind) {
    case 'manual':
      return 'Runs when someone starts it.';
    case 'schedule':
      return `Runs ${describeSchedule(trigger.cron, trigger.timezone)}.`;
    case 'event':
      switch (trigger.event) {
        case 'dataset.updated':
          return trigger.filter?.datasetId
            ? 'Runs when a chosen dataset is updated.'
            : 'Runs when any dataset is updated.';
        case 'update.adopted':
          return `Runs when an ${TERMS.update.label.toLowerCase()} is adopted.`;
        case 'brain.entry-changed':
          return trigger.filter?.entryId
            ? `Runs when a chosen ${TERMS.brain.label} entry changes.`
            : `Runs when an entry in the ${TERMS.brain.label} changes.`;
        case 'automation.run-succeeded':
          return 'Runs when a chosen automation completes a run.';
      }
  }
}

function describeLimits(spec: AutomationSpec): string {
  const l = { ...DEFAULT_LIMITS, ...spec.limits };
  return join(
    `Each run may take up to ${duration(l.maxDurationSeconds)}, make up to ${plural(l.maxAiCalls, 'AI call')}, cost up to $${l.maxCostUsd} and use up to ${plural(l.maxConnectorCalls, 'app action')}`,
  );
}

/** A plain-language explanation of an automation and each of its steps. */
export function explain(spec: AutomationSpec, options: ExplainOptions = {}): SpecExplanation {
  const infos = indexSteps(spec.steps);
  const names: Names = {
    spec,
    byId: stepsById(infos),
    ...(options.tools ? { tools: options.tools } : {}),
  };
  const steps = explainSteps(names, infos);
  const trigger = describeTrigger(spec.trigger);
  const approvals = infos.filter((i) => i.step.kind === 'approval').length;
  const summary = join(
    spec.description,
    trigger,
    `It has ${plural(infos.length, 'step')}${approvals ? `, including ${plural(approvals, 'approval')}` : ''}`,
  );
  return {
    name: spec.name,
    summary,
    trigger,
    inputs: spec.inputs.map((input) => ({
      key: input.key,
      label: input.label,
      text: join(
        `${input.label} comes from ${describeBinding(names, input.binding)}`,
        input.unit && `It is in ${input.unit}`,
        input.required && 'It is required',
      ),
    })),
    steps,
    limits: describeLimits(spec),
    ...(spec.onFailure
      ? { onFailure: `If a run fails, ${describeRecipients(spec.onFailure.notify)} are told.` }
      : {}),
  };
}

/** The API Explanation shape (explainAutomation): the trigger and every step, for-each steps in order. */
export function explanationForApi(explanation: SpecExplanation): {
  trigger: string;
  steps: { stepId: string; label: string; explanation: string; risk: RiskClass }[];
} {
  const flat = (steps: StepExplanation[]): StepExplanation[] =>
    steps.flatMap((s) => [s, ...flat(s.steps ?? [])]);
  return {
    trigger: explanation.trigger,
    steps: flat(explanation.steps).map((s) => ({
      stepId: s.stepId,
      label: s.label,
      explanation: s.explanation,
      risk: s.risk,
    })),
  };
}
