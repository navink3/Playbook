/**
 * Problems with a spec, in the standard issue shape plus the rule broken and the step it is in.
 * Messages name the step by number and label, then say what is wrong in plain language.
 */
import {
  AUTOMATION_RULES,
  ISSUE_CODES,
  type IssueCode,
  type ValidationIssue,
} from '@playbook/contracts';
import { stepSubject, type StepInfo } from './steps.js';

/** The rule names in AUTOMATION_RULES, e.g. "consequential-covered". */
export type AutomationRuleId =
  | 'step-ids-unique'
  | 'forward-only'
  | 'no-nested-for-each'
  | 'inputs-resolve'
  | 'tools-exist'
  | 'consequential-covered'
  | 'no-requirement-in-concrete'
  | 'schedule-interval'
  | 'no-self-trigger'
  | 'formulas-parse'
  | 'ai-output-typed';

/** Every automation spec rule id, in contract order. */
export const AUTOMATION_RULE_IDS = AUTOMATION_RULES.map(
  (rule) => rule.slice(0, rule.indexOf(':')) as AutomationRuleId,
);

/**
 * The rule a problem breaks: an automation spec rule, `structure` (the JSON Schema), or a check
 * this validator adds: `input-keys-unique`, `approval-covers` (an approval may only list later
 * steps) and `references-exist` (bindings point at entries and datasets that exist).
 */
export type SpecRule =
  AutomationRuleId | 'structure' | 'input-keys-unique' | 'approval-covers' | 'references-exist';

export interface SpecIssue extends ValidationIssue {
  rule: SpecRule;
  /** The step the problem is in, when it is in one. */
  stepId?: string;
}

const LABELS: Record<string, string> = {
  specVersion: 'Format version',
  name: 'Name',
  description: 'Description',
  trigger: 'When it runs',
  cron: 'Schedule',
  timezone: 'Time zone',
  event: 'Event',
  filter: 'Filter',
  datasetId: 'Dataset',
  repositoryId: 'Repository',
  entryId: 'Entry',
  automationId: 'Automation',
  inputs: 'Inputs',
  key: 'Key',
  label: 'Name',
  kind: 'Kind',
  unit: 'Unit',
  required: 'Required',
  binding: 'Source',
  value: 'Value',
  field: 'Field',
  version: 'Version',
  columns: 'Columns',
  connectionId: 'Connected app',
  toolId: 'App action',
  input: 'Action inputs',
  steps: 'Steps',
  id: 'Identifier',
  explanation: 'Explanation',
  next: 'Next step',
  timeoutSeconds: 'Time limit',
  onError: 'If it fails',
  retry: 'Try again',
  maxAttempts: 'Tries',
  backoffSeconds: 'Wait between tries',
  then: 'Then',
  goto: 'Go to',
  config: 'Settings',
  source: 'Source',
  as: 'Name for each item',
  expression: 'Formula',
  outputKind: 'Kind of result',
  decisionRuleEntryId: 'Decision rule',
  rules: 'Rules',
  when: 'Condition',
  output: 'Result',
  default: 'Result when no rule matches',
  cases: 'Paths',
  otherwise: 'Otherwise',
  purpose: 'Purpose',
  instructions: 'Instructions',
  fields: 'Result fields',
  requireCitations: 'Cite sources',
  modelTier: 'AI model',
  approvers: 'Approvers',
  message: 'Message',
  show: 'Shown to approvers',
  timeoutHours: 'Time to decide',
  covers: 'Steps it approves',
  title: 'Title',
  sections: 'Sections',
  heading: 'Heading',
  body: 'Text',
  shareWith: 'Share with',
  recipients: 'Recipients',
  roles: 'Roles',
  userIds: 'People',
  to: 'To',
  addresses: 'Outside addresses',
  subject: 'Subject',
  items: 'Items',
  maxItems: 'Most items',
  expr: 'Formula',
  limits: 'Limits',
  maxDurationSeconds: 'Longest run',
  maxAiCalls: 'AI calls',
  maxCostUsd: 'Cost',
  maxConnectorCalls: 'App actions',
  onFailure: 'When a run fails',
  notify: 'Tell',
  basedOn: 'Based on',
  commitId: 'Version',
};

function segmentsOf(pointer: string): string[] {
  if (pointer === '') return [];
  return pointer
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** "Inputs (item 2) › Source", or "Approvers" below a step. */
export function describePath(segments: readonly string[]): string {
  const parts: string[] = [];
  for (const segment of segments) {
    if (/^\d+$/.test(segment)) {
      const last = parts.pop();
      parts.push(last ? `${last} (item ${Number(segment) + 1})` : `item ${Number(segment) + 1}`);
    } else parts.push(LABELS[segment] ?? `"${segment}"`);
  }
  return parts.join(' › ');
}

/** The step a pointer is in, and the rest of the pointer below the step. */
export function locateStep(
  index: readonly StepInfo[],
  pointer: string,
): { step?: StepInfo; rest: string[] } {
  let best: StepInfo | undefined;
  for (const info of index)
    if (
      (pointer === info.pointer || pointer.startsWith(`${info.pointer}/`)) &&
      (!best || info.pointer.length > best.pointer.length)
    )
      best = info;
  if (!best) return { rest: segmentsOf(pointer) };
  return { step: best, rest: segmentsOf(pointer.slice(best.pointer.length)) };
}

/** The subject of a message: the step and the field in it, or the field in the spec. */
export function subjectOf(index: readonly StepInfo[], pointer: string): string {
  const { step, rest } = locateStep(index, pointer);
  const where = describePath(rest);
  if (step) return where ? `${stepSubject(step)} › ${where}` : stepSubject(step);
  return where;
}

/** A plain message: the subject, the standard text for the code, and a hint. */
export function issueText(subject: string, code: IssueCode, hint?: string): string {
  const text = hint ? `${ISSUE_CODES[code]} ${hint}` : ISSUE_CODES[code];
  return subject ? `${subject}: ${text}` : text;
}

/** Builds issues for one spec, naming steps from its step index. */
export class IssueList {
  readonly issues: SpecIssue[] = [];
  private readonly seen = new Set<string>();
  constructor(private readonly index: readonly StepInfo[]) {}

  add(rule: SpecRule, field: string, code: IssueCode, hint?: string): void {
    this.addMessage(rule, field, code, issueText(subjectOf(this.index, field), code, hint));
  }

  /** With a message of its own, after the subject, instead of the standard text. */
  addOwn(rule: SpecRule, field: string, code: IssueCode, message: string): void {
    const subject = subjectOf(this.index, field);
    this.addMessage(rule, field, code, subject ? `${subject}: ${message}` : message);
  }

  addMessage(rule: SpecRule, field: string, code: IssueCode, message: string): void {
    const key = `${rule}\u0000${field}\u0000${message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const { step } = locateStep(this.index, field);
    this.issues.push({ field, code, message, rule, ...(step ? { stepId: step.step.id } : {}) });
  }
}
